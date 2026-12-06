import assert from "node:assert/strict";
import test from "node:test";
import { selectFilterLines } from "./import-lists.js";

const lists = [
  {
    name: "EasyList",
    text: [
      "[Adblock Plus 2.0]",
      "! Version: test",
      "||ad.doubleclick.net^",
      "||bucket.s3.amazonaws.com^",
      "||zzzz-rare-ad.test^",
      "||popup.example^$popup",
      "##.ad-banner",
      "||googlesyndication.com^$domain=youtube.com",
    ].join("\n"),
  },
  {
    name: "EasyPrivacy",
    text: [
      "||scorecardresearch.com^",
      "||google-analytics.com^$script,third-party,xmlhttprequest",
      "@@||ad.doubleclick.net/pixel^",
      "@@||unrelated.example/track.js^",
    ].join("\n"),
  },
];

const ranks = new Map<string, number>([
  ["doubleclick.net", 48],
  ["amazonaws.com", 3],
  ["scorecardresearch.com", 200],
  ["google-analytics.com", 90],
]);

test("prefers common ad and tracker hosts and keeps a matching exception", () => {
  const { lines, stats } = selectFilterLines(lists, ranks, 3);
  assert.equal(stats.blocks + stats.allows, 3);
  assert.ok(lines.includes("||ad.doubleclick.net^"));
  assert.ok(lines.includes("||google-analytics.com^$script,third-party,xmlhttprequest"));
  assert.ok(lines.includes("@@||ad.doubleclick.net/pixel^"));
  assert.equal(lines.includes("||bucket.s3.amazonaws.com^"), false);
  assert.equal(lines.includes("||zzzz-rare-ad.test^"), false);
  assert.equal(lines.includes("||popup.example^$popup"), false);
  assert.equal(lines.includes("||googlesyndication.com^$domain=youtube.com"), false);
  assert.equal(lines.includes("@@||unrelated.example/track.js^"), false);
});

test("keeps the best block when one exception would otherwise use the only slot", () => {
  const { lines, stats } = selectFilterLines(lists, ranks, 1);
  assert.equal(stats.blocks, 1);
  assert.equal(stats.allows, 0);
  assert.deepEqual(lines, ["||ad.doubleclick.net^"]);
});

test("does not invent rules past the cap", () => {
  const { stats } = selectFilterLines(lists, ranks, 30_000);
  assert.ok(stats.blocks + stats.allows <= 30_000);
  assert.ok(stats.candidateHosts >= 4);
});
