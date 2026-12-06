import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Chrome's guaranteed static-rule budget for one extension, across every
 * enabled static ruleset. Rules past this number depend on a shared browser
 * pool and are not guaranteed. See declarativeNetRequest.GUARANTEED_MINIMUM_STATIC_RULES.
 */
export const GUARANTEED_MINIMUM_STATIC_RULES = 30_000;

/** Compiler safety bound. Chrome rejects a ruleset that contains an illegal urlFilter. */
const MAX_URL_FILTER_LENGTH = 1000;

/**
 * Resource types set only when a filter names types. When a filter names none,
 * the field is omitted and Chrome blocks every type except main_frame.
 * webtransport and webbundle are omitted so a ruleset stays valid on Chrome 120.
 */
const NAMED_RESOURCE_TYPES = [
  "main_frame",
  "sub_frame",
  "stylesheet",
  "script",
  "image",
  "font",
  "object",
  "xmlhttprequest",
  "ping",
  "csp_report",
  "media",
  "websocket",
  "other",
] as const;

type ResourceType = (typeof NAMED_RESOURCE_TYPES)[number];

const RESOURCE_ALIASES: Record<string, ResourceType> = {
  script: "script",
  image: "image",
  stylesheet: "stylesheet",
  css: "stylesheet",
  xmlhttprequest: "xmlhttprequest",
  xhr: "xmlhttprequest",
  subdocument: "sub_frame",
  font: "font",
  media: "media",
  object: "object",
  ping: "ping",
  beacon: "ping",
  websocket: "websocket",
  other: "other",
  document: "main_frame",
  doc: "main_frame",
};

const PRIORITY_BLOCK = 1;
const PRIORITY_ALLOW = 2;
const PRIORITY_IMPORTANT_BLOCK = 3;
const PRIORITY_IMPORTANT_ALLOW = 4;

export interface DnrCondition {
  urlFilter: string;
  resourceTypes?: ResourceType[];
  excludedResourceTypes?: ResourceType[];
  domainType?: "firstParty" | "thirdParty";
  initiatorDomains?: string[];
  excludedInitiatorDomains?: string[];
  isUrlFilterCaseSensitive?: boolean;
}

export interface DnrRule {
  id: number;
  priority: number;
  action: { type: "block" | "allow" };
  condition: DnrCondition;
}

export interface CompileStats {
  lines: number;
  emitted: number;
  skipped: number;
  truncated: number;
  cap: number;
  skipReasons: Record<string, number>;
}

export interface CompileResult {
  rules: DnrRule[];
  stats: CompileStats;
}

interface ParsedNetworkRule {
  action: "block" | "allow";
  priority: number;
  condition: DnrCondition;
}

type Classified =
  | { kind: "skip"; reason: string }
  | { kind: "rule"; rule: ParsedNetworkRule };

export function repoRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(path.join(dir, "package.json"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  throw new Error("Could not find the repository root (package.json).");
}

export function compileFilters(source: string, maxRules = GUARANTEED_MINIMUM_STATIC_RULES): CompileResult {
  if (!Number.isInteger(maxRules) || maxRules < 1 || maxRules > GUARANTEED_MINIMUM_STATIC_RULES) {
    throw new Error(`maxRules must be an integer from 1 to ${GUARANTEED_MINIMUM_STATIC_RULES}.`);
  }

  const text = source.replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/);
  const rules: DnrRule[] = [];
  const skipReasons: Record<string, number> = {};
  let truncated = 0;

  for (const original of lines) {
    const classified = classifyLine(original.trim());
    if (classified.kind === "skip") {
      skipReasons[classified.reason] = (skipReasons[classified.reason] ?? 0) + 1;
      continue;
    }
    if (rules.length >= maxRules) {
      truncated += 1;
      continue;
    }
    rules.push({
      id: rules.length + 1,
      priority: classified.rule.priority,
      action: { type: classified.rule.action },
      condition: classified.rule.condition,
    });
  }

  const skipped = Object.values(skipReasons).reduce((sum, count) => sum + count, 0);
  return {
    rules,
    stats: {
      lines: lines.length,
      emitted: rules.length,
      skipped,
      truncated,
      cap: maxRules,
      skipReasons,
    },
  };
}

export function formatRules(rules: DnrRule[]): string {
  return `${JSON.stringify(rules, null, 2)}\n`;
}

