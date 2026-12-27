import { z } from "zod";
import { staleRefCause } from "./failure-notice.ts";
import { parseProtectedMass, tokenBounds } from "./status-notice.ts";

const count = z.int().nonnegative();
const positive = z.int().positive();
const percent = z.int().min(0).max(100);
const tokens = z.string().regex(/^(?:0|[1-9]\d{0,2}|[1-9]\d{0,12}\.\dK)$/);
const portion = z.object({ tokens, percent });
const integer = /(?:0|[1-9]\d{0,15})/.source;
const decimal = String.raw`${integer}(?:\.\d{1,22})?`;

// Raw JS numeric interpolation emits the shortest round-trippable spelling.
function canonicalNumber(text: string): boolean {
  const value = Number(text);
  return Math.abs(value) <= Number.MAX_SAFE_INTEGER && String(value) === text;
}

// Context analysis uses fmtKtok, not the breakdown's one-decimal notation.
// Below 10K the hourly slopes are printed as raw numbers, including negative inflow.
const analysisTokens = z.string().regex(/^(?:[1-9]\d{0,3}|[1-9]\d{1,12}K)$/);
const hourlyRate = z.string().regex(new RegExp(String.raw`^(?:[1-9]\d{1,12}K|-?${decimal})$`))
  .refine(value => value.endsWith("K") || (Number(value) < 10000 && canonicalNumber(value)));

function analysisBounds(value: string): [number, number] {
  if (!value.endsWith("K")) return [Number(value), Number(value)];
  const tokens = Number(value.slice(0, -1)) * 1000;
  return [Math.max(10_000, tokens - 500), tokens + 500];
}

const usageVerdict = z.object({
  trend: z.enum(["climbing", "falling", "plateau"]), inflow: hourlyRate, drain: hourlyRate,
}).refine(({ trend, inflow, drain }) => {
  // The upstream verdict compares unrounded rates. Allow every value that
  // could have produced the displayed K amounts, including ties at a boundary.
  const [lowIn, highIn] = analysisBounds(inflow);
  const [lowOut, highOut] = analysisBounds(drain);
  if (lowOut < 0) return false;
  if (trend === "climbing") return highIn > lowOut * 1.15;
  if (trend === "falling") return lowIn < highOut * 0.85;
  return lowIn <= highOut * 1.15 && highIn >= lowOut * 0.85;
});
const distillationVerdict = z.object({
  ready: z.boolean(), pool: analysisTokens, threshold: analysisTokens,
}).refine(({ ready, pool, threshold }) => {
  const [low, high] = analysisBounds(pool);
  const [min, max] = analysisBounds(threshold);
  return ready ? high > min || pool === threshold : low < max && high > min / 2;
});

const instant = z.iso.datetime({ precision: 3 });
const nativeCompaction = z.object({
  lane: z.string().regex(/^(?:unknown lane|[a-zA-Z][\w.-]{0,63})$/),
  at: instant,
  pendingRebase: z.boolean(),
  rebasedAt: instant.optional(),
}).refine(({ at, pendingRebase, rebasedAt }) => !rebasedAt || (!pendingRebase && rebasedAt >= at));
const shortTokens = z.string().regex(/^(?:[1-9]\d{0,2}|~[1-9](?:\.[1-9]|\d{1,11})?K)$/);
const ref = String.raw`m((?!00000)(?:\d{5}|[1-9]\d{5,6}))`;
const refPair = new RegExp(`^${ref}–${ref}$`);
const deadSpan = new RegExp(`^${ref}(?:–${ref})?$`);
// Bili only prints the last ten events. An abbreviated ledger could hide a
// confirmed conflict, and its full reap count cannot be reconstructed.
const maxConflictEvents = 10;
const rangeFields = {
  range: z.string(), count: positive, tokens, users: positive.optional(), dangerous: z.literal(true).optional(),
};
const overviewRange = z.union([
  z.strictObject({ ...rangeFields, toolPercent: percent, textPercent: percent }),
  z.strictObject({ ...rangeFields, protectedTokens: tokens, compressibleTokens: tokens.optional() }),
]).refine(row => {
  if (row.users && row.users > row.count) return false;
  if ("toolPercent" in row) return row.toolPercent + row.textPercent === 100;
  if (row.protectedTokens === "0" || row.compressibleTokens === "0") return false;
  if (!row.compressibleTokens) return !row.dangerous && !row.users && row.tokens === row.protectedTokens;
  if (row.count < 2 || row.users === row.count) return false;
  const [totalMin, totalMax] = tokenBounds(row.tokens);
  const [low, high] = tokenBounds(row.compressibleTokens);
  const [protectedMin, protectedMax] = tokenBounds(row.protectedTokens);
  return low + protectedMin <= totalMax && high + protectedMax >= totalMin;
});

export const overviewNoticeSchema = z.object({
  raw: z.string(),
  surface: z.string().optional(),
  tool: portion,
  text: portion,
  summaries: portion,
  top: z.array(z.object({ name: z.string(), percent })).max(3),
  blocks: z.object({
    total: count, original: tokens, summary: tokens,
    rows: z.array(z.object({
      id: z.string(), tier: z.string(), original: tokens, summary: tokens, count, topic: z.string(),
    })),
  }),
  retired: z.strictObject({ total: positive, summary: tokens }).optional(),
  protectedMass: z.strictObject({ total: shortTokens, hard: count, zone: count }).optional(),
  forkSkipped: positive.optional(),
  keepalive: z.strictObject({ pings: count, lastHitMinutes: count.optional() }).optional(),
  billed: z.object({
    input: count, estimated: count.optional(), ratio: z.string().regex(/^\d+\.\d×$/).optional(),
    ageMinutes: count.optional(), bounded: z.boolean(), estimateLow: z.literal(true).optional(),
  }).refine(({ estimateLow, input, estimated, ratio, ageMinutes }) => {
    if (!estimateLow) return true;
    if (!estimated || (ageMinutes !== undefined && ageMinutes < 2)) return false;
    // The upstream threshold uses the unrounded ratio, even when the display rounds up to 1.5×.
    const actual = input / estimated;
    return actual >= 1.5 && ratio === `${actual.toFixed(1)}×`;
  }).optional(),
  analysis: z.object({
    commits: count.optional(), tokens: z.string().optional(), injects: count.optional(), duration: z.string().optional(),
    startedHeavy: z.object({
      tokens: analysisTokens, messages: positive, size: z.string().regex(/^(?:0|[1-9]\d{0,12})\.\d[KM]iB$/),
    }).optional(),
    usage: usageVerdict.optional(),
    underHarvest: z.object({
      under: positive, total: z.int().min(3).max(200),
      worstPercent: percent.max(50), at: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    }).refine(({ under, total }) => under <= total).optional(),
    distillation: distillationVerdict.optional(),
  }).optional(),
  nudge: z.enum(["idle", "active"]).optional(),
  pressure: z.enum(["emergency", "overLimit", "escalation", "lowMass"]).optional(),
  ranges: z.object({
    total: count,
    rows: z.array(overviewRange),
  }).optional(),
  uncoveredHistory: z.object({
    messages: positive, runs: positive, tokens: shortTokens,
    rows: z.array(z.object({ refs: z.string().regex(refPair), count: positive, tokens: shortTokens })).min(1).max(5),
  }).optional(),
  deadRefs: z.object({
    total: positive, spans: z.array(z.string().regex(deadSpan)).min(1).max(8), more: count,
  }).optional(),
  nativeCompaction: nativeCompaction.optional(),
  unknownRefs: z.literal(true).optional(),
  store: z.strictObject({
    items: count, hits: count, calls: count, delivered: positive.optional(), dropped: positive.optional(),
    rangeRestores: positive.optional(),
  }).refine(({ items, hits, calls, delivered, dropped }) =>
    (items > 0 || calls > 0) && hits <= calls && (delivered ?? 0) + (dropped ?? 0) <= hits).optional(),
  blockSpans: positive.optional(),
  retrievalQuality: z.strictObject({
    total: positive, precise: positive.optional(), percent: percent.optional(),
  }).refine(({ total, precise, percent }) => precise === undefined
    ? percent === undefined
    : precise <= total && percent === Math.round((precise / total) * 100)).optional(),
  storage: z.string().optional(),
  cacheRoutingBlocked: z.strictObject({ destinations: positive.max(64) }).optional(),
  archive: z.strictObject({ total: positive }).optional(),
  conflicts: z.strictObject({
    total: positive.max(maxConflictEvents), active: count, historical: count, reaped: positive,
  }).refine(({ total, active, historical, reaped }) => active + historical === total && reaped >= total).optional(),
  pckOff: z.boolean(),
  undecryptedTunnels: positive.optional(),
  unrecognizedPaths: z.object({
    requests: z.int().positive(),
    paths: z.int().positive(),
  }).refine(({ requests, paths }) => requests >= paths).optional(),
});

