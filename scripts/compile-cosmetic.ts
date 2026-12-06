import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { repoRoot } from "./compile-rules.js";

/**
 * Generic element-hiding rules compiled to one local stylesheet.
 * Only a single id and/or classes (optionally on one tag) are kept.
 * Chrome can match those with its class and id maps, so the sheet stays fast.
 * Domain-specific, attribute, and procedural filters are left out: one global
 * sheet cannot express them without hiding the wrong elements or slowing every page.
 */
export const COSMETIC_SELECTOR_CAP = 15_000;

const INPUT = "filters/cosmetic.txt";
const OUTPUT = "cosmetic/hide.css";

const IDENT = "(?:--[A-Za-z_][A-Za-z0-9_-]*|-[A-Za-z_][A-Za-z0-9_-]*|[A-Za-z_][A-Za-z0-9_-]*)";
const FAST_SELECTOR = new RegExp(`^(?:[a-z][a-z0-9-]*)?(?:[.#]${IDENT})+$`);

export interface CosmeticStats {
  cap: number;
  generic: number;
  selected: number;
  removedByException: number;
}

export interface CosmeticSelection {
  selectors: string[];
  stats: CosmeticStats;
}

export function isFastSelector(selector: string): boolean {
  return selector.length > 1 && selector.length <= 200 && FAST_SELECTOR.test(selector);
}

export function selectCosmeticSelectors(lists: readonly string[], cap = COSMETIC_SELECTOR_CAP): CosmeticSelection {
  if (!Number.isInteger(cap) || cap < 1) {
    throw new Error("cap must be a positive integer.");
  }

  const frequency = new Map<string, number>();
  const generic: string[] = [];
  const seen = new Set<string>();
  const unhide = new Set<string>();

  for (const list of lists) {
    for (const raw of list.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.length === 0 || line.startsWith("!") || line.startsWith("[")) {
        continue;
      }
      if (line.includes("#?#") || line.includes("#$#") || line.includes("#%#")) {
        continue;
      }
      const parsed = parseCosmeticLine(line);
      if (!parsed) {
        continue;
      }
      if (!isFastSelector(parsed.selector)) {
        continue;
      }
      frequency.set(parsed.selector, (frequency.get(parsed.selector) ?? 0) + 1);
      if (parsed.kind === "unhide" && parsed.generic) {
        unhide.add(parsed.selector);
        continue;
      }
      if (parsed.kind === "hide" && parsed.generic && !seen.has(parsed.selector)) {
        seen.add(parsed.selector);
        generic.push(parsed.selector);
      }
    }
  }

  let removedByException = 0;
  const candidates = generic.filter((selector) => {
    if (unhide.has(selector)) {
      removedByException += 1;
      return false;
    }
    return true;
  });

  const selected = candidates
    .sort((a, b) => compareSelectors(a, b, frequency))
    .slice(0, cap);

  return {
    selectors: selected,
    stats: {
      cap,
      generic: generic.length,
      selected: selected.length,
      removedByException,
    },
  };
}

export function renderStylesheet(selectors: readonly string[]): string {
  const rules = selectors.map((selector) => `${selector}{display:none!important}`);
  return `/* Local element hiding compiled from filters/cosmetic.txt. No remote resources. */\n${rules.join("\n")}\n`;
}

export function renderCosmeticList(selectors: readonly string[], preamble: readonly string[]): string {
  return `${[...preamble, ...selectors.map((selector) => `##${selector}`)].join("\n")}\n`;
}

function parseCosmeticLine(line: string): { kind: "hide" | "unhide"; generic: boolean; selector: string } | null {
  if (line.startsWith("#@#")) {
    return { kind: "unhide", generic: true, selector: line.slice(3).trim() };
  }
  const unhideAt = line.indexOf("#@#");
  if (unhideAt > 0) {
    return { kind: "unhide", generic: false, selector: line.slice(unhideAt + 3).trim() };
  }
  if (line.startsWith("##")) {
    return { kind: "hide", generic: true, selector: line.slice(2).trim() };
  }
  const hideAt = line.indexOf("##");
  if (hideAt > 0) {
    return { kind: "hide", generic: false, selector: line.slice(hideAt + 2).trim() };
  }
  return null;
}

function compareSelectors(a: string, b: string, frequency: ReadonlyMap<string, number>): number {
  const frequencyDelta = (frequency.get(b) ?? 0) - (frequency.get(a) ?? 0);
  if (frequencyDelta !== 0) {
    return frequencyDelta;
  }
  const idDelta = Number(b.includes("#")) - Number(a.includes("#"));
  if (idDelta !== 0) {
    return idDelta;
  }
  if (a.length !== b.length) {
    return a.length - b.length;
  }
  return a.localeCompare(b);
}

function selectorsFromList(source: string): string[] {
  const selectors: string[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith("##")) {
      continue;
    }
    const selector = line.slice(2).trim();
    if (!isFastSelector(selector)) {
      throw new Error(`Cosmetic list contains a selector the compiler will not emit: ${selector}`);
    }
    selectors.push(selector);
  }
  return selectors;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return false;
  }
}

function main(): void {
  const root = repoRoot();
  const source = readFileSync(path.join(root, INPUT), "utf8");
  const selectors = selectorsFromList(source);
  if (selectors.length === 0) {
    throw new Error("The cosmetic list produced zero selectors.");
  }
  if (selectors.length > COSMETIC_SELECTOR_CAP) {
    throw new Error(`The cosmetic list has ${selectors.length} selectors. The cap is ${COSMETIC_SELECTOR_CAP}.`);
  }
  const outputPath = path.join(root, OUTPUT);
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, renderStylesheet(selectors));
  console.log(`selectors: ${selectors.length}`);
  console.log(`cap: ${COSMETIC_SELECTOR_CAP}`);
  console.log(`output: ${OUTPUT}`);
}

if (isDirectRun()) {
  try {
    main();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  }
}
