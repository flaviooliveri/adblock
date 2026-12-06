import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { renderCosmeticList, selectCosmeticSelectors } from "./compile-cosmetic.js";
import { compileFilters, GUARANTEED_MINIMUM_STATIC_RULES, repoRoot, type DnrRule } from "./compile-rules.js";

/**
 * Downloads EasyList and EasyPrivacy, keeps the whole-host rules that block
 * the most common ad and tracker hosts, and writes the compiler input.
 * This runs in Node when someone updates the snapshot. The extension never
 * downloads a list.
 */

const LIST_SOURCES = [
  {
    name: "EasyList",
    urls: [
      "https://easylist.to/easylist/easylist.txt",
      "https://raw.githubusercontent.com/easylist/easylist/master/easylist/easylist.txt",
    ],
  },
  {
    name: "EasyPrivacy",
    urls: [
      "https://easylist.to/easylist/easyprivacy.txt",
      "https://raw.githubusercontent.com/easylist/easylist/master/easyprivacy/easyprivacy.txt",
    ],
  },
] as const;

const TRANCO_URL = "https://tranco-list.eu/top-1m.csv.zip";
const OUTPUT = "filters/lists.txt";
const COSMETIC_OUTPUT = "filters/cosmetic.txt";

/**
 * Shared hosting and CDN suffixes. A bucket on one of these is not popular
 * just because the platform is. Popularity stops at the suffix.
 */
const SHARED_SUFFIXES = [
  "amazonaws.com",
  "cloudfront.net",
  "akamai.net",
  "akamaihd.net",
  "akamaized.net",
  "cloudflare.com",
  "cloudflare.net",
  "fbcdn.net",
  "windows.net",
  "azureedge.net",
  "azurewebsites.net",
  "azure.com",
  "herokuapp.com",
  "github.io",
  "wordpress.com",
  "blogspot.com",
  "wixsite.com",
  "shopify.com",
  "fastly.net",
  "edgekey.net",
  "edgesuite.net",
  "trafficmanager.net",
  "googleusercontent.com",
  "ggpht.com",
  "ytimg.com",
  "googlevideo.com",
  "gvt1.com",
  "gvt2.com",
  "msecnd.net",
];

const PUBLIC_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "com.au",
  "net.au",
  "org.au",
  "co.nz",
  "co.jp",
  "ne.jp",
  "or.jp",
  "com.br",
  "com.mx",
  "co.za",
  "com.tr",
  "com.tw",
  "com.hk",
  "com.sg",
  "co.in",
  "com.ar",
  "com.co",
  "co.id",
  "com.my",
  "com.ph",
  "com.vn",
  "com.ng",
  "com.pk",
  "com.eg",
  "com.pl",
  "com.ua",
  "co.il",
  "com.cn",
]);

const DOMAIN_TOKEN_SOURCE =
  "(?:^|[^0-9a-z-])([0-9a-z](?:[0-9a-z-]{0,62}[0-9a-z])?(?:\\.[0-9a-z](?:[0-9a-z-]{0,62}[0-9a-z])?)+)";

const WHOLE_HOST = /^\|\|([0-9a-z](?:[0-9a-z-]{0,62}[0-9a-z])?(?:\.[0-9a-z](?:[0-9a-z-]{0,62}[0-9a-z])?)+)\^$/i;

export interface ListSource {
  name: string;
  text: string;
}

export interface SelectionStats {
  cap: number;
  candidateHosts: number;
  blocks: number;
  allows: number;
  uncompilableNetworkLines: number;
}

export interface Selection {
  lines: string[];
  stats: SelectionStats;
}