export type OverviewNotice = z.infer<typeof overviewNoticeSchema>;

const prefix = /^(?:[ \t]*\n)*(?:---(?:[ \t]*\n)+)?(?:📊 \[ACP\] acp_status result:\n)?\[acp-status\]\n/;
const suffix = "\n[/acp-status]";
const surfaceLine = /^ACTIVE SURFACE: ((?:pack=[\w.-]+(?: v[\w.-]+)?(?: \| (?=host=)|$))?(?:host=[\w.-]+(?: \d+\.\d+\.\d+(?:[-+][\w.-]+)?(?: \([\w.-]+\))?)?)?)$/;
const breakdown = /^CONTEXT BREAKDOWN\n  (\S+) tool \((100|[1-9]?\d)%\) \| (\S+) text \((100|[1-9]?\d)%\) \| (\S+) summaries \((100|[1-9]?\d)%\)(?:\n  Top tools: (.+))?$/;
const blockHeader = /^COMPRESSED BLOCKS — ([1-9]\d{0,15}) active \((\S+) summary, (\S+) original\)(?:\n  Tier usage: (.+))?$/;
const blockRow = /^  (b[1-9]\d{0,8}) \((T[123])\)  ([\d.K]+)→([\d.K]+)  ([1-9]\d{0,15}) msgs  "(.+)"$/;

function validTiers(line: string, { total, rows }: OverviewNotice["blocks"]): boolean {
  const parts = line.split(" | ", 4);
  if (parts.length < 2 || parts.length > 3) return false;
  let previous = "";
  let sum = 0;
  for (const part of parts) {
    const tier = /^(T[123]): (\S+) \(([1-9]\d{0,15}) blocks\)$/.exec(part);
    if (!tier || tier[1] <= previous || !tokens.safeParse(tier[2]).success) return false;
    previous = tier[1];
    const size = Number(tier[3]);
    if (rows.filter(row => row.tier === tier[1]).length > size) return false;
    sum += size;
  }
  return sum === total && rows.every(row => line.includes(row.tier));
}

function parseBlocks(parts: string[]): OverviewNotice["blocks"] | undefined {
  const section = parts.shift() ?? "";
  if (section === "COMPRESSED BLOCKS\n  No compressed blocks.") {
    return { total: 0, original: "0", summary: "0", rows: [] };
  }
  const header = blockHeader.exec(section);
  if (!header) return;
  const [, size, summary, original, tiers] = header;
  const total = Number(size);
  const lines = parts.shift()?.split("\n");
  if (!lines?.length) return;
  const rows: OverviewNotice["blocks"]["rows"] = [];
  const ids = new Set<string>();
  for (const line of lines) {
    const match = blockRow.exec(line);
    if (!match) break;
    const [, id, tier, original, summary, count, topic] = match;
    if (!topic.trim() || ids.has(id)) return;
    ids.add(id);
    rows.push({ id, tier, original, summary, count: Number(count), topic });
  }
  if (!rows.length || rows.length > total) return;
  const missing = total - rows.length;
  if (missing) {
    const footer = `  ... and ${missing} more blocks not shown (scope:"compressed", limit:${total} for full list)`;
    if (lines.pop() !== footer) return;
  }
  if (lines.length !== rows.length) return;
  const blocks = { total, summary, original, rows };
  if (tiers ? !validTiers(tiers, blocks) : rows.some(row => row.tier !== rows[0].tier)) return;
  return blocks;
}

const retiredHeader = /^RETIRED BLOCKS — ([1-9]\d{0,8}) out of the resident view \((\S+) summary kept off the wire\)$/;
const retiredRow = /^  b([1-9]\d{0,8}) \(T[123]\)  (\S+) summary  ([1-9]\d{0,15}) msgs  "(.+)"$/;
const retiredAdvice = "  acp_restore({ blockId }) puts a block back into the view; decompress/search_context work on retired blocks as usual.";

function parseRetired(section: string, blocks: OverviewNotice["blocks"], known: Map<string, number>): OverviewNotice["retired"] {
  const [heading, ...lines] = section.split("\n");
  const header = retiredHeader.exec(heading);
  if (!header || lines.pop() !== retiredAdvice || !tokens.safeParse(header[2]).success) return;
  const total = Number(header[1]);
  const summary = header[2];
  if (lines.at(-1)?.startsWith("  ...")) {
    const hidden = total - (lines.length - 1);
    if (hidden <= 0 || lines.pop() !== `  ... and ${hidden} more retired blocks not shown`) return;
  } else if (lines.length !== total) return;
  // Both lists use the same limit. A clipped list reveals that limit.
  if (!lines.length || (total > lines.length && blocks.rows.length > lines.length)) return;
  if (blocks.total > blocks.rows.length && lines.length !== Math.min(total, blocks.rows.length)) return;
  let previous = 0;
  let min = 0;
  let max = 0;
  for (const line of lines) {
    const row = retiredRow.exec(line);
    if (!row || !row[4].trim() || !Number.isSafeInteger(Number(row[3])) || !tokens.safeParse(row[2]).success) return;
    const id = "b" + row[1];
    if (known.has(id) || Number(row[1]) <= previous) return;
    previous = Number(row[1]);
    known.set(id, Number(row[3]));
    const [low, high] = tokenBounds(row[2]);
    min += low;
    max += high;
  }
  const [low, high] = tokenBounds(summary);
  if (min > high || (lines.length === total && max < low)) return;
  return { total, summary };
}

