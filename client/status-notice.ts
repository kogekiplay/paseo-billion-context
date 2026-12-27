import { z } from "zod";

const tokenValue = z.string().regex(/^(?:[1-9]\d{0,2}|[1-9]\d{0,12}\.\dK)$/);
const tokenValueOrZero = z.string().regex(/^(?:0|[1-9]\d{0,2}|[1-9]\d{0,12}\.\dK)$/);
const messageRef = /^m(?!00000$)(?:\d{5}|[1-9]\d{5,6})$/;
const rangeLabel = z.string().regex(/^m(?!00000$)(?:\d{5}|[1-9]\d{5,6})(?:–m(?!00000$)(?:\d{5}|[1-9]\d{5,6}))?$/);
const blockId = z.string().regex(/^b[1-9]\d{0,8}$/);
const toolName = z.string().regex(/^[\w.-]+(?::[\w.-]+)*$/);

const messageStatusNoticeSchema = z.object({
  raw: z.string(),
  tokens: tokenValue,
  total: z.int().positive(),
  sort: z.enum(["time", "size", "tool", "age"]),
  rows: z.array(z.object({
    ref: z.string(),
    tokens: tokenValue,
    tool: z.string(),
    note: z.enum(["", "aged", "newest", "protected"]),
  })).min(1),
  toolFilter: z.string(),
  percent: z.string(),
});

const notFoldableReason = z.enum(["unresolvable", "protected-zone", "split", "nothing-new"]);

const rangeRowSchema = z.strictObject({
  range: rangeLabel,
  count: z.int().positive(),
  tokens: tokenValue,
  avgTokens: z.int().positive().optional(),
  tool: toolName,
  notFoldable: notFoldableReason.optional(),
}).refine(({ range, count, avgTokens }) => {
  const pair = range.includes("–");
  if (pair !== (count > 1) || (avgTokens !== undefined) !== (count > 1)) return false;
  if (!pair) return true;
  const [start, end] = range.split("–");
  return Number(start.slice(1)) < Number(end.slice(1));
});

const summaryNodesSchema = z.strictObject({
  total: z.int().positive(),
  tokens: tokenValue,
  nodes: z.array(z.strictObject({
    id: blockId,
    tier: z.enum(["T1", "T2", "T3"]).optional(),
    tokens: tokenValue,
  })).min(1),
  moreNodes: z.int().nonnegative(),
  actionable: z.enum(["distill", "condense"]).optional(),
}).refine(({ total, nodes, moreNodes }) => nodes.length + moreNodes === total);

const unrefedCompressSchema = z.strictObject({
  exchanges: z.int().positive(),
  tokens: tokenValue,
  newest: z.int().nonnegative().optional(),
  aged: z.int().nonnegative().optional(),
}).refine(({ exchanges, newest, aged }) => {
  if (newest === undefined && aged === undefined) return true;
  if (newest === undefined || aged === undefined) return false;
  return newest + aged === exchanges;
});

const unrefedSchema = z.strictObject({
  count: z.int().positive(),
  tokens: tokenValue,
  compress: unrefedCompressSchema.optional(),
  other: z.strictObject({
    count: z.int().positive(),
    tokens: tokenValue,
  }).optional(),
}).refine(({ count, compress, other }) => {
  if (!compress && !other) return false;
  if (compress && other) return compress.exchanges + other.count <= count;
  if (compress) return compress.exchanges <= count;
  return other!.count === count;
});

