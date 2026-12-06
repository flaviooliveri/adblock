import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  GUARANTEED_MINIMUM_STATIC_RULES,
  compileFilters,
  formatRules,
  repoRoot,
} from "./compile-rules.js";

test("compiles a domain anchor to one block rule", () => {
  const { rules, stats } = compileFilters("||doubleclick.net^\n");
  assert.equal(stats.emitted, 1);
  assert.equal(stats.truncated, 0);
  assert.deepEqual(rules[0], {
    id: 1,
    priority: 1,
    action: { type: "block" },
    condition: { urlFilter: "||doubleclick.net^" },
  });
});

test("skips comments, metadata, blanks, and cosmetic filters", () => {
  const source = [
    "[Adblock Plus 2.0]",
    "! comment",
    "",
    "##.ad-banner",
    "example.com##.sponsored",
    "@@example.com#@#.ad",
    "||pubmatic.com^",
  ].join("\n");
  const { rules, stats } = compileFilters(source);
  assert.equal(rules.length, 1);
  assert.equal(rules[0]?.condition.urlFilter, "||pubmatic.com^");
  assert.equal(stats.skipReasons.comment, 1);
  assert.equal(stats.skipReasons.metadata, 1);
  assert.equal(stats.skipReasons.empty, 1);
  assert.equal(stats.skipReasons.cosmetic, 3);
});

test("maps exceptions, type options, and third-party", () => {
  const { rules } = compileFilters(
    ["@@||ads.example.com^", "||cdn.example.net^$script,third-party", "||img.example.org^$~image"].join("\n"),
  );
  assert.equal(rules[0]?.action.type, "allow");
  assert.equal(rules[0]?.priority, 2);
  assert.deepEqual(rules[1]?.condition.resourceTypes, ["script"]);
  assert.equal(rules[1]?.condition.domainType, "thirdParty");
  assert.deepEqual(rules[2]?.condition.excludedResourceTypes, ["image"]);
  assert.equal(rules[2]?.condition.resourceTypes, undefined);
});

test("gives important rules a higher priority than normal exceptions", () => {
  const { rules } = compileFilters(["||ads.example.com^$important", "@@||ads.example.com^$important"].join("\n"));
  assert.equal(rules[0]?.priority, 3);
  assert.equal(rules[1]?.priority, 4);
});

test("maps a domain option onto initiator domains", () => {
  const { rules } = compileFilters("||ads.example.net^$domain=news.example|~shop.example\n");
  assert.deepEqual(rules[0]?.condition.initiatorDomains, ["news.example"]);
  assert.deepEqual(rules[0]?.condition.excludedInitiatorDomains, ["shop.example"]);
});

test("skips regex filters and options this compiler does not represent", () => {
  const { rules, stats } = compileFilters(
    ["/ad-banner\\d+/\n", "||track.example^$csp=script-src 'none'\n", "||real.example^"].join("\n"),
  );
  assert.equal(rules.length, 1);
  assert.equal(rules[0]?.condition.urlFilter, "||real.example^");
  assert.equal(stats.skipReasons.regex, 1);
  assert.equal(stats.skipReasons["unsupported-option"], 1);
});

test("stops at the requested cap and refuses a cap above Chrome's guarantee", () => {
  const source = ["||one.example^", "||two.example^", "||three.example^"].join("\n");
  const { rules, stats } = compileFilters(source, 2);
  assert.deepEqual(
    rules.map((rule) => rule.id),
    [1, 2],
  );
  assert.equal(stats.truncated, 1);
  assert.equal(stats.cap, 2);
  assert.throws(() => compileFilters(source, GUARANTEED_MINIMUM_STATIC_RULES + 1), /maxRules/);
});

test("rejects patterns that would match far too broadly", () => {
  const { rules, stats } = compileFilters("||*\n||ab^\n*\n||doubleclick.net^\n");
  assert.equal(rules.length, 1);
  assert.equal(rules[0]?.condition.urlFilter, "||doubleclick.net^");
  assert.equal(stats.skipReasons["invalid-pattern"], 3);
});

test("checked-in rules match the selected EasyList and EasyPrivacy snapshot", () => {
  const root = repoRoot();
  const source = readFileSync(path.join(root, "filters", "lists.txt"), "utf8");
  const compiled = compileFilters(source);
  const checkedIn = readFileSync(path.join(root, "rules", "rules.json"), "utf8");
  assert.equal(checkedIn, formatRules(compiled.rules));
  assert.equal(compiled.stats.truncated, 0);
  assert.ok(compiled.rules.length >= 20_000);
  assert.ok(compiled.rules.length <= GUARANTEED_MINIMUM_STATIC_RULES);

  const filters = compiled.rules.map((rule) => rule.condition.urlFilter);
  for (const host of ["doubleclick.net", "googlesyndication.com", "amazon-adsystem.com", "taboola.com"]) {
    assert.ok(
      filters.some((filter) => filter.includes(host)),
      host,
    );
  }
  assert.ok(filters.some((filter) => filter.includes("google-analytics.com") || filter.includes("scorecardresearch.com")));
  for (const blocked of ["||google.com^", "||facebook.com^", "||amazonaws.com^"]) {
    assert.equal(filters.includes(blocked), false);
  }
  const ids = compiled.rules.map((rule) => rule.id);
  assert.deepEqual(ids, ids.map((_, index) => index + 1));
});
