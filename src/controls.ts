/**
 * Pure decisions for pause, the allow list, menu blocks, and the toolbar badge.
 * A clicked address is reduced to a hostname here and is not stored.
 * Saved values are hostnames and CSS selectors the user chose, not pages they visited.
 */

export const RULESET_ID = "ads";
export const ALLOW_PRIORITY = 100;
export const ALLOW_LIST_CAP = 500;
export const BLOCK_PRIORITY = 200;
export const BLOCK_ID_START = 1001;
export const USER_BLOCK_CAP = 200;

const ELEMENT_ID = /^[A-Za-z_][A-Za-z0-9_-]{2,80}$/;
const ELEMENT_CLASS = /^[A-Za-z_][A-Za-z0-9_-]{3,80}$/;
const ID_SELECTOR = /^#[A-Za-z_][A-Za-z0-9_-]{2,80}$/;
const CLASS_SELECTOR = /^\.[A-Za-z_][A-Za-z0-9_-]{3,80}$/;

export interface SiteAllowRule {
  id: number;
  priority: number;
  action: { type: "allowAllRequests" };
  condition: {
    requestDomains: string[];
    resourceTypes: ["main_frame"];
  };
}

export interface RulesetChange {
  enableRulesetIds: string[];
  disableRulesetIds: string[];
}

export interface StoredControls {
  paused: boolean;
  allowedHosts: string[];
}

export function readStateFromStorage(paused: unknown, allowedHosts: unknown): StoredControls {
  const hosts = Array.isArray(allowedHosts)
    ? allowedHosts.filter((host): host is string => typeof host === "string")
    : [];
  return {
    paused: paused === true,
    allowedHosts: sanitizeHosts(hosts),
  };
}

export function normalizeHost(value: string): string | null {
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

export function hostFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return normalizeHost(parsed.hostname);
  } catch {
    return null;
  }
}

export function sanitizeHosts(hosts: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const host of hosts) {
    const normalized = normalizeHost(host);
    if (normalized) {
      unique.add(normalized);
    }
  }
  return [...unique].sort();
}

export function addAllowedHost(hosts: readonly string[], host: string): string[] {
  const current = sanitizeHosts(hosts);
  const normalized = normalizeHost(host);
  if (!normalized || current.includes(normalized) || current.length >= ALLOW_LIST_CAP) {
    return current;
  }
  return sanitizeHosts([...current, normalized]);
}

export function removeAllowedHost(hosts: readonly string[], host: string): string[] {
  const normalized = normalizeHost(host);
  return sanitizeHosts(hosts).filter((item) => item !== normalized);
}

export function isHostAllowed(host: string, allowed: readonly string[]): boolean {
  const normalized = normalizeHost(host);
  if (!normalized) {
    return false;
  }
  return sanitizeHosts(allowed).some((site) => normalized === site || normalized.endsWith(`.${site}`));
}

export function shouldHideElements(paused: boolean, host: string, allowed: readonly string[]): boolean {
  return !paused && !isHostAllowed(host, allowed);
}

export function allowRules(hosts: readonly string[]): SiteAllowRule[] {
  return sanitizeHosts(hosts).map((host, index) => ({
    id: index + 1,
    priority: ALLOW_PRIORITY,
    action: { type: "allowAllRequests" },
    condition: {
      requestDomains: [host],
      resourceTypes: ["main_frame"],
    },
  }));
}

export function rulesetChange(paused: boolean): RulesetChange {
  if (paused) {
    return { enableRulesetIds: [], disableRulesetIds: [RULESET_ID] };
  }
  return { enableRulesetIds: [RULESET_ID], disableRulesetIds: [] };
}

export function badgeText(paused: boolean): string {
  return paused ? "Off" : "";
}

export interface UserBlocks {
  hosts: string[];
  selectors: string[];
}

export interface SiteBlockRule {
  id: number;
  priority: number;
  action: { type: "block" };
  condition: {
    requestDomains: string[];
  };
}