const rangesStatusNoticeSchema = z.strictObject({
  kind: z.literal("ranges"),
  raw: z.string(),
  tokens: tokenValueOrZero,
  visible: z.int().nonnegative(),
  unrefedCount: z.int().nonnegative(),
  sort: z.enum(["size", "time"]).optional(),
  ranges: z.array(rangeRowSchema),
  moreRanges: z.int().nonnegative(),
  summaryNodes: summaryNodesSchema.optional(),
  unrefed: unrefedSchema.optional(),
}).refine(({ tokens, visible, unrefedCount, sort, ranges, moreRanges, summaryNodes, unrefed }) => {
  if ((unrefedCount > 0) !== Boolean(unrefed)) return false;
  if (unrefed && unrefed.count !== unrefedCount) return false;
  if (visible === 0 && unrefedCount === 0 && !summaryNodes) {
    return tokens === "0" && sort === undefined && ranges.length === 0 && moreRanges === 0;
  }
  if (!sort) return false;
  if (visible === 0) {
    return ranges.length === 0 && moreRanges === 0 && (unrefedCount > 0 ? tokens !== "0" : tokens === "0");
  }
  if (tokens === "0" || ranges.length === 0) return false;
  const shownMessages = ranges.reduce((sum, entry) => sum + entry.count, 0);
  return moreRanges > 0 ? shownMessages + moreRanges <= visible : shownMessages === visible;
});

export const statusNoticeSchema = z.union([
  messageStatusNoticeSchema,
  rangesStatusNoticeSchema,
]);

export type MessageStatusNotice = z.infer<typeof messageStatusNoticeSchema>;
export type RangesStatusNotice = z.infer<typeof rangesStatusNoticeSchema>;
export type StatusNotice = z.infer<typeof statusNoticeSchema>;

const messageHeader = /^UNCOMPRESSED — (?:([\w.-]+): )?(\S+) \| ([1-9]\d{0,15}) msgs(?: \| ((?:100|[1-9]?\d)%) of visible)?$/;
const messageRow = /^  (m\d{5,7}|\(unrefed\)) \(([^) ]+)\) ([\w.-]+)( .*)?$/;
const blank = /^[ \t]*$/;
const notes = new Map<string, MessageStatusNotice["rows"][number]["note"]>([
  ["", ""],
  [" · aged — folds when a range spans it", "aged"],
  [" · newest — working memory", "newest"],
  [" · protected", "protected"],
]);

const rangesHeader = /^UNCOMPRESSED — (\S+) \| (0|[1-9]\d{0,15}) visible messages(?: \+ ([1-9]\d{0,15}) unrefed)?$/;
const rangeRow = /^  (m\d{5,7}(?:–m\d{5,7})?)  \(([1-9]\d{0,15}) msgs, (\S+?)(?: \(([1-9]\d{0,15})\/msg\))?\) ([\w.-]+(?::[\w.-]+)*)(?:  ⚠ not foldable: (.+))?$/;
const moreRangesLine = /^  \.\.\. and ([1-9]\d{0,15}) more ranges$/;
const foldExampleLine = '  To fold one of the ranges above: compress({ content: "m00150–m00220 optional topic\\n<summary markdown>" })';
const splitReason = /^would split (?:turn structure|[1-9]\d{0,15} turn\(s\)(?: and [1-9]\d{0,15} tool call\/result pair\(s\))?|[1-9]\d{0,15} tool call\/result pair\(s\))$/;

const summaryHeader = /^ALREADY-COMPRESSED SUMMARY NODES — ([1-9]\d{0,15}) node\(s\), (\S+)$/;
const summaryNodeEntry = /^(b[1-9]\d{0,8})(?: \((T[123])\))? (\S+)$/;
const summaryMoreLine = /^  \.\.\. and ([1-9]\d{0,15}) more nodes \(scope:"compressed" lists every block\)$/;
const summaryExplainLine = "  These are block summaries already in the view — plain m-ref ranges do not fold them; only tier distillation (block-ID boundaries) does.";
const summaryNotArmedLine = "  Tier distillation is not armed yet — the nudge announces when block-ID distillation is actionable.";
const summaryGenericHintLine = '  Fold them via tier distillation: compress({ content: "b1–bN optional topic\\nsummary markdown..." })';
const summaryActionableLine = /^  Tier (distillation|condensation) is actionable now: compress\(\{ content: "(b[1-9]\d{0,8})–(b[1-9]\d{0,8}) optional topic\\nsummary markdown\.\.\." \}\) merges those tier-(1|2) blocks into one tier-(2|3) block\.$/;