const forkSkipped = /^FORK ADOPTION SKIPPED — this session forked from [\w.:/@+-]+ with ([1-9]\d{0,8}) parent block\(s\) \(~(?:0|[1-9]\d{0,12})K tokens\) NOT inherited because forkAdoption is disabled; the parent's already-folded history replays raw and will re-fold from scratch\. Set "forkAdoption": true \(or BILI_FORK_ADOPTION=1\) and restart bili — the recorded lineage link lets the startup sweep inherit those blocks\.$/;
const keepalive = /^CACHE KEEPALIVE: armed tier=(?:interval:([1-9]\d{0,15})ms|(?:1h|5m)(?:\(assumed\))?|5m\(no-breakpoints\)) cadence=((?:0|[1-9]\d{0,12})(?:min|s)) · pings=(0|[1-9]\d{0,15})(?: · last-hit (0|[1-9]\d{0,15})m ago)?$/;

function parseKeepalive(section: string): OverviewNotice["keepalive"] {
  const match = keepalive.exec(section);
  if (!match) return;
  const [, interval, cadence, pings, lastHit] = match;
  if (lastHit && pings === "0") return;
  if (interval) {
    const ms = Number(interval);
    if (!Number.isSafeInteger(ms) || cadence !== (ms >= 60000 ? `${Math.round(ms / 60000)}min` : `${Math.round(ms / 1000)}s`)) return;
  } else if (cadence.endsWith("s")) {
    if (parseInt(cadence, 10) > 60) return;
  } else {
    const minutes = parseInt(cadence, 10);
    if (!minutes || minutes > (section.includes("tier=5m") ? 5 : 60)) return;
  }
  return { pings: Number(pings), ...(lastHit && { lastHitMinutes: Number(lastHit) }) };
}

const noRanges = "Compressible ranges: none offered right now — context growth has not reached the compression-nudge threshold, so nothing is worth folding yet. Continue the task; the live table appears once growth arms the nudge.";
const rangeRow = /^  (m\d{5,7}–m\d{5,7})  ([1-9]\d{0,15}) msgs  (\S+) \[([^\]]+)\](?: · ([1-9]\d{0,15}) user msg(s?))?(  ⚠️ NOT recommended unless you are certain\.)?$/;
const breakdownRow = /^tool (100|[1-9]?\d)% \| text (100|[1-9]?\d)%$/;
const protectedRow = /^PROTECTED: ((?:[\w.:-]+(?:, [\w.:-]+)*)?) — not compressible$/;
const mixedRow = /^(\S+) compressible \| (\S+) protected: ((?:[\w.:-]+(?:, [\w.:-]+)*)?)$/;

function parseRanges(section: string): OverviewNotice["ranges"] {
  if (section === noRanges) return { total: 0, rows: [] };
  const [heading, ...lines] = section.split("\n");
  const header = /^Compressible ranges \(([1-9]\d{0,15}), oldest first\):$/.exec(heading);
  if (!header || Number(header[1]) !== lines.length) return;
  const rows: NonNullable<OverviewNotice["ranges"]>["rows"] = [];
  for (const line of lines) {
    const entry = rangeRow.exec(line);
    if (!entry) return;
    const [, range, size, tokens, detail, users, plural, caution] = entry;
    const count = Number(size);
    // The kernel counts by position. Only the displayed endpoints are sorted,
    // so their numeric distance places no upper bound on the message count.
    const endpoints = refPair.exec(range);
    if (!endpoints || Number(endpoints[1]) > Number(endpoints[2])) return;
    if ((endpoints[1] === endpoints[2]) !== (count === 1)) return;
    if (users && (Number(users) > count || plural !== (users === "1" ? "" : "s"))) return;
    const row = { range, count, tokens, ...(users && { users: Number(users) }), ...(caution && { dangerous: true as const }) };
    const ordinary = breakdownRow.exec(detail);
    if (ordinary) {
      rows.push({ ...row, toolPercent: Number(ordinary[1]), textPercent: Number(ordinary[2]) });
      continue;
    }
    const mixed = mixedRow.exec(detail);
    const names = mixed?.[3] ?? protectedRow.exec(detail)?.[1];
    if (names === undefined) return;
    const tools = names ? names.split(", ") : [];
    if (tools.length > count - Number(!!mixed) || new Set(tools).size !== tools.length) return;
    rows.push({ ...row, protectedTokens: mixed?.[2] ?? tokens, ...(mixed && { compressibleTokens: mixed[1] }) });
  }
  return { total: rows.length, rows };
}

const tip = 'Tip: call again with scope:"uncompressed" for the compressible-ranges listing (view:"messages" drills into individual refs)';
const billing = /^BILLED INPUT \((upstream usage|overflow arm \(bounded\))\): ([1-9]\d{0,15}) tok(?:, measured ([1-9]\d{0,15})m ago)?(?: · est-view total ([1-9]\d{0,15}) tok · ratio (\d{1,16}\.\d×))?$/;
const estimateLowSuffix = "\nNOTE: the token figures in the report above are local estimates and run well below what upstream actually bills (tokenizer-dependent; CJK-heavy content is the usual cause). Judge context pressure from BILLED INPUT; use the breakdown only to locate what to compress.";
const analysisHeading = "CONTEXT ANALYSIS (this process's lifetime):";
const init = /^init: (?:[01]\d|2[0-3]):[0-5]\d — \d+ msgs \/ \d+\.\d[KM]iB inbound ≈ \d+K? tok(?: · largest: [\w-]+\/[\w-]+(?: [\w.-]+)? ≈\d+K? tok)?$/;
const injects = /^injects: (\d{1,16}) in (\d+m|\d+(?:\.\d)?h)(?: · idle gates: mass \d+× \/ growth \d+× \/ cadence \d+× \/ other \d+×)?$/;
const harvest = /^harvest: \d+\/\d+ nudges ≥50% of offered \(range \d+%–\d+%\)(?:, \d+ under-harvested)?$/;
const compression = /^compression: ([1-9]\d{0,15}) commit\(s\), ~(\d+K?) tok total$/;
const startedHeavy = /^verdict: session started heavy: the first observed request already carried ~([\dK]+) tok \(([1-9]\d{0,15}) msgs, (\S+)\) — the context floor was high before any compression ran$/;
const climbing = /^verdict: usage climbing: new content ≈(\S+) tok\/h outpaces T1 compression ≈(\S+) tok\/h — the band drifts up until a distillation reset lands$/;
const falling = /^verdict: usage falling: T1 compression ≈(\S+) tok\/h exceeds new content ≈(\S+) tok\/h$/;
const plateau = /^verdict: usage plateau: inflow ≈(\S+) tok\/h balances T1 drain ≈(\S+) tok\/h — the band is pinned where they meet, not stuck$/;
const underHarvest = /^verdict: ([1-9]\d{0,2})\/([1-9]\d{0,2}) recent nudges under-harvested \(worst ([1-9]?\d)% at (\d\d:\d\d)\) — the model folded less than the offered pending; nudges are advisory, the kernel never forces a range$/;
const distillReady = /^verdict: T2 distillation is mass-ready \(summary pool (\S+) tok ≥ (\S+)\) — a block-merge reset can fire and drop the band sharply$/;
const distillWaiting = /^verdict: T2 distillation not ready: summary pool (\S+) tok < (\S+) threshold — it refills slowly \(each T1 fold contributes only its ~1-3K summary\)$/;