function classifyLine(line: string): Classified {
  if (line.length === 0) {
    return { kind: "skip", reason: "empty" };
  }
  if (line.startsWith("!")) {
    return { kind: "skip", reason: "comment" };
  }
  if (line.startsWith("[")) {
    return { kind: "skip", reason: "metadata" };
  }
  if (isCosmetic(line)) {
    return { kind: "skip", reason: "cosmetic" };
  }

  let body = line;
  let allow = false;
  if (body.startsWith("@@")) {
    allow = true;
    body = body.slice(2);
  }

  const dollar = body.indexOf("$");
  const pattern = dollar === -1 ? body : body.slice(0, dollar);
  const optionText = dollar === -1 ? "" : body.slice(dollar + 1);

  if (isRegexPattern(pattern)) {
    return { kind: "skip", reason: "regex" };
  }

  const urlFilter = toUrlFilter(pattern);
  if (urlFilter === null) {
    return { kind: "skip", reason: "invalid-pattern" };
  }

  const parsedOptions = parseOptions(optionText);
  if (parsedOptions === null) {
    return { kind: "skip", reason: "unsupported-option" };
  }

  const condition: DnrCondition = { urlFilter };
  if (parsedOptions.resourceTypes) {
    condition.resourceTypes = parsedOptions.resourceTypes;
  }
  if (parsedOptions.excludedResourceTypes) {
    condition.excludedResourceTypes = parsedOptions.excludedResourceTypes;
  }
  if (parsedOptions.domainType) {
    condition.domainType = parsedOptions.domainType;
  }
  if (parsedOptions.initiatorDomains) {
    condition.initiatorDomains = parsedOptions.initiatorDomains;
  }
  if (parsedOptions.excludedInitiatorDomains) {
    condition.excludedInitiatorDomains = parsedOptions.excludedInitiatorDomains;
  }
  if (parsedOptions.matchCase) {
    condition.isUrlFilterCaseSensitive = true;
  }

  const important = parsedOptions.important;
  const priority = allow
    ? important
      ? PRIORITY_IMPORTANT_ALLOW
      : PRIORITY_ALLOW
    : important
      ? PRIORITY_IMPORTANT_BLOCK
      : PRIORITY_BLOCK;

  return {
    kind: "rule",
    rule: {
      action: allow ? "allow" : "block",
      priority,
      condition,
    },
  };
}

function isCosmetic(line: string): boolean {
  return (
    line.includes("##") ||
    line.includes("#@#") ||
    line.includes("#?#") ||
    line.includes("#$#") ||
    line.includes("#%#")
  );
}

function isRegexPattern(pattern: string): boolean {
  return pattern.startsWith("/") && pattern.endsWith("/") && pattern.length > 2;
}

function toUrlFilter(pattern: string): string | null {
  if (pattern.length === 0 || pattern.length > MAX_URL_FILTER_LENGTH) {
    return null;
  }
  if (!/^[\x21-\x7E]+$/.test(pattern)) {
    return null;
  }
  if (pattern.startsWith("||*") || pattern.includes("\\")) {
    return null;
  }

  let body = pattern;
  if (body.startsWith("||")) {
    body = body.slice(2);
  } else if (body.startsWith("|")) {
    body = body.slice(1);
  }
  if (body.endsWith("|")) {
    body = body.slice(0, -1);
  }
  if (body.includes("|")) {
    return null;
  }

  const literals = body.replace(/[*^]/g, "");
  if (literals.length < 4 || !/[./]/.test(literals)) {
    return null;
  }
  return pattern;
}

interface ParsedOptions {
  important: boolean;
  matchCase: boolean;
  domainType?: "firstParty" | "thirdParty";
  resourceTypes?: ResourceType[];
  excludedResourceTypes?: ResourceType[];
  initiatorDomains?: string[];
  excludedInitiatorDomains?: string[];
}

function parseOptions(optionText: string): ParsedOptions | null {
  const result: ParsedOptions = { important: false, matchCase: false };
  if (optionText.length === 0) {
    return result;
  }

  const includedTypes: ResourceType[] = [];
  const excludedTypes: ResourceType[] = [];
  let sawType = false;
  let includeFirst = false;
  let includeThird = false;
  let excludeFirst = false;
  let excludeThird = false;

  for (const rawToken of optionText.split(",")) {
    const token = rawToken.trim();
    if (token.length === 0) {
      return null;
    }

    if (token === "important") {
      result.important = true;
      continue;
    }
    if (token === "match-case") {
      result.matchCase = true;
      continue;
    }
    if (token === "third-party" || token === "3p") {
      includeThird = true;
      continue;
    }
    if (token === "first-party" || token === "1p") {
      includeFirst = true;
      continue;
    }
    if (token === "~third-party" || token === "~3p") {
      excludeThird = true;
      continue;
    }
    if (token === "~first-party" || token === "~1p") {
      excludeFirst = true;
      continue;
    }

    const domain = parseDomainToken(token);
    if (domain) {
      if (domain.kind === "invalid") {
        return null;
      }
      result.initiatorDomains = domain.include;
      result.excludedInitiatorDomains = domain.exclude;
      continue;
    }

    const negated = token.startsWith("~");
    const name = negated ? token.slice(1) : token;
    const resource = RESOURCE_ALIASES[name];
    if (!resource) {
      return null;
    }
    sawType = true;
    const bucket = negated ? excludedTypes : includedTypes;
    if (!bucket.includes(resource)) {
      bucket.push(resource);
    }
  }

  if ((includeFirst && excludeFirst) || (includeThird && excludeThird)) {
    return null;
  }
  const wantFirst = includeFirst || excludeThird;
  const wantThird = includeThird || excludeFirst;
  if (wantFirst && !wantThird) {
    result.domainType = "firstParty";
  } else if (wantThird && !wantFirst) {
    result.domainType = "thirdParty";
  }

  if (sawType) {
    if (includedTypes.length > 0) {
      const excluded = new Set(excludedTypes);
      const types = orderTypes(includedTypes.filter((type) => !excluded.has(type)));
      if (types.length === 0) {
        return null;
      }
      result.resourceTypes = types;
    } else {
      result.excludedResourceTypes = orderTypes(excludedTypes);
    }
  }

  if (result.initiatorDomains && result.initiatorDomains.length === 0) {
    delete result.initiatorDomains;
  }
  if (result.excludedInitiatorDomains && result.excludedInitiatorDomains.length === 0) {
    delete result.excludedInitiatorDomains;
  }
  return result;
}