const unrefedHeader = /^UNREFED MESSAGES — ([1-9]\d{0,15}) msg\(s\), (\S+) \(protected rows — no m-ref to cite; cannot be folded by name\)$/;
const unrefedCompressLine = /^  compress: ([1-9]\d{0,15}) exchange\(s\), (\S+) — pinned compress receipts(.*)$/;
const unrefedAllWorking = /^: ([1-9]\d{0,15}) newest = working memory; all ([1-9]\d{0,15}) are protected working memory \(newest [1-9]\d{0,4} stay pinned\)$/;
const unrefedOlderDetail = /^: (?:([1-9]\d{0,15}) newest = working memory; )?the ([1-9]\d{0,15}) older exchange\(s\) are consumed by any fold that spans their position \(cite the refs on either side\)$/;
const unrefedOtherLine = /^  other: ([1-9]\d{0,15}) msg\(s\), (\S+) — hard protection \(unrecoverable media \/ protectedTools\)$/;

export function tokenBounds(value: string): [number, number] {
  if (!value.endsWith("K")) {
    const n = Number(value);
    return [n, n];
  }
  const base = Math.round(Number(value.slice(0, -1)) * 1000);
  return [Math.max(1000, base - 50), base + 50];
}

function parseNotFoldable(reason: string): z.infer<typeof notFoldableReason> | undefined {
  if (reason === "refs unresolvable") return "unresolvable";
  if (reason === "protected zone only") return "protected-zone";
  if (reason === "nothing new to fold") return "nothing-new";
  if (splitReason.test(reason)) return "split";
}

function parseSummaryNodesSection(
  lines: string[],
  start: number,
): { summaryNodes: NonNullable<RangesStatusNotice["summaryNodes"]>; nextIndex: number } | undefined {
  let i = start;
  const header = summaryHeader.exec(lines[i++] ?? "");
  if (!header) return;
  const total = Number(header[1]);
  const tokens = header[2];
  if (!Number.isSafeInteger(total) || !tokenValue.safeParse(tokens).success) return;

  const listLine = lines[i++];
  if (!listLine?.startsWith("  ")) return;
  const nodes: NonNullable<RangesStatusNotice["summaryNodes"]>["nodes"] = [];
  const seenIds = new Set<string>();
  let minSum = 0;
  let maxSum = 0;
  for (const part of listLine.slice(2).split(" · ")) {
    const match = summaryNodeEntry.exec(part);
    if (!match) return;
    const [, id, tier, nodeTokens] = match;
    if (seenIds.has(id) || !tokenValue.safeParse(nodeTokens).success) return;
    seenIds.add(id);
    const [minTok, maxTok] = tokenBounds(nodeTokens);
    minSum += minTok;
    maxSum += maxTok;
    nodes.push({ id, ...(tier && { tier: tier as "T1" | "T2" | "T3" }), tokens: nodeTokens });
  }
  if (nodes.length === 0) return;

  let moreNodes = 0;
  const more = summaryMoreLine.exec(lines[i] ?? "");
  if (more) {
    moreNodes = Number(more[1]);
    if (!Number.isSafeInteger(moreNodes)) return;
    i++;
  }
  if (nodes.length + moreNodes !== total) return;
  const [totalMin, totalMax] = tokenBounds(tokens);
  if (minSum + moreNodes > totalMax || (moreNodes === 0 && maxSum < totalMin)) return;

  if (lines[i++] !== summaryExplainLine) return;
  const hintLine = lines[i++] ?? "";
  let actionable: "distill" | "condense" | undefined;
  if (hintLine !== summaryNotArmedLine && hintLine !== summaryGenericHintLine) {
    const action = summaryActionableLine.exec(hintLine);
    if (!action) return;
    const [, kind, firstId, lastId, fromTier, toTier] = action;
    if (kind === "distillation" && (fromTier !== "1" || toTier !== "2")) return;
    if (kind === "condensation" && (fromTier !== "2" || toTier !== "3")) return;
    if (Number(firstId.slice(1)) >= Number(lastId.slice(1))) return;
    actionable = kind === "distillation" ? "distill" : "condense";
  }

  return {
    summaryNodes: { total, tokens, nodes, moreNodes, ...(actionable && { actionable }) },
    nextIndex: i,
  };
}