function parseAnalysis(section: string): OverviewNotice["analysis"] {
  const lines = section.split("\n");
  if (lines.shift() !== analysisHeading) return;
  if (init.test(lines[0])) lines.shift();
  const activity = injects.exec(lines.shift() ?? "");
  if (!activity) return;
  if (harvest.test(lines[0])) lines.shift();
  const commits = compression.exec(lines[0]);
  if (commits) lines.shift();
  const analysis: NonNullable<OverviewNotice["analysis"]> = {
    injects: Number(activity[1]), duration: activity[2],
    ...(commits && { commits: Number(commits[1]), tokens: commits[2] }),
  };

  // buildVerdict emits at most one line per group, always in this order.
  const heavy = startedHeavy.exec(lines[0]);
  if (heavy) {
    analysis.startedHeavy = { tokens: heavy[1], messages: Number(heavy[2]), size: heavy[3] };
    lines.shift();
  }
  const up = climbing.exec(lines[0]);
  const down = falling.exec(lines[0]);
  const flat = plateau.exec(lines[0]);
  if (up) analysis.usage = { trend: "climbing", inflow: up[1], drain: up[2] };
  if (down) analysis.usage = { trend: "falling", inflow: down[2], drain: down[1] };
  if (flat) analysis.usage = { trend: "plateau", inflow: flat[1], drain: flat[2] };
  if (analysis.usage) lines.shift();
  const under = underHarvest.exec(lines[0]);
  if (under) {
    analysis.underHarvest = { under: Number(under[1]), total: Number(under[2]), worstPercent: Number(under[3]), at: under[4] };
    lines.shift();
  }
  const ready = distillReady.exec(lines[0]);
  const pool = ready ?? distillWaiting.exec(lines[0]);
  if (pool) {
    analysis.distillation = { ready: !!ready, pool: pool[1], threshold: pool[2] };
    lines.shift();
  }
  if (lines.length) return;
  return analysis;
}

// decideNudge subtracts two metered values. Only the growth delta is
// signed. Both its absorbed debt and the ratio-derived floor can be fractional.
const growthGate = new RegExp(
  String.raw`^growth (-?${decimal})(?: \+ absorbed (${decimal}) (?:held \(single abort, #5293\)|across (${integer}) aborts))? < floor (${decimal})$`,
);
const idleGrowth = new RegExp(String.raw`^max compressible \d+, growth -?${decimal}$`);
const idleHints = /^(?:, ready: (T[123] \d+(?: blocks \(count\))?(?:, T[123] \d+(?: blocks \(count\))?){0,2}))?(?:, blocked: (T[123] \(cadence\)(?:, T[123] \(cadence\)){0,2}))?$/;
const idleEscalation = /^in escalation band \(usage >= \d+%\) but T2 \d+ \/ T3 \d+ pending < half of T1 threshold \d+ — no distill target to name$/;
const active = new RegExp(
  String.raw`^(?:T1 effective \d+ >= \d+, growth -?${decimal}`
  + String.raw`|T2 distill ready: \d+ tier-1 blocks (?:>= tier2Trigger \d+ \(\d+ tokens\)|\(\d+ tokens\) >= \d+(?: \(1\.5x\))?(?: and > T1 effective \d+)?)`
  + String.raw`|T3 condense ready: \d+ tier-2 blocks (?:>= tier3Trigger \d+ \(\d+ tokens\)|\(\d+ tokens\) >= \d+(?: \(1\.5x\))? and > T2 \d+(?: and > T1 effective \d+)?))`
  + String.raw`, usage \d+%(?: \[first-sight mass\])?(?: \[T1 harvest stall\])?$`,
);
const activePressure = /^(EMERGENCY|OVER-LIMIT) (?:T1: max effective pending \d+|T[23] distill: max pending \d+ \(T1 effective \d+, T2 \d+, T3 \d+\)), usage \d+%(?: \[first-sight mass\])?(?: \[T1 harvest stall\])?$/;
const activeEscalation = /^ESCALATION (T2 distill|T3 condense): usage \d+% in the escalation band \(>= \d+%\), \d+ tier-([12]) blocks \(\d+ tokens\) >= half of T1 threshold \d+ \(T1 effective \d+, T([23]) \d+\)(?: \[first-sight mass\])? \[escalation band\]$/;
const idlePressure = /^(EMERGENCY|OVER-LIMIT): usage \d+% but (?:no tier has effective compressible content \(T1 effective 0, T2 \d+, T3 \d+\) — nudge suppressed to avoid offering ranges below minCompressRange|max pending \d+ < min benefit \d+ tokens \(T1 effective \d+, T2 \d+, T3 \d+\) — suppressed: rewriting below the benefit floor reclaims almost nothing while usage stays high; truncate\.threshold remains the safety valve|the meter reading is estimate-grade \(no billing sample landed this cycle, max pending \d+\) — pressure injection held \(estimate round [1-9]\d* of [1-9]\d*\) until a usage-grade reading decides or the estimate-hold backstop elapses; hard-overflow backstop unaffected)$/;
const pressureNote = /^PRESSURE NOTE: billed input sits at (\d+)% of the [1-9]\d*-token window while max compressible mass is only ~\d+ tokens — little left to fold\. Repeated small folds rewrite the prefix \(forfeiting cache hits\) while reclaiming almost nothing; continue the task instead of folding again unless pressure climbs further\.$/;

function parseIdle(reason: string): "idle" | "escalation" | undefined {
  const hintsStart = reason.search(/, (?:ready|blocked): |$/);
  const hints = idleHints.exec(reason.slice(hintsStart));
  if (!hints) return;
  const ready = hints[1]?.split(", ") ?? [];
  const tiers = new Set(ready.map((part) => part.slice(0, 2)));
  if (tiers.size !== ready.length || ready.some((part) => part.startsWith("T1 ") && part.endsWith("(count)"))) return;
  let previous = "";
  for (const entry of hints[2]?.split(", ") ?? []) {
    const tier = entry.slice(0, 2);
    if (tier <= previous || !tiers.has(tier)) return;
    previous = tier;
  }
  const conditions = reason.slice(0, hintsStart).split("; ");
  if (conditions.length === 1 && idleGrowth.test(conditions[0])) return "idle";
  const mass = /^max compressible (\d+) < threshold (\d+)$/.exec(conditions[0]);
  if (mass && Number(mass[1]) < Number(mass[2])) conditions.shift();
  const growth = growthGate.exec(conditions[0]);
  if (growth) {
    const [, delta, absorbed, aborts, floor] = growth;
    if (Number(delta) >= Number(floor) || (absorbed && !Number(absorbed)) || (aborts && Number(aborts) < 2)) return;
    conditions.shift();
  }
  if (!conditions.length) return "idle";
  if (conditions.length === 1 && idleEscalation.test(conditions[0])) return "escalation";
}

