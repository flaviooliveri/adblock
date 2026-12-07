/**
 * Applies the packaged stylesheet, and removes it when blocking is paused
 * or this site is allowed. Rules added from the right-click menu live in a
 * second style element so they can be removed on their own.
 * Classic script on purpose: content scripts cannot load ES modules.
 * Host matching and selector checks match src/controls.ts.
 * The packaged file is read from the extension. Nothing is fetched from the network.
 * A right-click records a hostname and a selector, never the page address.
 */

const STYLE_ID = "local-ad-blocker-hide";
const USER_STYLE_ID = "local-ad-blocker-user";
const ELEMENT_ID = /^[A-Za-z_][A-Za-z0-9_-]{2,80}$/;
const ELEMENT_CLASS = /^[A-Za-z_][A-Za-z0-9_-]{3,80}$/;
const SAFE_SELECTOR = /^(?:#[A-Za-z_][A-Za-z0-9_-]{2,80}|\.[A-Za-z_][A-Za-z0-9_-]{3,80})$/;

interface ClickedAd {
  host: string | null;
  selector: string | null;
}

let clickedElement: Element | null = null;
let clicked: ClickedAd = { host: null, selector: null };

function mark(value: string): void {
  if (document.documentElement) {
    document.documentElement.dataset.adblock = value;
  }
}

mark("started");

function normalizeSite(value: string): string | null {
  const host = value.trim().toLowerCase().replace(/\.$/, "");
  if (host.length === 0 || host.length > 253 || host.includes("..")) {
    return null;
  }
  if (!/^[a-z0-9.-]+$/.test(host)) {
    return null;
  }
  const labels = host.split(".");
  if (labels.some((label) => label.length === 0 || label.length > 63 || label.startsWith("-") || label.endsWith("-"))) {
    return null;
  }
  return host;
}

function siteAllowed(host: string, allowed: readonly string[]): boolean {
  const normalized = normalizeSite(host);
  if (!normalized) {
    return false;
  }
  return allowed.some((entry) => {
    const site = normalizeSite(entry);
    return site !== null && (normalized === site || normalized.endsWith(`.${site}`));
  });
}

function safeSelectors(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const unique = new Set<string>();
  for (const item of value) {
    if (typeof item === "string" && SAFE_SELECTOR.test(item)) {
      unique.add(item);
    }
  }
  return [...unique].sort();
}

function resourceUrl(node: Element): string | null {
  if (node instanceof HTMLImageElement || node instanceof HTMLVideoElement || node instanceof HTMLAudioElement) {
    return node.currentSrc || node.src || null;
  }
  if (node instanceof HTMLSourceElement || node instanceof HTMLIFrameElement) {
    return node.src || null;
  }
  if (node instanceof HTMLAnchorElement) {
    return node.href || null;
  }
  return null;
}

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url, location.href);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const host = normalizeSite(parsed.hostname);
    const page = normalizeSite(location.hostname);
    if (!host || host === page) {
      return null;
    }
    return host;
  } catch {
    return null;
  }
}

function selectorOf(node: Element): string | null {
  if (ELEMENT_ID.test(node.id)) {
    return `#${node.id}`;
  }
  let best: string | null = null;
  for (let index = 0; index < node.classList.length; index += 1) {
    const name = node.classList.item(index);
    if (!name || !ELEMENT_CLASS.test(name)) {
      continue;
    }
    if (!best || name.length > best.length) {
      best = name;
    }
  }
  return best ? `.${best}` : null;
}

function describe(target: Element): ClickedAd {
  let host: string | null = null;
  const chain: Element[] = [];
  let node: Element | null = target;
  for (let depth = 0; node && depth < 5; depth += 1) {
    chain.push(node);
    if (!host) {
      const url = resourceUrl(node);
      if (url) {
        host = hostOf(url);
      }
    }
    node = node.parentElement;
  }
  const first = chain[0];
  let selector = first ? selectorOf(first) : null;
  if (!selector) {
    for (const ancestor of chain.slice(1)) {
      if (ELEMENT_ID.test(ancestor.id)) {
        selector = `#${ancestor.id}`;
        break;
      }
    }
  }
  return { host, selector };
}

