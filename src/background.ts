import { allowRules, badgeText, readStateFromStorage, rulesetChange, type StoredControls } from "./controls.js";

/**
 * Applies pause and the allow list on this machine.
 * Chrome keeps the blocked-request count for the badge. This worker never
 * receives those request URLs and does not call fetch.
 */

const BADGE_ON = "#9a3412";
const BADGE_OFF = "#4b5563";
const TITLE_ON = "Local Ad Blocker";
const TITLE_OFF = "Local Ad Blocker is paused";

let appliedPause: boolean | undefined;

function readState(stored: { paused?: unknown; allowedHosts?: unknown }): StoredControls {
  return readStateFromStorage(stored.paused, stored.allowedHosts);
}

async function loadState(): Promise<StoredControls> {
  const stored = await chrome.storage.local.get(["paused", "allowedHosts"]);
  return readState(stored);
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

async function applyAllowRules(hosts: readonly string[]): Promise<void> {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const next = allowRules(hosts).map((rule) => ({
    id: rule.id,
    priority: rule.priority,
    action: { type: chrome.declarativeNetRequest.RuleActionType.ALLOW_ALL_REQUESTS },
    condition: {
      requestDomains: rule.condition.requestDomains,
      resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME],
    },
  }));
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existing.map((rule) => rule.id),
    addRules: next,
  });
}

async function applyState(state: StoredControls): Promise<void> {
  const change = rulesetChange(state.paused);
  await chrome.declarativeNetRequest.updateEnabledRulesets(change);
  await applyAllowRules(state.allowedHosts);
  if (appliedPause !== state.paused) {
    const previous = appliedPause;
    appliedPause = state.paused;
    await applyBadge(state.paused, previous);
  }
}

async function sync(): Promise<void> {
  await applyState(await loadState());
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
  if (area !== "local" || (!changes.paused && !changes.allowedHosts)) {
    return;
  }
  void sync();
});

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