function parseNudge(section: string): Pick<OverviewNotice, "nudge" | "pressure"> | undefined {
  const [line, note, ...extra] = section.split("\n");
  const match = /^Nudge: (idle|ACTIVE) — (.+)$/.exec(line);
  if (!match || extra.length) return;
  const [, state, reason] = match;
  for (const [value] of section.matchAll(/-?\d+(?:\.\d+)?/g)) {
    if (!canonicalNumber(value)) return;
  }
  const nudge = state === "idle" ? "idle" : "active";
  const pressure = (nudge === "idle" ? idlePressure : activePressure).exec(reason);
  if (note !== undefined) {
    const usage = pressureNote.exec(note);
    if (!usage || nudge !== "idle" || Number(usage[1]) < 60) return;
  }
  if (pressure) return { nudge, pressure: pressure[1] === "EMERGENCY" ? "emergency" : "overLimit" };
  if (nudge === "idle") {
    const parsed = parseIdle(reason);
    if (!parsed) return;
    if (parsed === "escalation") return { nudge, pressure: parsed };
    return note ? { nudge, pressure: "lowMass" } : { nudge };
  }
  if (active.test(reason)) return { nudge };
  const escalation = activeEscalation.exec(reason);
  if (escalation && escalation[2] + escalation[3] === (escalation[1] === "T2 distill" ? "13" : "22")) {
    return { nudge, pressure: "escalation" };
  }
}

const historyHeader = /^UNCOVERED HISTORY — ([1-9]\d{0,15}) msg\(s\) across ([1-9]\d{0,15}) run\(s\), (\S{1,14}) tok, sit outside every active block and are absent from the Compressible-ranges list above \(older than the protected recent window\): /;
const historyFooter = '. They keep going upstream raw (runs may sit below the fold-size gate — named for visibility, not as fold suggestions); inspect their rows with scope:"uncompressed".';
const historyRow = /^(m\d{5,7}–m\d{5,7}) \(([1-9]\d{0,15}) msgs, (\S{1,14}) tok\)/;

function parseUncoveredHistory(section: string): OverviewNotice["uncoveredHistory"] {
  const header = historyHeader.exec(section);
  if (!header || !section.endsWith(historyFooter)) return;
  const messages = Number(header[1]);
  const runs = Number(header[2]);
  const rows: NonNullable<OverviewNotice["uncoveredHistory"]>["rows"] = [];
  let rest = section.slice(header[0].length, -historyFooter.length);
  let remaining = messages;
  // Runs follow message order. Their endpoints can go backwards and are
  // strictly informational, never candidates for the compressible list.
  for (let index = 0; index < Math.min(runs, 5); index++) {
    if (index && !rest.startsWith(", ")) return;
    if (index) rest = rest.slice(2);
    const row = historyRow.exec(rest);
    if (!row) return;
    const [, refs, size, tokens] = row;
    const count = Number(size);
    const endpoints = refPair.exec(refs);
    if (!endpoints || (endpoints[1] === endpoints[2]) !== (count === 1)) return;
    if (rows.some(entry => entry.refs === refs)) return;
    rows.push({ refs, count, tokens });
    remaining -= count;
    rest = rest.slice(row[0].length);
  }
  const hidden = runs - rows.length;
  if (rest !== (hidden ? `, +${hidden} more run(s)` : "")) return;
  if (hidden ? remaining < hidden : remaining !== 0) return;
  return { messages, runs, tokens: header[3], rows };
}

const deadHeader = /^DEAD REFS — ([1-9]\d{0,6}) ref\(s\) no longer back any visible or folded message \(the client history no longer carries them — host-native compaction or a bulk rewrite\)\. Ranges citing them can NEVER compress; target only the live refs listed above: /;

function parseDeadRefs(section: string, ranges: OverviewNotice["ranges"]): OverviewNotice["deadRefs"] {
  const header = deadHeader.exec(section);
  if (!header) return;
  const total = Number(header[1]);
  const list = section.slice(header[0].length);
  const footer = / \(\+([1-9]\d{0,6}) more\)$/.exec(list);
  const more = footer ? Number(footer[1]) : 0;
  const spans = list.slice(0, footer?.index).split(", ", 9);
  if (spans.length > 8 || (more && spans.length !== 8)) return;
  // Interior message IDs cannot be inferred from positional ranges.
  const liveEndpoints = ranges?.rows.flatMap(({ range }) => range.split("–").map(ref => Number(ref.slice(1))));
  let remaining = total;
  let previous = -1;
  for (const span of spans) {
    const match = deadSpan.exec(span);
    if (!match) return;
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    // Adjacent refs are always coalesced. The footer counts hidden spans, not refs.
    if (start <= previous + 1 || (match[2] && end <= start)) return;
    if (liveEndpoints?.some(id => id >= start && id <= end)) return;
    remaining -= end - start + 1;
    previous = end;
  }
  if (more ? remaining < more || previous + more + remaining > 9_999_999 : remaining !== 0) return;
  return { total, spans, more };
}

const nativeHeader = /^HOST-NATIVE COMPACTION — the client \(([^()\r\n]{1,64})\) compacted this conversation natively at (\S{24})/;
const pendingRebase = "; bili has NOT yet rebased onto the compacted view (the rebase lands on the next turn). Refs minted before this boundary stop resolving once it completes — compress only live refs.";
const completedRebase = /^ and bili rebased onto it at (\S{24}|\?)\. Refs minted before that boundary no longer resolve — compress only the live refs listed above \(DEAD REFS names which ones died\)\.$/;

function parseNativeCompaction(section: string): OverviewNotice["nativeCompaction"] {
  const header = nativeHeader.exec(section);
  if (!header) return;
  const [, lane, at] = header;
  const rest = section.slice(header[0].length);
  if (rest === pendingRebase) return { lane, at, pendingRebase: true };
  const completed = completedRebase.exec(rest);
  if (!completed) return;
  return { lane, at, pendingRebase: false, ...(completed[1] !== "?" && { rebasedAt: completed[1] }) };
}

const unknownRefsNotice = `FOLD BASE GENERATION MISMATCH — last compress failure: ${staleRefCause}. The refs that failed do not exist in this session's current ref space; the Compressible-ranges list above was re-derived from the current view — compress only ranges it lists. If refs keep failing, start a fresh conversation.`;

const storeLine = /^STORE \(CCR\) — (0|[1-9]\d{0,15}) item\(s\) · (\S+) stored · (\S+) saved on wire · retrieved (0|[1-9]\d{0,15})\/(0|[1-9]\d{0,15})(?: \((100|[1-9]?\d)%\))?(?: · delivered ([1-9]\d{0,15}))?(?: · dropped ([1-9]\d{0,15}))?(?: · range-restored ([1-9]\d{0,15}))?$/;

