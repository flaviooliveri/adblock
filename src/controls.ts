/**
 * Pure decisions for pause, the allow list, and the toolbar badge.
 * These functions do not see request URLs. The allow list stores hostnames
 * the user chose, not pages they visited.
 */

export const RULESET_ID = "ads";
export const ALLOW_PRIORITY = 100;
export const ALLOW_LIST_CAP = 500;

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