function parseUnrefedSection(
  lines: string[],
  start: number,
  expectedCount: number,
): { unrefed: NonNullable<RangesStatusNotice["unrefed"]>; nextIndex: number } | undefined {
  let i = start;
  const header = unrefedHeader.exec(lines[i++] ?? "");
  if (!header) return;
  const count = Number(header[1]);
  const tokens = header[2];
  if (!Number.isSafeInteger(count) || count !== expectedCount || !tokenValue.safeParse(tokens).success) return;

  let compress: NonNullable<RangesStatusNotice["unrefed"]>["compress"];
  let other: NonNullable<RangesStatusNotice["unrefed"]>["other"];

  const compMatch = unrefedCompressLine.exec(lines[i] ?? "");
  if (compMatch) {
    i++;
    const [, exchangesRaw, compTokens, suffix] = compMatch;
    const exchanges = Number(exchangesRaw);
    if (!Number.isSafeInteger(exchanges) || !tokenValue.safeParse(compTokens).success) return;
    let newest: number | undefined;
    let aged: number | undefined;
    if (suffix !== "") {
      const allWorking = unrefedAllWorking.exec(suffix);
      if (allWorking) {
        if (Number(allWorking[1]) !== exchanges || Number(allWorking[2]) !== exchanges) return;
        newest = exchanges;
        aged = 0;
      } else {
        const older = unrefedOlderDetail.exec(suffix);
        if (!older) return;
        newest = older[1] ? Number(older[1]) : 0;
        aged = Number(older[2]);
        if (!Number.isSafeInteger(newest) || !Number.isSafeInteger(aged) || newest + aged !== exchanges) return;
      }
    }
    compress = {
      exchanges,
      tokens: compTokens,
      ...(newest !== undefined && { newest, aged }),
    };
  }

  const otherMatch = unrefedOtherLine.exec(lines[i] ?? "");
  if (otherMatch) {
    i++;
    const otherCount = Number(otherMatch[1]);
    const otherTokens = otherMatch[2];
    if (!Number.isSafeInteger(otherCount) || !tokenValue.safeParse(otherTokens).success) return;
    other = { count: otherCount, tokens: otherTokens };
  }

  if (!compress && !other) return;
  const [totalMin, totalMax] = tokenBounds(tokens);
  if (compress && other) {
    if (compress.exchanges + other.count > count) return;
    const [cMin, cMax] = tokenBounds(compress.tokens);
    const [oMin, oMax] = tokenBounds(other.tokens);
    if (cMin + oMin > totalMax || cMax + oMax < totalMin) return;
  } else if (compress) {
    if (compress.exchanges > count || compress.tokens !== tokens) return;
  } else if (other) {
    if (other.count !== count || other.tokens !== tokens) return;
  }

  return {
    unrefed: { count, tokens, ...(compress && { compress }), ...(other && { other }) },
    nextIndex: i,
  };
}