function validBytes(label: string): boolean {
  if (/^(?:0|[1-9]\d{0,3})B$/.test(label)) return parseInt(label, 10) < 1024;
  if (/^[1-9]\d{0,3}\.\dKiB$/.test(label)) return parseFloat(label) <= 1024;
  return /^[1-9]\d{0,9}\.\dMiB$/.test(label) && parseFloat(label) * 1024 ** 2 <= Number.MAX_SAFE_INTEGER;
}

function parseStore(section: string): OverviewNotice["store"] {
  const match = storeLine.exec(section);
  if (!match) return;
  const [, items, stored, saved, hits, calls, rate, delivered, dropped, restored] = match;
  if (!validBytes(stored) || !validBytes(saved)) return;
  const expected = Number(calls) ? String(Math.round((Number(hits) / Number(calls)) * 100)) : undefined;
  if (rate !== expected) return;
  return {
    items: Number(items), hits: Number(hits), calls: Number(calls),
    ...(delivered && { delivered: Number(delivered) }), ...(dropped && { dropped: Number(dropped) }),
    ...(restored && { rangeRestores: Number(restored) }),
  };
}

// coveredRefSpan shows up to five runs per block; its ellipsis counts
// omitted messages. The outer ellipsis counts blocks beyond the first 12.
function parseBlockSpans(section: string, known: Map<string, number>, active: number): number | undefined {
  const tail = / \(\+([1-9]\d{0,8}) more\)$/.exec(section);
  const rows = section.slice("BLOCK SPANS — ".length, tail?.index).split(" · ", 13);
  const total = rows.length + Number(tail?.[1] ?? 0);
  if (rows.length !== Math.min(12, total) || total > active) return;
  const seen = new Set<string>();
  let unlisted = active - known.size;
  for (const row of rows) {
    const match = /^(b[1-9]\d{0,8})=([m\d–, ]+?)(?: …\+([1-9]\d{0,6}) more)?(?: ⚡ext)?$/.exec(row);
    if (!match || seen.has(match[1])) return;
    const [, id, refs, omitted] = match;
    seen.add(id);
    if (!known.has(id) && --unlisted < 0) return;
    const runs = refs.split(", ", 6);
    if (runs.length > 5 || (omitted && runs.length !== 5)) return;
    let previous = -1;
    let size = Number(omitted ?? 0);
    for (const run of runs) {
      const span = deadSpan.exec(run);
      if (!span) return;
      const start = Number(span[1]);
      const end = Number(span[2] ?? span[1]);
      if (start <= previous + 1 || (span[2] && end <= start)) return;
      size += end - start + 1;
      previous = end;
    }
    if (size > (known.get(id) ?? 9_999_999) || (omitted && previous + 1 + Number(omitted) > 9_999_999)) return;
    // A span can identify an active block omitted by the shorter display
    // limit. The archive and orphan-reap ledger must also exclude that ID.
    if (!known.has(id)) known.set(id, size);
  }
  return total;
}

const retrievalQualityLine = /^RETRIEVAL QUALITY — whole-block restores: ([1-9]\d{0,15}) total(?:, ([1-9]\d{0,15}) had a cheaper precise path available \((100|[1-9]?\d)%\))?$/;

const storageModes = new Map([
  ["STORAGE — storage: sqlite (unified-only, json envelope off)", "sqlite"],
  ["STORAGE — storage: full (unified-first reads, dual-write)", "full"],
  ["STORAGE — storage: legacy (json only)", "legacy"],
  ["STORAGE — storage: shadow (dual-write dry-run → index.db)", "shadow"],
]);

const archiveHeader = /^PRE-COMPACTION ARCHIVE — ([1-9]\d{0,8}) block\(s\): content left the session history \(client native compaction or an unannounced history rewrite\) and decompress is unavailable\.$/;
const archiveReasons = new Set([
  "covered substrate destroyed by unannounced client history rewrite (#2695)",
  "content replaced by client native compaction summary",
]);

function parseArchive(section: string, known: Map<string, number>): OverviewNotice["archive"] {
  const [heading, ...lines] = section.split("\n", 53);
  const header = archiveHeader.exec(heading);
  if (!header) return;
  const total = Number(header[1]);
  const seen = new Set<string>();
  if (lines.at(-1) === "  per-block ids + reasons: acp_status({ archiveDetail: true })") {
    lines.pop();
    let previous = total;
    let remaining = total;
    for (const line of lines) {
      const row = /^  ([1-9]\d{0,8}): (.+)$/.exec(line);
      if (!row || !archiveReasons.has(row[2]) || seen.has(row[2]) || Number(row[1]) > previous) return;
      seen.add(row[2]);
      previous = Number(row[1]);
      remaining -= previous;
    }
    if (remaining !== 0) return;
  } else {
    if (total > 50 && lines.pop() !== `  (+${total - 50} more; showing first 50 of ${total})`) return;
    if (lines.length !== Math.min(total, 50)) return;
    for (const line of lines) {
      const row = /^  (b[1-9]\d{0,8}) — (.+)$/.exec(line);
      if (!row || !archiveReasons.has(row[2]) || seen.has(row[1]) || known.has(row[1])) return;
      seen.add(row[1]);
    }
  }
  return { total };
}