const cssPromise = fetch(chrome.runtime.getURL("hide.css")).then((response) => {
  if (!response.ok) {
    throw new Error("hide.css is missing from the extension package.");
  }
  return response.text();
});

function removeStyle(): void {
  document.getElementById(STYLE_ID)?.remove();
}

function removeUserStyle(): void {
  document.getElementById(USER_STYLE_ID)?.remove();
}

function mount(style: HTMLStyleElement): void {
  const parent = document.documentElement ?? document.head;
  if (parent) {
    parent.append(style);
    return;
  }
  const observer = new MutationObserver(() => {
    const next = document.documentElement ?? document.head;
    if (!next || style.isConnected) {
      if (style.isConnected) {
        observer.disconnect();
      }
      return;
    }
    observer.disconnect();
    next.append(style);
  });
  observer.observe(document, { childList: true, subtree: true });
}

function ensureStyle(id: string): HTMLStyleElement {
  const existing = document.getElementById(id);
  if (existing instanceof HTMLStyleElement) {
    return existing;
  }
  const style = document.createElement("style");
  style.id = id;
  mount(style);
  return style;
}

function releaseInlineHides(selectors: readonly string[]): void {
  const nodes = document.querySelectorAll("[data-local-adblock]");
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes.item(index);
    if (!(node instanceof HTMLElement)) {
      continue;
    }
    const selector = node.getAttribute("data-local-adblock") ?? "";
    if (selector.length > 0 && selectors.includes(selector)) {
      continue;
    }
    node.style.removeProperty("display");
    node.removeAttribute("data-local-adblock");
  }
}

function applyUserSelectors(selectors: readonly string[]): void {
  if (selectors.length === 0) {
    removeUserStyle();
    return;
  }
  const style = ensureStyle(USER_STYLE_ID);
  const text = selectors.map((selector) => `${selector}{display:none!important}`).join("\n");
  if (style.textContent !== text) {
    style.textContent = text;
  }
}

let cosmeticGeneration = 0;

async function syncCosmetic(): Promise<void> {
  const token = ++cosmeticGeneration;
  try {
    const stored = await chrome.storage.local.get(["paused", "allowedHosts", "userBlocks"]);
    if (token !== cosmeticGeneration) {
      return;
    }
    const paused = stored.paused === true;
    const allowed = Array.isArray(stored.allowedHosts)
      ? stored.allowedHosts.filter((host): host is string => typeof host === "string")
      : [];
    const record =
      stored.userBlocks && typeof stored.userBlocks === "object"
        ? (stored.userBlocks as { selectors?: unknown }).selectors
        : [];
    const selectors = safeSelectors(record);
    releaseInlineHides(paused ? [] : selectors);
    if (paused) {
      removeUserStyle();
    } else {
      applyUserSelectors(selectors);
    }
    const hide = !paused && !siteAllowed(location.hostname, allowed);
    if (!hide) {
      removeStyle();
      if (document.documentElement) {
        delete document.documentElement.dataset.adblockError;
      }
      return;
    }
    const text = await cssPromise;
    if (token !== cosmeticGeneration) {
      return;
    }
    const style = ensureStyle(STYLE_ID);
    if (style.textContent !== text) {
      style.textContent = text;
    }
    if (document.documentElement) {
      delete document.documentElement.dataset.adblockError;
    }
  } catch (error) {
    if (token !== cosmeticGeneration) {
      return;
    }
    const message = error instanceof Error ? error.message : "element hiding failed";
    if (document.documentElement) {
      document.documentElement.dataset.adblockError = message;
    }
  }
}

document.addEventListener(
  "contextmenu",
  (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    clickedElement = target;
    clicked = describe(target);
  },
  true,
);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") {
    return;
  }
  const kind = (message as { type?: unknown }).type;
  if (kind === "clicked-ad") {
    sendResponse(clicked);
    return;
  }
  if (kind === "hide-clicked" && clicked.selector && clickedElement instanceof HTMLElement) {
    clickedElement.style.setProperty("display", "none", "important");
    clickedElement.setAttribute("data-local-adblock", clicked.selector);
    void syncCosmetic();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.paused || changes.allowedHosts || changes.userBlocks)) {
    void syncCosmetic();
  }
});

void syncCosmetic();