function parseRangesStatus(raw: string, lines: string[], start: number): RangesStatusNotice | undefined {
  let i = start;
  const match = rangesHeader.exec(lines[i++] ?? "");
  if (!match) return;
  const [, tokens, visibleRaw, unrefedRaw] = match;
  if (!tokenValueOrZero.safeParse(tokens).success) return;
  const visible = Number(visibleRaw);
  const unrefedCount = unrefedRaw ? Number(unrefedRaw) : 0;
  if (!Number.isSafeInteger(visible) || !Number.isSafeInteger(unrefedCount)) return;
  if (i >= lines.length || !blank.test(lines[i++])) return;

  if (visible === 0 && unrefedCount === 0 && lines[i] === "  (no uncompressed messages)") {
    if (tokens !== "0" || i + 1 !== lines.length) return;
    return rangesStatusNoticeSchema.safeParse({
      kind: "ranges", raw, tokens, visible: 0, unrefedCount: 0, ranges: [], moreRanges: 0,
    }).data;
  }

  const sortMatch = /^Sorted by (size|time)$/.exec(lines[i++] ?? "");
  if (!sortMatch || i >= lines.length || !blank.test(lines[i++])) return;
  const sort = sortMatch[1] as "size" | "time";

  const ranges: RangesStatusNotice["ranges"] = [];
  let moreRanges = 0;
  let shownMessages = 0;
  let rangeMinSum = 0;
  let rangeMaxSum = 0;

  if (visible === 0) {
    if (lines[i++] !== "  (no raw uncompressed messages)") return;
  } else {
    const seenEndpoints = new Set<string>();
    let prevMaxTok = Infinity;
    while (i < lines.length && !blank.test(lines[i])) {
      const more = moreRangesLine.exec(lines[i]);
      if (more) {
        if (ranges.length === 0) return;
        moreRanges = Number(more[1]);
        if (!Number.isSafeInteger(moreRanges)) return;
        i++;
        break;
      }
      const entry = rangeRow.exec(lines[i++]);
      if (!entry) return;
      const [, range, countRaw, rowTokens, avgRaw, tool, flagRaw] = entry;
      const count = Number(countRaw);
      if (!Number.isSafeInteger(count) || !tokenValue.safeParse(rowTokens).success) return;
      // The kernel merges by array position and only sorts the displayed
      // endpoints, so numeric distance does not bound the message count.
      if (count === 1) {
        if (!messageRef.test(range) || avgRaw !== undefined || seenEndpoints.has(range)) return;
        seenEndpoints.add(range);
      } else {
        const parts = range.split("–");
        if (parts.length !== 2 || !messageRef.test(parts[0]) || !messageRef.test(parts[1])) return;
        if (Number(parts[0].slice(1)) >= Number(parts[1].slice(1))) return;
        if (avgRaw === undefined || seenEndpoints.has(parts[0]) || seenEndpoints.has(parts[1])) return;
        seenEndpoints.add(parts[0]);
        seenEndpoints.add(parts[1]);
      }
      const [minTok, maxTok] = tokenBounds(rowTokens);
      if (maxTok < count) return;
      let avgTokens: number | undefined;
      if (avgRaw !== undefined) {
        avgTokens = Number(avgRaw);
        if (!Number.isSafeInteger(avgTokens)) return;
        const minAvg = Math.round(Math.max(count, minTok) / count);
        const maxAvg = Math.round(maxTok / count);
        if (avgTokens < minAvg || avgTokens > maxAvg) return;
      }
      if (sort === "size") {
        if (minTok > prevMaxTok) return;
        prevMaxTok = maxTok;
      }
      let notFoldable: RangesStatusNotice["ranges"][number]["notFoldable"];
      if (flagRaw !== undefined) {
        notFoldable = parseNotFoldable(flagRaw);
        if (!notFoldable) return;
      }
      ranges.push({
        range,
        count,
        tokens: rowTokens,
        ...(avgTokens !== undefined && { avgTokens }),
        tool,
        ...(notFoldable && { notFoldable }),
      });
      shownMessages += count;
      rangeMinSum += minTok;
      rangeMaxSum += maxTok;
    }

    if (ranges.length === 0) return;
    if (moreRanges > 0 ? shownMessages + moreRanges > visible : shownMessages !== visible) return;
    if (i >= lines.length || !blank.test(lines[i++])) return;
    if (lines[i++] !== foldExampleLine) return;
  }

  let summaryNodes: RangesStatusNotice["summaryNodes"];
  if (i < lines.length && blank.test(lines[i]) && lines[i + 1]?.startsWith("ALREADY-COMPRESSED SUMMARY NODES — ")) {
    const parsed = parseSummaryNodesSection(lines, i + 1);
    if (!parsed) return;
    summaryNodes = parsed.summaryNodes;
    i = parsed.nextIndex;
  }

  let unrefed: RangesStatusNotice["unrefed"];
  if (i < lines.length && blank.test(lines[i]) && lines[i + 1]?.startsWith("UNREFED MESSAGES — ")) {
    if (unrefedCount === 0) return;
    const parsed = parseUnrefedSection(lines, i + 1, unrefedCount);
    if (!parsed) return;
    unrefed = parsed.unrefed;
    i = parsed.nextIndex;
  }

  if (i !== lines.length) return;
  if ((unrefedCount > 0) !== Boolean(unrefed)) return;
  if (visible === 0 && unrefedCount === 0 && !summaryNodes) return;

  const [totalMin, totalMax] = tokenBounds(tokens);
  const [unrefMin, unrefMax] = unrefed ? tokenBounds(unrefed.tokens) : [0, 0];
  const hiddenMsgs = visible - shownMessages;
  if (rangeMinSum + unrefMin + hiddenMsgs > totalMax) return;
  if (moreRanges === 0 && rangeMaxSum + unrefMax < totalMin) return;

  return rangesStatusNoticeSchema.safeParse({
    kind: "ranges",
    raw,
    tokens,
    visible,
    unrefedCount,
    sort,
    ranges,
    moreRanges,
    ...(summaryNodes && { summaryNodes }),
    ...(unrefed && { unrefed }),
  }).data;
}