export function selectFilterLines(
  sources: readonly ListSource[],
  ranks: ReadonlyMap<string, number>,
  cap = GUARANTEED_MINIMUM_STATIC_RULES,
): Selection {
  if (!Number.isInteger(cap) || cap < 1 || cap > GUARANTEED_MINIMUM_STATIC_RULES) {
    throw new Error(`cap must be an integer from 1 to ${GUARANTEED_MINIMUM_STATIC_RULES}.`);
  }

  const mentions = countMentions(sources);
  const blocksByHost = new Map<string, { line: string; rule: DnrRule }>();
  const allows: string[] = [];
  let uncompilableNetworkLines = 0;

  for (const source of sources) {
    for (const raw of source.text.split(/\r?\n/)) {
      const line = raw.trim();
      if (skipObvious(line)) {
        continue;
      }
      const compiled = compileFilters(line);
      if (compiled.rules.length !== 1) {
        uncompilableNetworkLines += 1;
        continue;
      }
      const rule = compiled.rules[0];
      if (!rule) {
        continue;
      }
      if (rule.action.type === "allow") {
        allows.push(line);
        continue;
      }
      const host = wholeHost(line);
      if (!host) {
        continue;
      }
      if (rule.condition.initiatorDomains || rule.condition.excludedInitiatorDomains) {
        continue;
      }
      const current = blocksByHost.get(host);
      if (!current || isBroader(rule, line, current.rule, current.line)) {
        blocksByHost.set(host, { line, rule });
      }
    }
  }

  const ranked = [...blocksByHost.keys()].sort((a, b) => compareHosts(a, b, mentions, ranks));
  const uniqueAllows = [...new Set(allows)].sort((a, b) => a.localeCompare(b));
  const packed = pack(ranked, uniqueAllows, cap, (line, selected) => allowApplies(line, selected));
  const lines = [
    ...packed.allows,
    ...packed.hosts.map((host) => blocksByHost.get(host)?.line).filter((line): line is string => Boolean(line)),
  ];

  return {
    lines,
    stats: {
      cap,
      candidateHosts: blocksByHost.size,
      blocks: packed.hosts.length,
      allows: packed.allows.length,
      uncompilableNetworkLines,
    },
  };
}

export function bestRank(host: string, ranks: ReadonlyMap<string, number>): number | undefined {
  let best = ranks.get(host);
  let current = host;
  while (current.includes(".")) {
    const dot = current.indexOf(".");
    current = current.slice(dot + 1);
    if (!current.includes(".") || PUBLIC_SUFFIXES.has(current) || isShared(current)) {
      break;
    }
    const rank = ranks.get(current);
    if (rank !== undefined && (best === undefined || rank < best)) {
      best = rank;
    }
  }
  return best;
}

