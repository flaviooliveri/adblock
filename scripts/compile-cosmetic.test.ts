import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  COSMETIC_SELECTOR_CAP,
  isFastSelector,
  renderStylesheet,
  selectCosmeticSelectors,
} from "./compile-cosmetic.js";
import { repoRoot } from "./compile-rules.js";

const sample = [
  "##.rare-slot",
  "##.common-slot",
  "news.example##.common-slot",
  "blog.example##.common-slot",
  "##div",
  "##.ad-banner > .inner",
  '##[class^="div-gpt-ad"]',
  "##.ad:has(.sponsor)",
  "example.com##.only-here",
  "#@#.rare-slot",
  "###google_ads",
  "##123bad",
].join("\n");

test("keeps fast generic hides and drops the rest", () => {
  const { selectors, stats } = selectCosmeticSelectors([sample], 10);
  assert.deepEqual(selectors, [".common-slot", "#google_ads"]);
  assert.equal(stats.removedByException, 1);
  assert.equal(isFastSelector(".common-slot"), true);
  assert.equal(isFastSelector("#google_ads"), true);
  assert.equal(isFastSelector(".ad-banner > .inner"), false);
  assert.equal(isFastSelector('[class^="div-gpt-ad"]'), false);
});

test("prefers the most repeated selector when the cap is one", () => {
  const { selectors } = selectCosmeticSelectors([sample], 1);
  assert.deepEqual(selectors, [".common-slot"]);
});

test("stylesheet is local and hides with one rule per selector", () => {
  const css = renderStylesheet(["#google_ads", ".adsbox"]);
  assert.equal(css.includes("http"), false);
  assert.equal(css.includes("url("), false);
  assert.equal(css.includes("@import"), false);
  assert.match(css, /#google_ads\{display:none!important\}/);
  assert.match(css, /\.adsbox\{display:none!important\}/);
});

test("checked-in stylesheet matches the cosmetic list", () => {
  const root = repoRoot();
  const source = readFileSync(path.join(root, "filters", "cosmetic.txt"), "utf8");
  const fromFile = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("##"))
    .map((line) => line.slice(2));
  assert.ok(fromFile.length > 1_000);
  assert.ok(fromFile.length <= COSMETIC_SELECTOR_CAP);
  assert.ok(fromFile.every((selector) => isFastSelector(selector)));
  const selected = new Set(selectCosmeticSelectors([source]).selectors);
  assert.deepEqual(selected, new Set(fromFile));
  const css = readFileSync(path.join(root, "cosmetic", "hide.css"), "utf8");
  assert.equal(css, renderStylesheet(fromFile));
  assert.ok(fromFile.includes("#google_ads"));
  assert.equal(css.includes("http"), false);
  assert.equal(css.includes("url("), false);
  assert.equal(css.includes("@import"), false);
});