// This opt-in ledger follows every buildStatusReport view. Only counts
// and the aggregate token label may leave raw. Carrier labels quote messages.
const protectedMass = /^PROTECTED MASS — (\S{1,14}) tok in this context are outside every compress offer right now: hard (\S{1,14}) tok \((0|[1-9]\d{0,15}) msg\(s\), protection-bound — no numeric ref to cite\) \+ zone (\S{1,14}) tok \((0|[1-9]\d{0,15}) msg\(s\), held by the protected recent window; they leave the zone as the context moves on\)\./;
const carrier = /^(?:user|assistant|system|tool(?::[\w.:-]+)?)(?: "(?:.{1,48}?|.{48}…)")? \((\S{1,14}) tok\)/;

// shortTokenCount rounds to tenths up to 10K, then to whole thousands.
function massBounds(label: string): [number, number] | undefined {
  if (/^(?:0|[1-9]\d{0,2})$/.test(label)) return [Number(label), Number(label)];
  if (!/^~[1-9](?:\.[1-9]|\d{1,11})?K$/.test(label)) return;
  const center = Math.round(Number(label.slice(1, -1)) * 1000);
  return [Math.max(1000, center - (center > 10000 ? 500 : 50)), center + (center >= 10000 ? 499 : 49)];
}

export function parseProtectedMass(section: string) {
  const match = protectedMass.exec(section);
  if (!match) return;
  const [, total, hardTokens, hardCount, zoneTokens, zoneCount] = match;
  const hard = Number(hardCount);
  const zone = Number(zoneCount);
  if (!Number.isSafeInteger(hard + zone)) return;
  const combined = massBounds(total);
  const fixed = massBounds(hardTokens);
  const recent = massBounds(zoneTokens);
  if (!combined || !fixed || !recent || combined[1] < 5000) return;
  if ((hard === 0) !== (hardTokens === "0") || (zone === 0) !== (zoneTokens === "0")) return;
  if (hard > fixed[1] || zone > recent[1] || fixed[0] + recent[0] > combined[1] || fixed[1] + recent[1] < combined[0]) return;
  let rest = section.slice(match[0].length);
  if (rest) {
    let previous = Math.max(fixed[1], recent[1]);
    let minimum = 0;
    let maximum = 0;
    const shown = Math.min(hard + zone, 3);
    for (let i = 0; i < shown; i++) {
      const separator = i === 0 ? " Top carriers: " : ", ";
      if (!rest.startsWith(separator)) return;
      const row = carrier.exec(rest.slice(separator.length));
      if (!row) return;
      const amount = massBounds(row[1]);
      if (!amount || amount[0] === 0 || amount[0] > previous) return;
      previous = amount[1];
      minimum += amount[0];
      maximum += amount[1];
      rest = rest.slice(separator.length + row[0].length);
    }
    if (rest !== "." || minimum > combined[1] || (shown === hard + zone && maximum < combined[0])) return;
  }
  return { total, hard, zone };
}