function pack(
  ranked: readonly string[],
  allows: readonly string[],
  cap: number,
  applies: (line: string, selected: ReadonlySet<string>) => boolean,
): { hosts: string[]; allows: string[] } {
  const related = (hostCount: number): string[] => {
    const selected = new Set(ranked.slice(0, hostCount));
    return allows.filter((line) => applies(line, selected));
  };

  let bestCount = 0;
  let low = 0;
  let high = Math.min(cap, ranked.length);
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (mid + related(mid).length <= cap) {
      bestCount = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  if (bestCount === 0 && cap > 0 && ranked.length > 0) {
    const hosts = ranked.slice(0, Math.min(cap, ranked.length));
    return { hosts: [...hosts], allows: [] };
  }

  const hosts = ranked.slice(0, bestCount);
  const chosenAllows = related(bestCount).slice(0, Math.max(0, cap - hosts.length));
  return { hosts: [...hosts], allows: chosenAllows };
}

function compareHosts(
  a: string,
  b: string,
  mentions: ReadonlyMap<string, number>,
  ranks: ReadonlyMap<string, number>,
): number {
  const mentionDelta = (mentions.get(b) ?? 0) - (mentions.get(a) ?? 0);
  if (mentionDelta !== 0) {
    return mentionDelta;
  }
  const rankA = bestRank(a, ranks);
  const rankB = bestRank(b, ranks);
  if (rankA !== undefined || rankB !== undefined) {
    if (rankA === undefined) {
      return 1;
    }
    if (rankB === undefined) {
      return -1;
    }
    if (rankA !== rankB) {
      return rankA - rankB;
    }
  }
  const hashDelta = Number(isHashLabel(a)) - Number(isHashLabel(b));
  if (hashDelta !== 0) {
    return hashDelta;
  }
  return a.localeCompare(b);
}

function countMentions(sources: readonly ListSource[]): Map<string, number> {
  const mentions = new Map<string, number>();
  for (const source of sources) {
    for (const raw of source.text.split(/\r?\n/)) {
      const line = raw.trim().toLowerCase();
      if (!line || line.startsWith("!") || line.startsWith("[")) {
        continue;
      }
      const seen = new Set<string>();
      for (const token of domainTokens(line)) {
        let current = token;
        while (current.includes(".") && !seen.has(current)) {
          if (PUBLIC_SUFFIXES.has(current)) {
            break;
          }
          seen.add(current);
          mentions.set(current, (mentions.get(current) ?? 0) + 1);
          if (isShared(current)) {
            break;
          }
          const dot = current.indexOf(".");
          current = current.slice(dot + 1);
        }
      }
    }
  }
  return mentions;
}

function domainTokens(line: string): string[] {
  const tokens: string[] = [];
  for (const match of line.toLowerCase().matchAll(new RegExp(DOMAIN_TOKEN_SOURCE, "gi"))) {
    const token = match[1];
    if (token) {
      tokens.push(token);
    }
  }
  return tokens;
}

function wholeHost(line: string): string | null {
  const pattern = line.split("$", 1)[0] ?? line;
  const match = WHOLE_HOST.exec(pattern);
  return match?.[1]?.toLowerCase() ?? null;
}

function skipObvious(line: string): boolean {
  return (
    line.length === 0 ||
    line.startsWith("!") ||
    line.startsWith("[") ||
    line.includes("##") ||
    line.includes("#@#") ||
    line.includes("#?#") ||
    line.includes("#$#") ||
    line.includes("#%#")
  );
}

function isBroader(nextRule: DnrRule, nextLine: string, currentRule: DnrRule, currentLine: string): boolean {
  const nextScore = restrictiveness(nextRule);
  const currentScore = restrictiveness(currentRule);
  if (nextScore !== currentScore) {
    return nextScore < currentScore;
  }
  if (nextLine.length !== currentLine.length) {
    return nextLine.length < currentLine.length;
  }
  return nextLine.localeCompare(currentLine) < 0;
}

function restrictiveness(rule: DnrRule): number {
  const condition = rule.condition;
  let score = 0;
  if (condition.domainType) {
    score += 1;
  }
  if (condition.resourceTypes || condition.excludedResourceTypes) {
    score += 2;
  }
  if (condition.initiatorDomains || condition.excludedInitiatorDomains) {
    score += 4;
  }
  return score;
}

function allowApplies(line: string, selected: ReadonlySet<string>): boolean {
  for (const token of domainTokens(line)) {
    let current = token;
    while (current.includes(".")) {
      if (selected.has(current)) {
        return true;
      }
      if (PUBLIC_SUFFIXES.has(current) || isShared(current)) {
        break;
      }
      const dot = current.indexOf(".");
      current = current.slice(dot + 1);
    }
  }
  return false;
}

function isShared(host: string): boolean {
  return SHARED_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

function isHashLabel(host: string): boolean {
  const label = host.split(".", 1)[0] ?? host;
  return /^[a-f0-9]{8,}$/i.test(label);
}

function listHeaderValue(text: string, key: string): string | undefined {
  const match = new RegExp(`^! ${key}: (.+)$`, "im").exec(text);
  return match?.[1]?.trim();
}

function renderList(sources: readonly { name: string; text: string }[], lines: readonly string[]): string {
  const header = [
    "[Adblock Plus 2.0]",
    "! Title: Local Ad Blocker list",
    "! This file is the input the compiler reads.",
    "! It is a bounded selection of EasyList and EasyPrivacy. The extension does not download it.",
    "! Licence: https://easylist.to/pages/licence.html",
    "! Homepage: https://easylist.to/",
  ];
  for (const source of sources) {
    const version = listHeaderValue(source.text, "Version");
    const modified = listHeaderValue(source.text, "Last modified");
    const url = LIST_SOURCES.find((item) => item.name === source.name)?.urls[0];
    header.push(`! ${source.name}: ${url ?? source.name}`);
    if (version) {
      header.push(`! ${source.name} version: ${version}`);
    }
    if (modified) {
      header.push(`! ${source.name} last modified: ${modified}`);
    }
  }
  header.push(
    "! Selection: one general whole-host block per host, most common ad and tracker hosts first.",
    "! Common means mentioned most often in these lists, then a better Tranco rank for the host or its site.",
    "! Shared platform suffixes such as amazonaws.com and cloudfront.net do not lend their rank to every bucket.",
    "! Tranco list: https://tranco-list.eu/",
    "!",
  );
  return `${header.join("\n")}\n${lines.join("\n")}\n`;
}

async function fetchText(urls: readonly string[]): Promise<string> {
  let lastError: unknown;
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        headers: { "user-agent": "local-ad-blocker-import/0.2" },
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) {
        throw new Error(`${url} returned ${response.status}`);
      }
      return await response.text();
    } catch (error: unknown) {
      lastError = error;
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Could not download a filter list. ${message}`);
}

function unzipFirst(buffer: Buffer): string {
  const signature = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (signature < 0) {
    throw new Error("Tranco download is not a zip file.");
  }
  const method = buffer.readUInt16LE(signature + 8);
  const compressedSize = buffer.readUInt32LE(signature + 18);
  const nameLength = buffer.readUInt16LE(signature + 26);
  const extraLength = buffer.readUInt16LE(signature + 28);
  const start = signature + 30 + nameLength + extraLength;
  const payload = buffer.subarray(start, start + compressedSize);
  if (method === 0) {
    return payload.toString("utf8");
  }
  if (method === 8) {
    return inflateRawSync(payload).toString("utf8");
  }
  throw new Error(`Unsupported zip method ${method}.`);
}

async function fetchTrancoRanks(): Promise<Map<string, number>> {
  const response = await fetch(TRANCO_URL, {
    headers: { "user-agent": "local-ad-blocker-import/0.2" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(`${TRANCO_URL} returned ${response.status}`);
  }
  const text = unzipFirst(Buffer.from(await response.arrayBuffer()));
  const ranks = new Map<string, number>();
  for (const line of text.split(/\r?\n/)) {
    if (!line) {
      continue;
    }
    const comma = line.indexOf(",");
    if (comma === -1) {
      continue;
    }
    const rank = Number(line.slice(0, comma));
    const host = line.slice(comma + 1).trim().toLowerCase();
    if (Number.isInteger(rank) && host.includes(".")) {
      ranks.set(host, rank);
    }
  }
  if (ranks.size < 100_000) {
    throw new Error("Tranco list was incomplete.");
  }
  return ranks;
}

function renderCosmeticFile(sources: readonly ListSource[], selectors: readonly string[]): string {
  const preamble = [
    "[Adblock Plus 2.0]",
    "! Title: Local Ad Blocker cosmetic list",
    "! This file is the input the cosmetic compiler reads.",
    "! It is a bounded set of generic element-hiding rules. The extension does not download it.",
    "! Licence: https://easylist.to/pages/licence.html",
  ];
  for (const source of sources) {
    const version = listHeaderValue(source.text, "Version");
    const url = LIST_SOURCES.find((item) => item.name === source.name)?.urls[0];
    preamble.push(`! ${source.name}: ${url ?? source.name}`);
    if (version) {
      preamble.push(`! ${source.name} version: ${version}`);
    }
  }
  preamble.push(
    "! Selection: generic ## rules whose selector is one tag plus ids and classes.",
    "! Selectors that appear more often in the lists come first. The cap is 15000.",
    "! Domain-specific, attribute, and procedural filters are omitted so one stylesheet stays fast and does not hide the wrong elements.",
    "!",
  );
  return renderCosmeticList(selectors, preamble);
}

async function main(): Promise<void> {
  const cosmeticOnly = process.argv.includes("--cosmetic-only");
  const sources: ListSource[] = [];
  for (const source of LIST_SOURCES) {
    const text = await fetchText(source.urls);
    sources.push({ name: source.name, text });
  }
  const root = repoRoot();
  if (!cosmeticOnly) {
    const ranks = await fetchTrancoRanks();
    const selection = selectFilterLines(sources, ranks);
    if (selection.stats.blocks === 0) {
      throw new Error("Import selected no block rules.");
    }
    const outputPath = path.join(root, OUTPUT);
    mkdirSync(path.dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, renderList(sources, selection.lines));
    console.log(`candidate hosts: ${selection.stats.candidateHosts}`);
    console.log(`blocks: ${selection.stats.blocks}`);
    console.log(`allows: ${selection.stats.allows}`);
    console.log(`cap: ${selection.stats.cap}`);
    console.log(`output: ${OUTPUT}`);
  }
  const cosmetic = selectCosmeticSelectors(sources.map((source) => source.text));
  if (cosmetic.stats.selected === 0) {
    throw new Error("Import selected no element-hiding rules.");
  }
  const cosmeticPath = path.join(root, COSMETIC_OUTPUT);
  mkdirSync(path.dirname(cosmeticPath), { recursive: true });
  writeFileSync(cosmeticPath, renderCosmeticFile(sources, cosmetic.selectors));
  console.log(`cosmetic generic: ${cosmetic.stats.generic}`);
  console.log(`cosmetic selected: ${cosmetic.stats.selected}`);
  console.log(`cosmetic cap: ${cosmetic.stats.cap}`);
  console.log(`output: ${COSMETIC_OUTPUT}`);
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

if (isDirectRun()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  });
}
