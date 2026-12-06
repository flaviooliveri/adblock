import { addAllowedHost, hostFromUrl, readStateFromStorage, removeAllowedHost, type StoredControls } from "./controls.js";

const statusEl = document.querySelector("#status");
const detailEl = document.querySelector("#detail");
const countEl = document.querySelector("#count");
const pauseButton = document.querySelector("#pause");
const allowButton = document.querySelector("#allow");
const siteEl = document.querySelector("#site");
const allowedEl = document.querySelector("#allowed");

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function load(): Promise<{ state: StoredControls; host: string | null; badge: string }> {
  const stored = await chrome.storage.local.get(["paused", "allowedHosts"]);
  const state = readStateFromStorage(stored.paused, stored.allowedHosts);
  const tab = await activeTab();
  const host = tab?.url ? hostFromUrl(tab.url) : null;
  let badge = "";
  if (tab?.id !== undefined) {
    badge = await chrome.action.getBadgeText({ tabId: tab.id });
  }
  return { state, host, badge };
}

function render(state: StoredControls, host: string | null, badge: string): void {
  if (
    !(statusEl instanceof HTMLElement) ||
    !(detailEl instanceof HTMLElement) ||
    !(countEl instanceof HTMLElement) ||
    !(pauseButton instanceof HTMLButtonElement) ||
    !(allowButton instanceof HTMLButtonElement) ||
    !(siteEl instanceof HTMLElement) ||
    !(allowedEl instanceof HTMLElement)
  ) {
    return;
  }

  if (state.paused) {
    statusEl.textContent = "Paused. Blocking is off until you resume.";
    detailEl.textContent = "The icon says Off on every tab.";
    countEl.textContent = "";
    pauseButton.textContent = "Resume blocking";
  } else {
    statusEl.textContent = "On. Chrome is blocking with the packaged rules.";
    detailEl.textContent = "Addresses of blocked requests are not saved.";
    countEl.textContent = /^\d+$/.test(badge)
      ? `Blocked on this tab: ${badge}`
      : "The toolbar icon shows how many requests Chrome blocked on this tab.";
    pauseButton.textContent = "Pause blocking";
  }

  allowedEl.replaceChildren();
  if (state.allowedHosts.length === 0) {
    const empty = document.createElement("li");
    empty.textContent = "No sites are allowed.";
    allowedEl.append(empty);
  } else {
    for (const allowedHost of state.allowedHosts) {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = allowedHost;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${allowedHost}`);
      remove.addEventListener("click", () => {
        void save({
          paused: state.paused,
          allowedHosts: removeAllowedHost(state.allowedHosts, allowedHost),
        });
      });
      item.append(name, remove);
      allowedEl.append(item);
    }
  }

  if (!host) {
    siteEl.textContent = "This page has no site to allow.";
    allowButton.hidden = true;
    return;
  }

  allowButton.hidden = false;
  const already = state.allowedHosts.includes(host);
  siteEl.textContent = already ? `${host} is allowed.` : `Allow ${host} on this device.`;
  allowButton.textContent = already ? "Remove this site" : "Allow this site";
  allowButton.onclick = () => {
    const allowedHosts = already
      ? removeAllowedHost(state.allowedHosts, host)
      : addAllowedHost(state.allowedHosts, host);
    void save({ paused: state.paused, allowedHosts });
  };
}

async function save(state: StoredControls): Promise<void> {
  await chrome.storage.local.set(state);
}

async function refresh(): Promise<void> {
  try {
    const view = await load();
    render(view.state, view.host, view.badge);
  } catch {
    if (statusEl instanceof HTMLElement) {
      statusEl.textContent = "Could not read local settings.";
    }
  }
}

if (pauseButton instanceof HTMLButtonElement) {
  pauseButton.addEventListener("click", () => {
    void (async () => {
      const view = await load();
      await save({ paused: !view.state.paused, allowedHosts: view.state.allowedHosts });
    })();
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.paused || changes.allowedHosts)) {
    void refresh();
  }
});

void refresh();
