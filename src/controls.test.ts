import assert from "node:assert/strict";
import test from "node:test";
import {
  ALLOW_LIST_CAP,
  ALLOW_PRIORITY,
  BLOCK_ID_START,
  BLOCK_PRIORITY,
  USER_BLOCK_CAP,
  addAllowedHost,
  addUserBlock,
  allowRules,
  badgeText,
  blockRules,
  chooseAdHost,
  dynamicRulePlan,
  hostFromUrl,
  isHostAllowed,
  isSafeSelector,
  normalizeHost,
  readStateFromStorage,
  readUserBlocks,
  removeAllowedHost,
  removeUserHost,
  removeUserSelector,
  rulesetChange,
  selectorFromElement,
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

test("a menu block keeps an ad host and drops the page address", () => {
  const page = "https://news.example/story?id=9";
  assert.equal(
    chooseAdHost({
      hintedHost: "news.example",
      resourceUrls: ["https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub"],
      pageHost: hostFromUrl(page),
    }),
    "pagead2.googlesyndication.com",
  );
  assert.equal(
    chooseAdHost({
      resourceUrls: ["https://news.example/ad.jpg?x=1", page, "javascript:alert(1)", "data:image/gif;base64,AAAA"],
      pageHost: "news.example",
    }),
    null,
  );
  assert.equal(chooseAdHost({ hintedHost: "https://ads.example/path?q=1", pageHost: "news.example" }), null);
  assert.equal(chooseAdHost({ resourceUrls: ["https://ads.example/pixel.gif?cache=1"] }), "ads.example");
});

test("a menu block accepts a specific id or class and rejects a broad selector", () => {
  assert.equal(selectorFromElement("sponsor-unit", ["ad"]), "#sponsor-unit");
  assert.equal(selectorFromElement("a", ["ad", "nav", "sponsor-unit"]), ".sponsor-unit");
  assert.equal(selectorFromElement("", ["ad"]), null);
  assert.equal(isSafeSelector("#sponsor-unit"), true);
  assert.equal(isSafeSelector(".sponsor-unit"), true);
  assert.equal(isSafeSelector(".ad"), false);
  assert.equal(isSafeSelector("div"), false);
  assert.equal(isSafeSelector("#a b"), false);
  assert.equal(isSafeSelector("https://news.example/path"), false);
});

test("menu blocks are host rules above the allow list and leave the shared lists alone", () => {
  const added = addUserBlock({ hosts: [], selectors: [] }, { host: "Ads.Example", selector: "#sponsor-unit" });
  assert.deepEqual(added, { hosts: ["ads.example"], selectors: ["#sponsor-unit"] });
  assert.deepEqual(addAllowedHost([], "news.example"), ["news.example"]);
  const withoutHost = removeUserHost(added, "ads.example");
  assert.deepEqual(withoutHost, { hosts: [], selectors: ["#sponsor-unit"] });
  assert.deepEqual(removeUserSelector(withoutHost, "#sponsor-unit"), { hosts: [], selectors: [] });
  assert.deepEqual(
    readUserBlocks({
      hosts: ["Ads.Example", "https://evil.example/path", "news.example/page"],
      selectors: ["#ok-id", "div > .ad", "https://news.example/", ".ok-class"],
    }),
    { hosts: ["ads.example"], selectors: ["#ok-id", ".ok-class"] },
  );

  const rules = blockRules(["b.example", "a.example", "b.example"]);
  assert.equal(rules[0]?.id, BLOCK_ID_START);
  assert.equal(rules[0]?.priority, BLOCK_PRIORITY);
  assert.deepEqual(rules[0], {
    id: BLOCK_ID_START,
    priority: BLOCK_PRIORITY,
    action: { type: "block" },
    condition: { requestDomains: ["a.example"] },
  });
  const encoded = JSON.stringify(rules);
  assert.equal(encoded.includes("http"), false);
  assert.equal(encoded.includes("url"), false);
  assert.equal(encoded.includes("/"), false);
  assert.equal(encoded.includes("?"), false);

  const plan = dynamicRulePlan(false, ["news.example"], ["ads.example"]);
  assert.equal(plan.allow[0]?.id, 1);
  assert.equal(plan.allow[0]?.priority, ALLOW_PRIORITY);
  assert.equal(plan.block[0]?.id, BLOCK_ID_START);
  assert.equal(plan.block[0]?.priority, BLOCK_PRIORITY);
  assert.deepEqual(dynamicRulePlan(true, ["news.example"], ["ads.example"]).block, []);
  assert.equal(dynamicRulePlan(true, ["news.example"], ["ads.example"]).allow.length, 1);
});

test("menu blocks stop at their own cap", () => {
  const hosts = Array.from({ length: USER_BLOCK_CAP }, (_, index) => `ad${index}.example`);
  const full = addUserBlock({ hosts, selectors: [] }, { host: "extra.example", selector: "#sponsor-unit" });
  assert.equal(full.hosts.length, USER_BLOCK_CAP);
  assert.equal(full.hosts.includes("extra.example"), false);
  assert.deepEqual(full.selectors, ["#sponsor-unit"]);
  const selectors = Array.from({ length: USER_BLOCK_CAP }, (_, index) => `#slot-${index}-box`);
  const capped = addUserBlock({ hosts: [], selectors }, { selector: "#another-slot" });
  assert.equal(capped.selectors.length, USER_BLOCK_CAP);
  assert.equal(capped.selectors.includes("#another-slot"), false);
});