const conflictHeader = /^COMPRESSION CONFLICTS — ([1-9]\d?) event\(s\) in this session \((0|[1-9]\d?) active · (0|[1-9]\d?) historical; active = within 7 days\)\. Diagnostic evidence that something outside bili touched this conversation — how strong that evidence is is tiered below:$/;
const orphanReap = /^  \[(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\dZ)\] orphan-reap — reaped ([1-9]\d{0,8}) zombie fold block\(s\) \[([b\d, ]+)\]: covered substrate majority-absent for 3 consecutive passes \(#2695\)$/;
const conflictTime = z.iso.datetime({ precision: 0 });
const activeAdvice = "Every event above is an UNCONFIRMED signal: history changes were observed (rewrites without a recognized compaction marker, summarized blocks leaving the client history) and/or name-only [suspected] plugin matches, but nothing here identifies WHO rewrote the conversation — the cause is not confirmed. Do not drop a read-only tool or viewer on the strength of these records; verify the named plugins and the client's auto-compaction settings before acting.";
const historicalAdvice = "All events above are UNCONFIRMED signals older than 7 days (historical stock): history changes were observed but their cause was never identified, and no second compressor is confirmed. If the affected sessions are gone, clear this ledger — Web UI conflict banner / session page, or POST /__bili/conflicts/clear?session=<id>.";
const conflictFix = `Fix (codex): BILI_CODEX_COMPACT=intercept by default: bili intercepts codex compaction in every form — explicit (/compact, /responses/compact, compaction_trigger) and the inline auto-compact that transits as an ordinary turn detected by its SUMMARIZATION_PROMPT template (#3008) — if you set pass, remove the override; a compaction bili merely observed (pass/gate) is rebased post-hoc (#2372)
docs/configuration.md → "Detecting other compression plugins (#1206)"`;

function parseConflicts(section: string, known: Map<string, number>): OverviewNotice["conflicts"] {
  // Header, events, advice and one extra line to detect overflow.
  const [heading, ...lines] = section.split("\n", maxConflictEvents + 3);
  const header = conflictHeader.exec(heading);
  if (!header) return;
  const total = Number(header[1]);
  const active = Number(header[2]);
  const historical = Number(header[3]);
  if (total > maxConflictEvents || lines.length !== total + 1 || lines.pop() !== (active ? activeAdvice : historicalAdvice)) return;

  const seen = new Set(known.keys());
  let reaped = 0;
  let previous = -Infinity;
  let firstActive = Infinity;
  for (const [index, line] of lines.entries()) {
    const event = orphanReap.exec(line);
    if (!event) return;
    const at = conflictTime.safeParse(`${event[1]}T${event[2]}`).data;
    if (!at) return;
    const time = Date.parse(at);
    if (time < previous) return;
    previous = time;
    // A saved overview has no report timestamp. Only the span of the active
    // suffix can be checked against the window, independent of today's date.
    if (index === historical) firstActive = time;
    if (time - firstActive > 7 * 86_400_000) return;

    const size = Number(event[3]);
    const ids = event[4].split(", ", size + 1);
    if (ids.length !== size) return;
    for (const id of ids) {
      if (!/^b[1-9]\d{0,8}$/.test(id) || seen.has(id)) return;
      seen.add(id);
    }
    reaped += size;
  }
  return { total, active, historical, reaped };
}

// pck-probe.ts tracks up to 64 distinct origin/model pairs, sends the
// latest five, and lists at most eight unique sessions per pair. Keep all
// identifiers inside the original notice, including on the accessibility path.
const blockedRoute = /^CACHE ROUTING KEY BLOCKED \(instance-level\): upstream (\S+)(?: \(model ([\w./:@+~-]+)\))? rejects OpenAI's prompt_cache_key body field — confirmed ([1-9]\d{0,15})× by A\/B retry since process start \(request with the key → 400, identical request without it → accepted\); bili withholds the key there until restart\.(?: Affected session\(s\): ([\w.:/@+~-]+(?:, [\w.:/@+~-]+){0,7})\.)?$/;
const moreRoutes = /^…([1-9]\d?) more destination\(s\): GET \/__bili\/status field pckSuppressions\.$/;
const routingAdvice = "If this destination is your relay/account pool, its prefix-cache affinity for the listed sessions may degrade until restart.";

function validOrigin(origin: string): boolean {
  // normalizeUpstreamOrigin also preserves a bare relay hostname.
  if (!/^(?:https?:\/\/)?(?:[a-z\d_][a-z\d_.-]*|\[[a-f\d:.]+\])(?::\d{1,5})?$/.test(origin)) return false;
  try {
    const url = origin.includes("://") ? origin : "https://" + origin;
    return new URL(url).origin === url;
  } catch {
    return false;
  }
}

function parseBlockedRoutes(section: string): OverviewNotice["cacheRoutingBlocked"] {
  const lines = section.split("\n", 8);
  if (lines.pop() !== routingAdvice) return;
  const overflow = moreRoutes.exec(lines.at(-1) ?? "");
  if (overflow) lines.pop();
  if (!lines.length || lines.length > 5 || (overflow && lines.length !== 5)) return;
  const seen = new Set<string>();
  for (const line of lines) {
    const match = blockedRoute.exec(line);
    if (!match) return;
    const [, origin, model, confirmations, affected] = match;
    const pair = origin + " " + (model ?? "");
    if (!validOrigin(origin) || seen.has(pair) || !Number.isSafeInteger(Number(confirmations))) return;
    seen.add(pair);
    const sessions = affected?.split(", ") ?? [];
    if (sessions.length > Number(confirmations) || new Set(sessions).size !== sessions.length) return;
    if (sessions.some(session => session.endsWith("."))) return;
  }
  return { destinations: lines.length + Number(overflow?.[1] ?? 0) };
}

const pckNotice = `PCK SELF-STAMPING OFF BY DEFAULT (instance-level, #5079): bili no longer adds OpenAI's prompt_cache_key to requests on its own. If your upstream routes prefix cache by this key (relays such as workbuddy panel/hub, account pools), turn it back on: set "promptCache": {"routing": "auto"} in billion-context.json or use the web UI switch (or ACP_PROMPT_CACHE_ROUTING=auto) — otherwise traffic may route randomly and miss the prefix cache. Direct official-API users can ignore this.`;

const trafficHeader = /^UNDECRYPTED TRAFFIC \(instance-level\): ([1-9]\d{0,15}) CONNECT tunnel\(s\) to host\(s\) outside the MITM whitelist were blind-relayed since instance start — that traffic was never decrypted, so it never entered any session and CANNOT be compressed \(/;
const trafficFooter = '). To compress such a client: add its model domain to "mitm".domains in billion-context.json, restart bili, and make the client trust bili\'s root CA. Exact per-host counts: the blindTunnels field of GET /__bili/stats.';

function parseUndecryptedTraffic(section: string): number | undefined {
  const match = trafficHeader.exec(section);
  if (!match || !section.endsWith(trafficFooter)) return;
  const total = Number(match[1]);
  const seen = new Set<string>();
  let previous = total;
  let remaining = total;
  for (const entry of section.slice(match[0].length, -trafficFooter.length).split(", ")) {
    const hit = /^([\w.-]+|\[[a-f\d:.]+\])×([1-9]\d{0,15})$/.exec(entry);
    if (!hit || seen.has(hit[1]) || Number(hit[2]) > previous || !validOrigin(hit[1])) return;
    seen.add(hit[1]);
    previous = Number(hit[2]);
    remaining -= previous;
  }
  if (!remaining) return total;
}

const pathsHeader = /^UNRECOGNIZED PATHS \(instance-level\): ([1-9]\d{0,15}) request\(s\) to ([1-9]\d{0,15}) path\(s\) matched no known protocol \(\/chat\/completions, \/llm_raw_chat, \/v1\/messages, \/responses, …\) since instance start — they were relayed byte-for-byte and CANNOT be compressed \(/;
const pathsFooter = "). If you expected compression here, that endpoint's path is not in bili's protocol table. Exact per-path counts: the unrecognizedPaths field of GET /__bili/stats.";
// Bili strips queries and may mask a host embedded in the proxy path.
const pathEntry = /^(\/(?:[A-Za-z0-9._~!$&'()*+;=:@/-]|%[\da-fA-F]{2}|<(?:private-)?host>)*)×([1-9]\d{0,15})$/;

function parseUnrecognizedPaths(section: string): OverviewNotice["unrecognizedPaths"] {
  const header = pathsHeader.exec(section);
  if (!header || !section.endsWith(pathsFooter)) return;
  const requests = Number(header[1]);
  const paths = Number(header[2]);
  const entries = section.slice(header[0].length, -pathsFooter.length).split(", ", 11);
  if (entries.length !== Math.min(paths, 10)) return;

  const seen = new Set<string>();
  let remaining = requests;
  let previous = requests;
  for (const entry of entries) {
    const match = pathEntry.exec(entry);
    if (!match || seen.has(match[1])) return;
    seen.add(match[1]);
    const hits = Number(match[2]);
    if (hits > previous) return;
    previous = hits;
    remaining -= hits;
  }
  // Only the ten busiest paths are printed. Each hidden path has at least
  // one request and at most as many as the last visible path.
  const hidden = paths - entries.length;
  if (remaining < hidden || remaining > hidden * previous) return;
  return { requests, paths };
}

export function parseOverviewNotice(text: string): OverviewNotice | undefined {
  if (!text.includes("[acp-status]") || !text.includes("CONTEXT BREAKDOWN")) return;
  const body = text.replaceAll("\r\n", "\n").trimEnd();
  const opening = prefix.exec(body);
  if (!opening || !body.endsWith(suffix) || /[\r\u2028\u2029]/.test(body)) return;

  // Consume whole sections in wire order. Never skip unrecognized lines.
  const parts = body.slice(opening[0].length, -suffix.length).split(/\n[ \t]*\n/);
  const surface = surfaceLine.exec(parts[0])?.[1];
  if (surface) parts.shift();
  const usage = breakdown.exec(parts.shift() ?? "");
  if (!usage) return;
  const top: OverviewNotice["top"] = [];
  for (const item of usage[7]?.split(", ", 4) ?? []) {
    const entry = /^([\w.-]+) \((100|[1-9]?\d)%\)$/.exec(item);
    if (!entry) return;
    top.push({ name: entry[1], percent: Number(entry[2]) });
  }

  const blocks = parseBlocks(parts);
  if (!blocks) return;
  const notice: OverviewNotice = {
    raw: text, ...(surface && { surface }),
    tool: { tokens: usage[1], percent: Number(usage[2]) },
    text: { tokens: usage[3], percent: Number(usage[4]) },
    summaries: { tokens: usage[5], percent: Number(usage[6]) },
    top, blocks, pckOff: false,
  };
  const knownBlocks = new Map(blocks.rows.map(row => [row.id, row.count]));
  if (parts[0]?.startsWith("RETIRED BLOCKS")) {
    notice.retired = parseRetired(parts.shift()!, blocks, knownBlocks);
    if (!notice.retired) return;
  }
  const activeBlocks = blocks.total + (notice.retired?.total ?? 0);
  if (parts[0] === tip) parts.shift();
  if (parts[0]?.startsWith("PROTECTED MASS")) {
    notice.protectedMass = parseProtectedMass(parts.shift()!);
    if (!notice.protectedMass) return;
  }
  const fork = forkSkipped.exec(parts[0]);
  if (fork && !activeBlocks) {
    notice.forkSkipped = Number(fork[1]);
    parts.shift();
  }
  const estimateLow = parts[0]?.endsWith(estimateLowSuffix);
  const billed = billing.exec(estimateLow ? parts[0].slice(0, -estimateLowSuffix.length) : parts[0]);
  if (billed) {
    parts.shift();
    const [, source, input, age, estimated, ratio] = billed;
    notice.billed = {
      input: Number(input), bounded: source === "overflow arm (bounded)",
      ...(age && { ageMinutes: Number(age) }), ...(estimated && { estimated: Number(estimated), ratio }),
      ...(estimateLow && { estimateLow: true }),
    };
  }
  if (parts[0]?.startsWith("CACHE KEEPALIVE")) {
    notice.keepalive = parseKeepalive(parts.shift()!);
    if (!notice.keepalive) return;
  }
  if (parts[0]?.startsWith(analysisHeading)) {
    notice.analysis = parseAnalysis(parts.shift()!);
    if (!notice.analysis) return;
  }
  if (parts[0]?.startsWith("Nudge:")) {
    const nudge = parseNudge(parts.shift()!);
    if (!nudge) return;
    Object.assign(notice, nudge);
  }
  if (parts[0]?.startsWith("Compressible ranges")) {
    notice.ranges = parseRanges(parts.shift()!);
    if (!notice.ranges) return;
  }
  if (parts[0]?.startsWith("UNCOVERED HISTORY")) {
    notice.uncoveredHistory = parseUncoveredHistory(parts.shift()!);
    if (!notice.uncoveredHistory) return;
  }
  if (parts[0]?.startsWith("DEAD REFS")) {
    notice.deadRefs = parseDeadRefs(parts.shift()!, notice.ranges);
    if (!notice.deadRefs) return;
  }
  if (parts[0]?.startsWith("HOST-NATIVE COMPACTION")) {
    notice.nativeCompaction = parseNativeCompaction(parts.shift()!);
    if (!notice.nativeCompaction) return;
  }
  if (parts[0] === unknownRefsNotice) {
    notice.unknownRefs = true;
    parts.shift();
  }
  if (parts[0]?.startsWith("STORE (CCR)")) {
    notice.store = parseStore(parts.shift()!);
    if (!notice.store) return;
  }
  const quality = retrievalQualityLine.exec(parts[0]);
  if (quality) {
    parts.shift();
    const [, total, precise, percent] = quality;
    notice.retrievalQuality = {
      total: Number(total), ...(precise && { precise: Number(precise), percent: Number(percent) }),
    };
  }
  if (parts[0]?.startsWith("BLOCK SPANS — ")) {
    notice.blockSpans = parseBlockSpans(parts.shift()!, knownBlocks, activeBlocks);
    if (!notice.blockSpans) return;
  }
  const storage = storageModes.get(parts[0]);
  if (storage) {
    notice.storage = storage;
    parts.shift();
    if (parts[0]?.startsWith("PRE-COMPACTION ARCHIVE")) {
      notice.archive = parseArchive(parts.shift()!, knownBlocks);
      if (!notice.archive) return;
    }
    if (parts[0]?.startsWith("COMPRESSION CONFLICTS")) {
      notice.conflicts = parseConflicts(parts.shift()!, knownBlocks);
      if (!notice.conflicts || parts.shift() !== conflictFix) return;
    }
    if (parts[0]?.startsWith("CACHE ROUTING KEY BLOCKED")) {
      notice.cacheRoutingBlocked = parseBlockedRoutes(parts.shift()!);
      if (!notice.cacheRoutingBlocked) return;
    }
  }
  if (parts[0] === pckNotice) {
    notice.pckOff = true;
    parts.shift();
  }
  if (parts[0]?.startsWith("UNDECRYPTED TRAFFIC")) {
    notice.undecryptedTunnels = parseUndecryptedTraffic(parts.shift()!);
    if (!notice.undecryptedTunnels) return;
  }
  if (parts[0]?.startsWith("UNRECOGNIZED PATHS")) {
    notice.unrecognizedPaths = parseUnrecognizedPaths(parts.shift()!);
    if (!notice.unrecognizedPaths) return;
  }
  if (parts.length) return;
  return overviewNoticeSchema.safeParse(notice).data;
}
