import {
  badgeText,
  chooseAdHost,
  dynamicRulePlan,
  hostFromUrl,
  isSafeSelector,
  readStateFromStorage,
  readUserBlocks,
  addUserBlock,
  normalizeHost,
  rulesetChange,
  type StoredControls,
  type UserBlocks,
} from "./controls.js";

/**
 * Applies pause, the allow list, and rules added from the right-click menu.
 * Chrome keeps the blocked-request count for the badge. This worker never
 * receives those request URLs, does not store page addresses, and does not call fetch.
 * Menu blocks stay in chrome.storage.local. They are not written into the packaged lists.
 */

const BADGE_ON = "#9a3412";
const BADGE_OFF = "#4b5563";
const TITLE_ON = "Local Ad Blocker";
const TITLE_OFF = "Local Ad Blocker is paused";
const MENU_ID = "block-ad";

interface AppliedState extends StoredControls {
  userBlocks: UserBlocks;
}

function readState(stored: { paused?: unknown; allowedHosts?: unknown }): StoredControls {
  return readStateFromStorage(stored.paused, stored.allowedHosts);
}

async function loadState(): Promise<AppliedState> {
  const stored = await chrome.storage.local.get(["paused", "allowedHosts", "userBlocks"]);
  return {
    ...readState(stored),
    userBlocks: readUserBlocks(stored.userBlocks),
  };
}

async function setBadgeOnTabs(text: string): Promise<void> {
  await chrome.action.setBadgeText({ text });
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map((tab) => {
      if (tab.id === undefined) {
        return undefined;
      }
      return chrome.action.setBadgeText({ text, tabId: tab.id });
    }),
  );
}

async function applyBadge(paused: boolean, previous: boolean | undefined): Promise<void> {
  await chrome.action.setBadgeTextColor({ color: "#ffffff" });
  if (paused) {
    await chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: false });
    await chrome.action.setBadgeBackgroundColor({ color: BADGE_OFF });
    await chrome.action.setTitle({ title: TITLE_OFF });
    await setBadgeOnTabs(badgeText(true));
    return;
  }
  await chrome.action.setTitle({ title: TITLE_ON });
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_ON });
  // An explicit badge string replaces Chrome's blocked-request count.
  // Clear it only when leaving pause. Leaving it unset lets Chrome show the count.
  if (previous === true) {
    await setBadgeOnTabs(badgeText(false));
  }
  await chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: true });
}

async function applyDynamicRules(state: AppliedState): Promise<void> {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const plan = dynamicRulePlan(state.paused, state.allowedHosts, state.userBlocks.hosts);
  const allow = plan.allow.map((rule) => ({
    id: rule.id,
    priority: rule.priority,
    action: { type: chrome.declarativeNetRequest.RuleActionType.ALLOW_ALL_REQUESTS },
    condition: {
      requestDomains: rule.condition.requestDomains,
      resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME],
    },
  }));
  const block = plan.block.map((rule) => ({
    id: rule.id,
    priority: rule.priority,
    action: { type: chrome.declarativeNetRequest.RuleActionType.BLOCK },
    condition: {
      requestDomains: rule.condition.requestDomains,
    },
  }));
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existing.map((rule) => rule.id),
    addRules: [...allow, ...block],
  });
}

async function applyState(state: AppliedState): Promise<void> {
  const change = rulesetChange(state.paused);
  await chrome.declarativeNetRequest.updateEnabledRulesets(change);
  await applyDynamicRules(state);
  if (appliedPause !== state.paused) {
    const previous = appliedPause;
    appliedPause = state.paused;
    await applyBadge(state.paused, previous);
  }
}

let appliedPause: boolean | undefined;

async function sync(): Promise<void> {
  await applyState(await loadState());
}

function installMenu(): void {
  chrome.contextMenus.create(
    {
      id: MENU_ID,
      title: "Block this ad",
      contexts: ["image", "video", "audio", "link", "frame", "page"],
      documentUrlPatterns: ["http://*/*", "https://*/*"],
    },
    () => {
      void chrome.runtime.lastError;
    },
  );
}

function readHint(value: unknown): { host: string | null; selector: string | null } {
  if (!value || typeof value !== "object") {
    return { host: null, selector: null };
  }
  const record = value as { host?: unknown; selector?: unknown };
  return {
    host: typeof record.host === "string" ? record.host : null,
    selector: typeof record.selector === "string" && isSafeSelector(record.selector) ? record.selector : null,
  };
}

function sendToFrame(
  tabId: number,
  frameId: number | undefined,
  message: { type: string },
  callback: (response: unknown) => void,
): void {
  if (frameId === undefined) {
    chrome.tabs.sendMessage(tabId, message, callback);
    return;
  }
  chrome.tabs.sendMessage(tabId, message, { frameId }, callback);
}

async function storeBlock(
  host: string | null,
  selector: string | null,
  tabId: number,
  frameId: number | undefined,
): Promise<void> {
  const stored = await chrome.storage.local.get(["userBlocks"]);
  const current = readUserBlocks(stored.userBlocks);
  const next = addUserBlock(current, { host, selector });
  const normalizedHost = host ? normalizeHost(host) : null;
  const keptHost = normalizedHost !== null && next.hosts.includes(normalizedHost);
  const keptSelector = selector !== null && next.selectors.includes(selector);
  if (!keptHost && !keptSelector) {
    return;
  }
  if (next.hosts.join("\n") !== current.hosts.join("\n") || next.selectors.join("\n") !== current.selectors.join("\n")) {
    await chrome.storage.local.set({ userBlocks: next });
  }
  sendToFrame(tabId, frameId, { type: "hide-clicked" }, () => {
    void chrome.runtime.lastError;
  });
}

function rememberClick(info: chrome.contextMenus.OnClickData, tab: chrome.tabs.Tab | undefined): void {
  if (info.menuItemId !== MENU_ID || tab?.id === undefined) {
    return;
  }
  const tabId = tab.id;
  const frameId = info.frameId;
  // pageUrl is used only to avoid blocking the site the user is reading. It is not stored.
  const pageHost = info.pageUrl ? hostFromUrl(info.pageUrl) : null;
  sendToFrame(tabId, frameId, { type: "clicked-ad" }, (clicked) => {
    void chrome.runtime.lastError;
    const hinted = readHint(clicked);
    const host = chooseAdHost({
      hintedHost: hinted.host,
      resourceUrls: [info.srcUrl, info.linkUrl, info.frameUrl],
      pageHost,
    });
    void storeBlock(host, hinted.selector, tabId, frameId);
  });
}

chrome.runtime.onInstalled.addListener(() => {
  appliedPause = undefined;
  void sync();
});

chrome.runtime.onStartup.addListener(() => {
  appliedPause = undefined;
  void sync();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || (!changes.paused && !changes.allowedHosts && !changes.userBlocks)) {
    return;
  }
  void sync();
});

chrome.contextMenus.onClicked.addListener(rememberClick);
installMenu();

chrome.tabs.onCreated.addListener((tab) => {
  void (async () => {
    const state = await loadState();
    if (state.paused && tab.id !== undefined) {
      await chrome.action.setBadgeText({ text: badgeText(true), tabId: tab.id });
    }
  })();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "loading") {
    return;
  }
  void (async () => {
    const state = await loadState();
    if (state.paused) {
      await chrome.action.setBadgeText({ text: badgeText(true), tabId });
    }
  })();
});

void sync();
