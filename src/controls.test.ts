import assert from "node:assert/strict";
import test from "node:test";
import {
  ALLOW_LIST_CAP,
  ALLOW_PRIORITY,
  addAllowedHost,
  allowRules,
  badgeText,
  hostFromUrl,
  isHostAllowed,
  normalizeHost,
  readStateFromStorage,
  removeAllowedHost,
  rulesetChange,
  shouldHideElements,
} from "./controls.js";

test("normalizes a site host and rejects everything else", () => {
  assert.equal(normalizeHost("Example.COM."), "example.com");
  assert.equal(normalizeHost("127.0.0.1"), "127.0.0.1");
  assert.equal(normalizeHost("not a host"), null);
  assert.equal(normalizeHost("https://example.com/path"), null);
  assert.equal(normalizeHost("example.com/ads"), null);
  assert.equal(normalizeHost(""), null);
});

test("reads a host from an http(s) url and drops the rest of the url", () => {
  assert.equal(hostFromUrl("https://WWW.Example.com/a?b=1#c"), "www.example.com");
  assert.equal(hostFromUrl("http://127.0.0.1:8765/ad.html"), "127.0.0.1");
  assert.equal(hostFromUrl("chrome://extensions"), null);
  assert.equal(hostFromUrl("file:///tmp/ad.html"), null);
  assert.equal(hostFromUrl("not a url"), null);
});

test("allow list matches a site and its subdomains only", () => {
  const allowed = ["example.com", "news.sample.org"];
  assert.equal(isHostAllowed("example.com", allowed), true);
  assert.equal(isHostAllowed("www.example.com", allowed), true);
  assert.equal(isHostAllowed("notexample.com", allowed), false);
  assert.equal(isHostAllowed("example.com.evil", allowed), false);
  assert.equal(isHostAllowed("sample.org", allowed), false);
  assert.equal(isHostAllowed("news.sample.org", allowed), true);
});

test("adds and removes hosts without storing a url", () => {
  const added = addAllowedHost(["Example.com"], "https://nope.example");
  assert.deepEqual(added, ["example.com"]);
  const next = addAllowedHost(added, "News.Sample.org.");
  assert.deepEqual(next, ["example.com", "news.sample.org"]);
  assert.deepEqual(removeAllowedHost(next, "example.com"), ["news.sample.org"]);
  assert.deepEqual(addAllowedHost(next, "example.com"), next);
});

test("stops at the allow-list cap", () => {
  const hosts = Array.from({ length: ALLOW_LIST_CAP }, (_, index) => `h${index}.example`);
  const full = addAllowedHost(hosts, "extra.example");
  assert.equal(full.length, ALLOW_LIST_CAP);
  assert.equal(full.includes("extra.example"), false);
});

test("allow rules are local main-frame exceptions for hosts", () => {
  const rules = allowRules(["b.example", "a.example", "b.example"]);
  assert.equal(rules.length, 2);
  assert.deepEqual(rules[0], {
    id: 1,
    priority: ALLOW_PRIORITY,
    action: { type: "allowAllRequests" },
    condition: { requestDomains: ["a.example"], resourceTypes: ["main_frame"] },
  });
  assert.equal(rules[1]?.condition.requestDomains[0], "b.example");
  const encoded = JSON.stringify(rules);
  assert.equal(encoded.includes("http"), false);
  assert.equal(encoded.includes("url"), false);
  assert.equal(encoded.includes("/"), false);
});

test("storage keeps a boolean and hostnames", () => {
  assert.deepEqual(readStateFromStorage(true, ["Example.com", "https://nope", 4]), {
    paused: true,
    allowedHosts: ["example.com"],
  });
  assert.deepEqual(readStateFromStorage("yes", "example.com"), { paused: false, allowedHosts: [] });
});

test("pause disables the packaged ruleset and the badge says Off", () => {
  assert.deepEqual(rulesetChange(true), { enableRulesetIds: [], disableRulesetIds: ["ads"] });
  assert.deepEqual(rulesetChange(false), { enableRulesetIds: ["ads"], disableRulesetIds: [] });
  assert.equal(badgeText(true), "Off");
  assert.equal(badgeText(false), "");
  assert.equal(shouldHideElements(false, "news.example", []), true);
  assert.equal(shouldHideElements(true, "news.example", []), false);
  assert.equal(shouldHideElements(false, "www.example.com", ["example.com"]), false);
});