export function parseStatusNotice(text: string): StatusNotice | undefined {
  if (!text.includes("[acp-status]")) return;
  let body = text.trimEnd();
  const extra = /\r?\n\r?\n(PROTECTED MASS — [^\r\n]+)(?=\r?\n\[\/acp-status\]$)/.exec(body);
  if (extra) {
    if (!parseProtectedMass(extra[1])) return;
    body = body.slice(0, extra.index) + "\n[/acp-status]";
  }
  const strictBody = body.replace(/^(?:[ \t]*\r?\n)*(?:---[ \t]*\r?\n(?:[ \t]*\r?\n)*)?/, "");
  const strictLines = strictBody.split(/\r?\n/);
  const strictStart = strictLines[0] === "📊 [ACP] acp_status result:" ? 1 : 0;
  if (
    strictLines[strictStart] === "[acp-status]"
    && strictLines[strictLines.length - 1] === "[/acp-status]"
    && rangesHeader.test(strictLines[strictStart + 1] ?? "")
  ) {
    return parseRangesStatus(text, strictLines.slice(0, -1), strictStart + 1);
  }

  const lines = body.replace(/^(?:[ \t]*\r?\n)*(?: {0,3}---[ \t]*\r?\n(?:[ \t]*\r?\n)*)? {0,3}/, "").split(/\r?\n/);
  let i = lines[0] === "📊 [ACP] acp_status result:" ? 1 : 0;
  if (lines[i++] !== "[acp-status]" || lines.pop() !== "[/acp-status]") return;

  const match = messageHeader.exec(lines[i++] ?? "");
  const sort = /^Sorted by (\w+)$/.exec(lines[i++] ?? "");
  if (!match || !sort || i >= lines.length || !blank.test(lines[i++])) return;
  const [, toolFilter = "", tokens, count, percent = ""] = match;
  if (Boolean(toolFilter) !== Boolean(percent)) return;

  const total = Number(count);
  const rows: MessageStatusNotice["rows"] = [];
  while (i < lines.length && !blank.test(lines[i])) {
    const entry = messageRow.exec(lines[i++]);
    if (!entry) return;
    const [, ref, rowTokens, tool, suffix = ""] = entry;
    const note = notes.get(suffix);
    if (note === undefined || (note && (ref !== "(unrefed)" || tool === "text"))) return;
    if (toolFilter && tool !== toolFilter) return;
    rows.push({ ref, tokens: rowTokens, tool, note });
  }

  // bili only prints a footer when the display limit omits rows.
  if (rows.length < total) {
    if (i >= lines.length || !blank.test(lines[i++]) || lines[i++] !== `${rows.length} of ${total} shown.`) return;
  }
  if (rows.length > total || i !== lines.length) return;
  return messageStatusNoticeSchema.safeParse({
    raw: text, tokens, total, sort: sort[1], rows, toolFilter, percent,
  }).data;
}