function orderTypes(types: ResourceType[]): ResourceType[] {
  const selected = new Set(types);
  return NAMED_RESOURCE_TYPES.filter((type) => selected.has(type));
}

function parseDomainToken(
  token: string,
): { kind: "domains"; include: string[]; exclude: string[] } | { kind: "invalid" } | null {
  const equals = token.indexOf("=");
  if (equals === -1) {
    return null;
  }
  const key = token.slice(0, equals);
  if (key !== "domain") {
    return { kind: "invalid" };
  }
  const value = token.slice(equals + 1);
  if (value.length === 0) {
    return { kind: "invalid" };
  }

  const include: string[] = [];
  const exclude: string[] = [];
  for (const part of value.split("|")) {
    if (part.length === 0) {
      return { kind: "invalid" };
    }
    const negated = part.startsWith("~");
    let host = negated ? part.slice(1) : part;
    if (host.startsWith("*.")) {
      host = host.slice(2);
    } else if (host.startsWith(".")) {
      host = host.slice(1);
    }
    if (!isHostname(host)) {
      return { kind: "invalid" };
    }
    (negated ? exclude : include).push(host);
  }
  if (include.length > 1000 || exclude.length > 1000) {
    return { kind: "invalid" };
  }
  return { kind: "domains", include, exclude };
}

function isHostname(host: string): boolean {
  if (host.length === 0 || host.length > 253) {
    return false;
  }
  if (!/^[a-z0-9.-]+$/i.test(host)) {
    return false;
  }
  if (host.startsWith("-") || host.endsWith("-") || host.includes("..")) {
    return false;
  }
  return host.includes(".");
}

interface CliOptions {
  input: string;
  output: string;
  max: number;
}

function parseArgs(argv: string[]): CliOptions {
  let input = "filters/easylist-sample.txt";
  let output = "rules/rules.json";
  let max = GUARANTEED_MINIMUM_STATIC_RULES;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help") {
      console.log(
        "Usage: node dist-scripts/compile-rules.js [--input filters/easylist-sample.txt] [--output rules/rules.json] [--max 30000]",
      );
      process.exit(0);
    }
    if (arg === "--input" || arg === "--output" || arg === "--max") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`${arg} needs a value.`);
      }
      i += 1;
      if (arg === "--input") {
        input = value;
      } else if (arg === "--output") {
        output = value;
      } else {
        max = Number(value);
      }
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { input, output, max };
}

function printSummary(stats: CompileStats, output: string): void {
  console.log(`rules: ${stats.emitted}`);
  console.log(`skipped: ${stats.skipped}`);
  console.log(`truncated: ${stats.truncated}`);
  console.log(`cap: ${stats.cap}`);
  console.log(`output: ${output}`);
  for (const key of Object.keys(stats.skipReasons).sort()) {
    console.log(`skip.${key}: ${stats.skipReasons[key]}`);
  }
  if (stats.truncated > 0) {
    console.warn(
      `Stopped at ${stats.cap} rules. ${stats.truncated} more network filters were left out so the extension stays within Chrome's guaranteed static-rule count.`,
    );
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
}

function main(): void {
  const root = repoRoot();
  const args = parseArgs(process.argv.slice(2));
  const inputPath = path.resolve(root, args.input);
  const outputPath = path.resolve(root, args.output);
  const source = readFileSync(inputPath, "utf8");
  const result = compileFilters(source, args.max);
  if (result.stats.emitted === 0) {
    printSummary(result.stats, outputPath);
    throw new Error("The compiler produced zero rules.");
  }
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, formatRules(result.rules));
  printSummary(result.stats, path.relative(root, outputPath));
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