export interface DynamicRulePlan {
  allow: SiteAllowRule[];
  block: SiteBlockRule[];
}

export function isSafeSelector(value: string): boolean {
  return ID_SELECTOR.test(value) || CLASS_SELECTOR.test(value);
}

export function selectorFromElement(id: string, classes: readonly string[]): string | null {
  if (ELEMENT_ID.test(id)) {
    return `#${id}`;
  }
  let best: string | null = null;
  for (const name of classes) {
    if (!ELEMENT_CLASS.test(name)) {
      continue;
    }
    if (!best || name.length > best.length) {
      best = name;
    }
  }
  return best ? `.${best}` : null;
}

export function chooseAdHost(input: {
  hintedHost?: string | null;
  resourceUrls?: readonly (string | undefined | null)[];
  pageHost?: string | null;
}): string | null {
  const page = input.pageHost ? normalizeHost(input.pageHost) : null;
  const hinted = input.hintedHost ? normalizeHost(input.hintedHost) : null;
  if (hinted && hinted !== page) {
    return hinted;
  }
  for (const url of input.resourceUrls ?? []) {
    if (!url) {
      continue;
    }
    const host = hostFromUrl(url);
    if (host && host !== page) {
      return host;
    }
  }
  return null;
}

function sanitizeSelectors(values: readonly unknown[]): string[] {
  const unique = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || !isSafeSelector(value)) {
      continue;
    }
    unique.add(value);
  }
  return [...unique].sort();
}

export function readUserBlocks(value: unknown): UserBlocks {
  if (!value || typeof value !== "object") {
    return { hosts: [], selectors: [] };
  }
  const record = value as { hosts?: unknown; selectors?: unknown };
  const hosts = Array.isArray(record.hosts)
    ? sanitizeHosts(record.hosts.filter((host): host is string => typeof host === "string")).slice(0, USER_BLOCK_CAP)
    : [];
  const selectors = Array.isArray(record.selectors)
    ? sanitizeSelectors(record.selectors).slice(0, USER_BLOCK_CAP)
    : [];
  return { hosts, selectors };
}

export function addUserBlock(
  current: UserBlocks,
  addition: { host?: string | null; selector?: string | null },
): UserBlocks {
  const hosts = sanitizeHosts(current.hosts);
  const selectors = sanitizeSelectors(current.selectors);
  const host = addition.host ? normalizeHost(addition.host) : null;
  if (host && !hosts.includes(host) && hosts.length < USER_BLOCK_CAP) {
    hosts.push(host);
  }
  const selector = addition.selector && isSafeSelector(addition.selector) ? addition.selector : null;
  if (selector && !selectors.includes(selector) && selectors.length < USER_BLOCK_CAP) {
    selectors.push(selector);
  }
  return readUserBlocks({ hosts, selectors });
}

export function removeUserHost(current: UserBlocks, host: string): UserBlocks {
  const normalized = normalizeHost(host);
  return readUserBlocks({
    hosts: current.hosts.filter((item) => item !== normalized),
    selectors: current.selectors,
  });
}

export function removeUserSelector(current: UserBlocks, selector: string): UserBlocks {
  return readUserBlocks({
    hosts: current.hosts,
    selectors: current.selectors.filter((item) => item !== selector),
  });
}

export function blockRules(hosts: readonly string[]): SiteBlockRule[] {
  return sanitizeHosts(hosts)
    .slice(0, USER_BLOCK_CAP)
    .map((host, index) => ({
      id: BLOCK_ID_START + index,
      priority: BLOCK_PRIORITY,
      action: { type: "block" },
      condition: { requestDomains: [host] },
    }));
}

export function dynamicRulePlan(
  paused: boolean,
  allowedHosts: readonly string[],
  blockedHosts: readonly string[],
): DynamicRulePlan {
  return {
    allow: allowRules(allowedHosts),
    block: paused ? [] : blockRules(blockedHosts),
  };
}
