/**
 * Applies the packaged stylesheet, and removes it when blocking is paused
 * or this site is allowed. Classic script on purpose: content scripts cannot
 * load ES modules. Host matching is the same rule as src/controls.ts.
 * The file is read from the extension package. Nothing is fetched from the network.
 */

const STYLE_ID = "local-ad-blocker-hide";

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

const cssPromise = fetch(chrome.runtime.getURL("hide.css")).then((response) => {
  if (!response.ok) {
    throw new Error("hide.css is missing from the extension package.");
  }
  return response.text();
});

function removeStyle(): void {
  const existing = document.getElementById(STYLE_ID);
  existing?.remove();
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

function ensureStyle(): HTMLStyleElement {
  const existing = document.getElementById(STYLE_ID);
  if (existing instanceof HTMLStyleElement) {
    return existing;
  }
  const style = document.createElement("style");
  style.id = STYLE_ID;
  mount(style);
  return style;
}

let cosmeticGeneration = 0;

async function syncCosmetic(): Promise<void> {
  const token = ++cosmeticGeneration;
  try {
    const stored = await chrome.storage.local.get(["paused", "allowedHosts"]);
    if (token !== cosmeticGeneration) {
      return;
    }
    const paused = stored.paused === true;
    const allowed = Array.isArray(stored.allowedHosts)
      ? stored.allowedHosts.filter((host): host is string => typeof host === "string")
      : [];
    const hide = !paused && !siteAllowed(location.hostname, allowed);
    if (!hide) {
      removeStyle();
      return;
    }
    const text = await cssPromise;
    if (token !== cosmeticGeneration) {
      return;
    }
    const style = ensureStyle();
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

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.paused || changes.allowedHosts)) {
    void syncCosmetic();
  }
});

void syncCosmetic();
