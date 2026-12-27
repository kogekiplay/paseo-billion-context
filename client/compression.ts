import { z } from "zod";

const message = /m(?!0{5,7}\b)\d{5,7}/.source;
const block = /b[1-9]\d{0,6}/.source;
const ref = `(?:${message}|${block})`;
const messageRef = z.string().regex(new RegExp(`^${message}$`));
const range = new RegExp(`^${ref}–${ref}$`);
const skippedRange = z.discriminatedUnion("reason", [
  z.object({ range: z.string().regex(range), reason: z.literal("dead"), refs: z.array(messageRef).min(1).max(2) }),
  z.object({ range: z.string().regex(range), reason: z.enum(["overlap", "consumed", "protected"]) }),
]);

export const compressionSchema = z.object({
  raw: z.string(),
  leadingMarkdown: z.string().optional(),
  trailingMarkdown: z.string().optional(),
  ranges: z.array(z.string().regex(range)),
  blocks: z.int().nonnegative(),
  tokens: z.int().nonnegative(),
  foldedAt: z.string(),
  mediaCounts: z.array(z.int().positive()),
  noop: z.literal(true).optional(),
  adjustments: z.array(z.string().min(1)).min(1).optional(),
  skippedRanges: z.array(skippedRange).min(1).optional(),
  protectedGroups: z.array(z.object({
    refs: z.array(messageRef).min(1),
    anchorRef: messageRef.optional(),
    laterCount: z.int().positive().optional(),
  })).min(1).optional(),
  hasOtherWarnings: z.boolean(),
}).refine(({ ranges, skippedRanges, noop, blocks, tokens, foldedAt, hasOtherWarnings }) => {
  if (noop) {
    if (blocks || tokens || foldedAt || hasOtherWarnings || ranges.length !== (skippedRanges?.length ?? 0)) return false;
  } else if (!blocks || !ranges.length) return false;
  if (!skippedRanges) return true;
  const remaining = new Map<string, number>();
  for (const requested of ranges) {
    remaining.set(requested, (remaining.get(requested) ?? 0) + 1);
  }
  return skippedRanges.every((skip) => {
    const count = remaining.get(skip.range);
    if (!count) return false;
    remaining.set(skip.range, count - 1);
    if (skip.reason !== "dead") return true;
    // bili checks the start and end in order, reporting only dead message refs.
    const [start, end] = skip.range.split("–");
    const [first, second] = skip.refs;
    return second === undefined ? first === start || first === end : first === start && second === end;
  });
});

export type CompressionNotice = z.infer<typeof compressionSchema>;

const header = /^📦 \[ACP\] Compressed ([mb\d–, ]+) → ([1-9]\d{0,15}) block\(s\), ~(0|[1-9]\d{0,15}) tokens saved\./;
const timestamp = /\] folded at (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})$/;

// Match entire known warnings before splitting on bili's own "; " separator.
const rangePair = String.raw`(${ref})\.\.(${ref})`;
const skippedWarning = new RegExp(String.raw`^Skipped range \(${rangePair}\) — `);
const deadDetail = /^its refs (m\d{5,7}(?:, m\d{5,7})?) are DEAD \(the client rewrote or dropped those messages\); this range can never compress, do not retry it\./;
const skipDetails = [
  ["overlap", "overlaps an earlier range in the batch; the earlier range takes precedence. Keep ranges disjoint."],
  ["consumed", "already compressed (messages consumed by existing block(s)); nothing to compress."],
] as const;
const refoldReasons = String.raw`(?:blocked by ${block} \(not restored\)|partially covered ${block})`;
const blockedRefold = new RegExp(`^already compressed: (${refoldReasons}(?:; ${refoldReasons})*); nothing to compress\\.`);
const foldedNothing = new RegExp(`^Range ${rangePair} folded nothing — `);
const covered = "every message in it is already covered by active block(s)";
const unnamedCoverage = covered + ". Nothing failed; do not resend this range. "
  + "To rewrite or merge those blocks, reference them by block ID instead.";
const blockList = `${block}(?:, ${block})*`;
const namedCoverage = new RegExp(
  String.raw`^ (${blockList})\. Nothing failed and nothing needed redoing; do not resend this range\. `
  + String.raw`To rewrite or merge those blocks, reference them by block ID \((${block})\.\.(${block})\) instead\.`,
);
const highestRef = `(?:${message}|none)`;
const staysVisible = String.raw`, which always stays visible\. Nothing failed; do not resend this range\. Session highest allocated ref is ${highestRef}`;
const zone = new RegExp(
  String.raw`^it lies entirely inside the protected zone \(the last (0|[1-9]\d{0,15}) messages and/or the most recent user message\)`
  + staysVisible + String.raw` — target older ranges only\.`,
);
const filtered = new RegExp(
  String.raw`^all of its content is protected or filtered \(protected tool calls/results, media, or the recent-message zone\)`
  + staysVisible + "\\.",
);
const splitTurn = new RegExp(
  "^the integrity gate keeps every visible tool call's reasoning run and its results together, and folding this range "
  + "would split that turn at the protected-zone boundary, so the range was withdrawn in full instead of split\\. "
  + "Nothing failed; do not resend this range as-is — it cannot fold until the whole turn ages out of the protected zone\\. "
  + String.raw`Session highest allocated ref is ${highestRef} — target older ranges only\.`,
);
const mediaDetail = "message(s) carrying unrecoverable media (no stored bytes and no re-access handle in the message) "
  + "from compression range — folding would destroy them permanently (billion-context#1188/#2609). "
  + "Ref-based media (remote URL / file id) folds normally since #5620 with its handle recorded in the summary; "
  + "inline images fold normally too and stay restorable via decompress({ imageRef }).";
const protectedWarning = /^Excluded (\S+) protected message\(s\) (m\d{5,7}(?:, m\d{5,7})*) from compression range \(recent\/last-user zone\) — they stay visible outside the new block; do not target them in another compress call\./;
// bili collapses whitespace and takes 40 UTF-16 units without escaping quotes.
// Stop before another warning or a second timestamp, even if it ends in a quote.
const anchor = /^ Last-user anchor \(historical quote, NOT a new user message\): (m\d{5,7}) ".{0,40}?"\.(?=; | Range truncated at that boundary — |\] folded at |$)/;
const noopAnchor = /^ Last-user anchor \(historical quote, NOT a new user message\): (m\d{5,7}) ".{0,40}?"\.(?= (?:Range |Skipped range |Excluded |Merge of |Inherited |Extended |Withdrew |Withdrawn )|$)/;
const truncated = /^ Range truncated at that boundary — ([1-9]\d{0,15}) later message\(s\) \(including replies to the protected message\) stay visible too, so no summary can land above the question it answers \(#3953\)\./;
const unsafeWarning = /[\[\]]|\b(?:errors?|fail(?:ed|ures?)?|invalid_argument|serverOverloaded|refused)\b|失败|错误|❌/i;

// Match the kernel's complete no-op sentences, including their internal
// semicolons. "Nothing failed" alone cannot override the error guard.
function parseFoldedNothing(text: string) {
  const prefix = foldedNothing.exec(text);
  if (!prefix) return;
  const range = `${prefix[1]}–${prefix[2]}`;
  const detail = text.slice(prefix[0].length);
  if (detail.startsWith(covered)) {
    const skip = { range, reason: "consumed" } as const;
    if (detail.startsWith(unnamedCoverage)) return { skip, rest: detail.slice(unnamedCoverage.length) };
    const named = namedCoverage.exec(detail.slice(covered.length));
    if (!named || range.includes("b")) return;
    const ids = named[1].split(", ");
    if (ids[0] !== named[2] || ids.at(-1) !== named[3] || new Set(ids).size !== ids.length) return;
    return { skip, rest: detail.slice(covered.length + named[0].length) };
  }
  const protection = zone.exec(detail) ?? filtered.exec(detail) ?? splitTurn.exec(detail);
  if (!protection || (protection[1] && !Number.isSafeInteger(Number(protection[1])))) return;
  return { skip: { range, reason: "protected" } as const, rest: detail.slice(protection[0].length) };
}

function parseSkippedWarning(text: string) {
  if (text.startsWith("Range ")) return parseFoldedNothing(text);
  const prefix = skippedWarning.exec(text);
  if (!prefix) return;
  const range = `${prefix[1]}–${prefix[2]}`;
  const detail = text.slice(prefix[0].length);
  const dead = deadDetail.exec(detail);
  if (dead) {
    const skip = { range, reason: "dead", refs: dead[1].split(", ") } as const;
    return { skip, rest: detail.slice(dead[0].length) };
  }
  for (const [reason, warning] of skipDetails) {
    if (detail.startsWith(warning)) return { skip: { range, reason }, rest: detail.slice(warning.length) };
  }
  const blocked = blockedRefold.exec(detail);
  if (blocked) {
    const reasons = blocked[1].split("; ");
    if (new Set(reasons).size !== reasons.length) return;
    return { skip: { range, reason: "consumed" } as const, rest: detail.slice(blocked[0].length) };
  }
}

// The kernel may move an endpoint without dropping the whole range. These
// are details of the fold, not additional skips or additional protected refs.
const boundary = new RegExp(`^(startId|endId)="(${ref})" `);
const messageAdjustments = [
  "no longer backs any visible message (its content was pruned or removed by the client) — "
    + "anchored to the nearest visible message instead, so the range folds slightly less than requested.",
  "refers to a message already compressed into an active block — anchored to the active block covering it instead.",
];
const blockAdjustment = "was consumed by a higher-tier block — anchored to the active block covering its content instead.";
const clampedEnd = new RegExp(
  String.raw`^endId="(${message})" is above this session's highest allocated ref \((${message})\) — `
  + String.raw`clamped to it \(refs are minted in order and never pre-allocated, so higher numbers do not exist yet\); `
  + `the fold lands at (${message}), the last visible message at or below the frontier\\.`,
);

function parseBoundaryAdjustment(text: string): string | undefined {
  const match = boundary.exec(text);
  if (!match) return;
  const [, label, id] = match;
  const offset = match[0].length;
  if (id.startsWith("b")) return text.startsWith(blockAdjustment, offset) ? match[0] + blockAdjustment : undefined;
  const clamp = clampedEnd.exec(text);
  if (clamp) {
    const [requested, highest, visible] = clamp.slice(1).map((id) => Number(id.slice(1)));
    if (requested > highest && highest >= visible) return clamp[0];
    return;
  }
  const direction = label === "startId" ? "the next visible message after it" : "the previous visible message before it";
  const orphan = `is a hidden orphan compress call (no matching block) — snapped to ${direction} instead.`;
  if (text.startsWith(orphan, offset)) return match[0] + orphan;
  const detail = messageAdjustments.find((detail) => text.startsWith(detail, offset));
  if (detail) return match[0] + detail;
}

// Checkpoint IDs are host message IDs. Strand diagnostics prefer ACP refs
// but can fall back to the same opaque IDs (or the literal BLOCKED).
const hostId = /[a-zA-Z0-9_][a-zA-Z0-9_.:-]*/.source;
const hostIds = `${hostId}(?:, ${hostId})*`;
const checkpoint = new RegExp(
  String.raw`^Excluded ([1-9]\d*) checkpoint message\(s\) (${hostIds}) from the compression range — `
  + String.raw`they carry the visible summary of still-active block\(s\), which a plain message-ref range does not supersede\. `
  + String.raw`The checkpoints stay visible; to fold them, reference the block ids \(bN\.\.bM\) instead\.`,
);
const tierBlock = String.raw`${block} \(tier [23]\)`;
const tierSplit = new RegExp(
  String.raw`^Auto-split at tier boundary: (${tierBlock}(?:, ${tierBlock})*) (sits|sit) inside ${rangePair} `
  + String.raw`at a higher tier than the fold target \(tier ([12])\) — `,
);
const positiveCount = /[1-9]\d{0,15}/.source;
const splitPairs = String.raw`${positiveCount} tool call/result pair\(s\)`;
const splitDescription = String.raw`(?:${positiveCount} turn\(s\)(?: and ${splitPairs})?|${splitPairs})`;
const withdrawn = new RegExp(
  String.raw`^Withdrawn ${positiveCount} message\(s\) from compression range to keep ${splitDescription} intact `
  + String.raw`\(visible tool-call would lose its reasoning run or its results\)\.`,
);
const withdrew = new RegExp(
  String.raw`^Withdrew ${positiveCount} newly-folded message\(s\) from the merge to keep ${splitDescription} intact `
  + String.raw`while preserving the existing coverage of ${blockList}\.`,
);
const inherited = new RegExp(
  String.raw`^Inherited a pre-existing turn-integrity conflict this merge does not touch \(${hostId}(?:, ${hostId}){0,5}\): `
  + String.raw`the partner\(s\) are already covered by other blocks or still visible\. `
  + String.raw`Left as-is — fold the visible partner\(s\) into coverage to clear it\.`,
);
const skippedMerge = new RegExp(
  String.raw`^Merge of ${blockList} skipped — its turn cannot be closed now: (${hostIds}) (is|are) protected `
  + String.raw`\(never foldable\) while the rest of their turn is covered by block\(s\)\. Do not retry this merge\.`
  + String.raw`(?: The foldable partner\(s\) ${hostIds} can only close their turn together with the protected member\(s\) `
  + String.raw`— they stay visible until the protection lifts\.)?`,
);
const extended = new RegExp(
  String.raw`^Extended this merge to fold stranded partner\(s\) ${hostId}(?:, ${hostId}){0,15} so the turn closes `
  + String.raw`\(billion-context#5919\) — the new block's coverage includes them\.`,
);
const excludedBlocks = new RegExp(
  String.raw`^Excluded ${blockList} from this merge — their coverage cuts through a turn group whose partner\(s\) `
  + String.raw`are still visible outside the span, and unfolding them would drop their only coverage\. `
  + String.raw`They stay ACTIVE \(coverage intact\); the merge proceeded around them\.`,
);

function parseTierSplit(text: string): string | undefined {
  const match = tierSplit.exec(text);
  if (!match) return;
  const [prefix, kept, verb, start, end, target] = match;
  if (target !== "1" && start.startsWith("m") && end.startsWith("m")) return;
  const blocks = kept.split(", ");
  if (blocks.some((entry) => entry.endsWith(`(tier ${target})`))) return;
  if (new Set(blocks.map((entry) => entry.split(" ")[0])).size !== blocks.length) return;
  const single = blocks.length === 1;
  if (verb !== (single ? "sits" : "sit")) return;
  const detail = (single ? "it stays active and is" : "they stay active and are")
    + ` NOT re-covered; the new block covers only the range's tier-${target} content. `
    + (single ? "To distill it further, merge it" : "To distill them further, merge each")
    + " with same-tier block(s).";
  if (text.startsWith(detail, prefix.length)) return prefix + detail;
}

function parseAdjustment(text: string): string | undefined {
  if (text.startsWith("startId=") || text.startsWith("endId=")) return parseBoundaryAdjustment(text);
  if (text.startsWith("Auto-split")) return parseTierSplit(text);
  const carriers = checkpoint.exec(text);
  if (carriers) return carriers[1] === String(carriers[2].split(", ").length) ? carriers[0] : undefined;
  const merge = skippedMerge.exec(text);
  if (merge) return merge[2] === (merge[1].includes(", ") ? "are" : "is") ? merge[0] : undefined;
  const withdrawal = withdrawn.exec(text) ?? withdrew.exec(text);
  if (withdrawal) {
    const counts = withdrawal[0].match(/\b\d+/g) ?? [];
    if (counts.every((count) => Number.isSafeInteger(Number(count)))) return withdrawal[0];
    return;
  }
  return (inherited.exec(text) ?? extended.exec(text) ?? excludedBlocks.exec(text))?.[0];
}

// stream.ts gives a zero-block success its own envelope. There is no
// timestamp, so require the full recovery hint and final sentence.
const noopPrefix = "📦 [ACP] Compression no-op: nothing was folded and nothing failed — ";
const noopEnding = " Continue your current task.";
const emptyWarning = "every requested range was already folded or protected.";
const recoveryHints = [
  " No eligible raw-message ranges remain. A block-distillation nudge is active; call acp_status to inspect its target blocks before requesting a block merge. Do not repeat the rejected message range.",
  " No eligible message ranges are available now; continue the task without compressing. Recheck acp_status after the context changes.",
  " Current compression eligibility could not be determined. Call acp_status before retrying; do not repeat the rejected range blindly.",
];
const rangeHints = [
  [
    " Current compressible ranges (use these refs exactly as listed): ",
    " Do not repeat the rejected call unchanged; use only the eligible ranges listed here.",
  ],
  [
    " Current compressible ranges from the last compression check (use these refs exactly as listed; recheck acp_status if one is rejected): ",
    " Do not repeat the rejected call unchanged.",
  ],
];
const eligibleCount = /^Compressible ranges \(([1-9]\d*), oldest first\): /;
const eligibleRange = new RegExp(
  String.raw`^(${message})–(${message})  (${positiveCount}) msgs  (?:0|[1-9]\d{0,2}|[1-9]\d{0,12}\.\dK) `
  + String.raw`\[tool (0|[1-9]\d?|100)% \| text (0|[1-9]\d?|100)%\]`
  + String.raw`(?: · (${positiveCount}) user (msgs?))?(?:  ⚠️ NOT recommended unless you are certain\.)?`,
);

function validOffers(text: string): boolean {
  const count = eligibleCount.exec(text);
  if (!count) return false;
  let rest = text.slice(count[0].length);
  let seen = 0;
  while (rest) {
    const offer = eligibleRange.exec(rest);
    if (!offer) return false;
    const [row, start, end, size, tool, prose, users, label] = offer;
    if (Number(start.slice(1)) > Number(end.slice(1)) || Number(tool) + Number(prose) !== 100) return false;
    if (!Number.isSafeInteger(Number(size))) return false;
    if (users && (Number(users) > Number(size) || label !== (users === "1" ? "msg" : "msgs"))) return false;
    seen++;
    rest = rest.slice(row.length);
    if (rest && (!rest.startsWith(" ") || rest.length === 1)) return false;
    rest = rest.slice(1);
  }
  return String(seen) === count[1];
}

function noopWarnings(line: string): string | undefined {
  if (!line.endsWith(noopEnding)) return;
  const body = line.slice(noopPrefix.length, -noopEnding.length);
  for (const hint of recoveryHints) {
    if (body.endsWith(hint)) return body.slice(0, -hint.length);
  }
  for (const [prefix, suffix] of rangeHints) {
    if (!body.endsWith(suffix)) continue;
    const offset = body.lastIndexOf(prefix);
    if (offset > 0 && validOffers(body.slice(offset + prefix.length, -suffix.length))) return body.slice(0, offset);
  }
}

// The minimum-size gate emits a single example of an already-consumed
// range. Its diagnostics and optional tier advice are part of that warning.
const resubmitted = new RegExp(
  String.raw`^Requested range\(s\) already compressed \(e\.g\. ${rangePair}\) — `
  + String.raw`(?:its content is already summarized in active block\(s\) (${blockList})`
  + String.raw`(?: — use search_context or decompress (${block}) if you need details from it)?`
  + String.raw`|its refs no longer point to directly compressible content \(stale block ref\(s\) distilled or consumed by higher-tier blocks\))`
  + String.raw`(?: Refold blocked: ${refoldReasons}(?:; ${refoldReasons})*\. Restore the affected block\(s\) inline `
  + String.raw`\(decompress with inline:true\), then recompressing the same range updates them in place)?\. `
  + String.raw`Nothing new to compress in that window\. \[diagnostics: session highest allocated ref=${highestRef} `
  + String.raw`\(the ref space is sparse — numbers at or below it are NOT necessarily allocated, so probing numbers will not find a valid one; `
  + String.raw`use only refs acp_status lists\), unknown ranges in request=0/(${positiveCount}), `
  + String.raw`session history=(0|${positiveCount}) compression\(s\), (0|${positiveCount}) block\(s\)\] `
  + String.raw`Continue the task, or run acp_status and target one of the CURRENT compressible ranges it reports\.`
  + String.raw`(?: Tier (condensation|distillation) is actionable now: compress\(\{ content: "${block}–${block} optional topic\\nsummary markdown\.\.\." \}\) `
  + String.raw`merges those tier-([12]) blocks into one tier-([23]) block\.)?`
  + String.raw` Nothing failed and nothing needed redoing — do not resend these ranges\.$`,
);

function parseResubmission(text: string) {
  const match = resubmitted.exec(text);
  if (!match) return;
  const [, start, end, ids, detail, total, history, blocks, action, from, to] = match;
  if (![total, history, blocks].every((value) => Number.isSafeInteger(Number(value)))) return;
  const coveredBy = ids?.split(", ") ?? [];
  if (coveredBy.length > Number(blocks) || new Set(coveredBy).size !== coveredBy.length) return;
  if (detail !== (coveredBy.length === 1 ? ids : undefined)) return;
  if (action && from + to !== (action === "distillation" ? "12" : "23")) return;
  return { range: `${start}–${end}`, reason: "consumed" } as const;
}

function parseHeader(line: string) {
  if (line.startsWith(noopPrefix)) {
    const body = noopWarnings(line);
    if (body) return { noop: true, ranges: [], blocks: 0, tokens: 0, foldedAt: "", body } as const;
    return;
  }
  const match = header.exec(line);
  if (!match) return;
  const ranges = match[1].split(", ");
  if (!ranges.every((ref) => range.test(ref))) return;

  const tail = line.slice(match[0].length);
  const stamp = timestamp.exec(tail);
  const foldedAt = stamp?.[1] ?? "";
  if (foldedAt) {
    const iso = foldedAt.replace(" ", "T") + ".000Z";
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== iso) return;
  }

  const body = tail.slice(0, stamp?.index);
  if (body && (!body.startsWith(" ") || body.length === 1)) return;
  return { ranges, blocks: Number(match[2]), tokens: Number(match[3]), foldedAt, body: body.slice(1) };
}

type Skips = NonNullable<CompressionNotice["skippedRanges"]>;

// stream.ts prints the session ceiling in a clamped headline, whereas the
// kernel uses the last visible ref for auto-splits and whole-range skips.
// Reconcile only ends explicitly linked by a validated clamp. The schema
// then debits each skip against one occurrence of that exact header range.
function matchAdjustments(ranges: string[], adjustments: string[], effectiveSkips: Skips, noop: boolean): boolean {
  const requested = new Set(ranges);
  const endpoints = new Map<string, number>();
  for (const range of ranges) {
    const [start, end] = range.split("–");
    for (const key of [`startId=${start}`, `endId=${end}`]) endpoints.set(key, (endpoints.get(key) ?? 0) + 1);
  }
  const clamps = new Map<string, { displayed: string; count: number }>();
  for (const adjustment of adjustments) {
    const split = tierSplit.exec(adjustment);
    if (split && !requested.has(`${split[3]}–${split[4]}`)) {
      const clamp = clamps.get(split[4]);
      if (!clamp || !requested.has(`${split[3]}–${clamp.displayed}`)) return false;
    }
    const endpoint = boundary.exec(adjustment);
    if (!endpoint) continue;
    const clamp = clampedEnd.exec(adjustment);
    let key = `${endpoint[1]}=${endpoint[2]}`;
    if (clamp) {
      const [, original, highest, visible] = clamp;
      const displayed = noop ? visible : endpoints.get(`endId=${highest}`) ? highest : original;
      const previous = clamps.get(visible);
      if (previous && previous.displayed !== displayed) return false;
      clamps.set(visible, { displayed, count: (previous?.count ?? 0) + 1 });
      key = `endId=${displayed}`;
    }
    const count = endpoints.get(key);
    if (!count) return false;
    endpoints.set(key, count - 1);
  }
  for (const skip of effectiveSkips) {
    if (requested.has(skip.range)) continue;
    const [start, end] = skip.range.split("–");
    const clamp = clamps.get(end);
    if (!clamp?.count) return false;
    clamp.count--;
    skip.range = `${start}–${clamp.displayed}`;
  }
  return true;
}

export function parseCompression(text: string): CompressionNotice | undefined {
  const line = text.trimEnd().replace(/^(?:[ \t]*\r?\n)*(?: {0,3}---[ \t]*\r?\n(?:[ \t]*\r?\n)*)? {0,3}/, "");
  if (/[\r\n\u2028\u2029]/.test(line)) return;
  const receipt = parseHeader(line);
  if (!receipt) return;
  const { body, ...result } = receipt;
  const noop = result.noop === true;
  const separator = noop ? " " : "; ";

  const mediaCounts: number[] = [];
  const skippedRanges: Skips = [];
  const effectiveSkips: Skips = [];
  const adjustments: string[] = [];
  const protectedGroups: NonNullable<CompressionNotice["protectedGroups"]> = [];
  let hasOtherWarnings = false;
  let rest = body;
  if (noop && body.startsWith("Requested range(s)")) {
    const skip = parseResubmission(body);
    if (!skip) return;
    skippedRanges.push(skip);
    rest = "";
  }
  if (noop && body === emptyWarning) rest = "";
  while (rest) {
    const skipped = parseSkippedWarning(rest);
    // A cut-off kernel sentence can end before the word "failed".
    if (!skipped && foldedNothing.test(rest)) return;
    const protection = protectedWarning.exec(rest);
    const excluded = /^Excluded (\S+) /.exec(rest);
    if (skipped) {
      skippedRanges.push(skipped.skip);
      if (rest.startsWith("Range ")) effectiveSkips.push(skipped.skip);
      rest = skipped.rest;
    } else if (protection) {
      const refs = protection[2].split(", ");
      if (protection[1] !== String(refs.length)) return;
      rest = rest.slice(protection[0].length);
      const quote = (noop ? noopAnchor : anchor).exec(rest);
      if (quote) rest = rest.slice(quote[0].length);
      const later = truncated.exec(rest);
      if (later) rest = rest.slice(later[0].length);
      protectedGroups.push({
        refs,
        ...(quote && { anchorRef: quote[1] }),
        ...(later && { laterCount: Number(later[1]) }),
      });
    } else if (excluded && rest.startsWith(mediaDetail, excluded[0].length)) {
      if (!/^[1-9]\d{0,15}$/.test(excluded[1])) return;
      mediaCounts.push(Number(excluded[1]));
      rest = rest.slice(excluded[0].length + mediaDetail.length);
    } else {
      const adjustment = parseAdjustment(rest);
      if (adjustment) {
        if (unsafeWarning.test(adjustment)) return;
        adjustments.push(adjustment);
        rest = rest.slice(adjustment.length);
      } else {
        // Without a closing timestamp, prose may be a continuation or a partial warning.
        if (!result.foldedAt) return;
        const end = rest.indexOf("; ");
        const part = end < 0 ? rest : rest.slice(0, end);
        if (!part.trim() || unsafeWarning.test(part)) return;
        hasOtherWarnings = true;
        rest = rest.slice(part.length);
      }
    }
    if (!rest) break;
    if (!rest.startsWith(separator) || rest.length === separator.length) return;
    rest = rest.slice(separator.length);
  }

  if (noop && body !== emptyWarning && !skippedRanges.length) return;
  const ranges = noop ? skippedRanges.map((skip) => skip.range) : result.ranges;
  if (adjustments.length && !matchAdjustments(ranges, adjustments, effectiveSkips, noop)) return;
  return compressionSchema.safeParse({
    raw: text, ...result, ranges, mediaCounts, hasOtherWarnings,
    ...(adjustments.length > 0 && { adjustments }),
    ...(skippedRanges.length > 0 && { skippedRanges }),
    ...(protectedGroups.length > 0 && { protectedGroups }),
  }).data;
}

const otherNotice = /\[acp(?:-status)?\]|⚠ INVALID_ARGUMENT|❌|^[ \t]*(?:errors?|failed|failure|错误|失败)[:：]/im;
const codeOrQuote = /```|~~~|^[ \t]*>|^[ \t]*[`"'“‘「『]{1,2}[ \t]*$|<(?:pre|code|blockquote)\b|<!--/im;
const exampleLeadIn = /(?:[:：]|\b(?:examples?|samples?|quotes?)(?: output| receipt)?|(?:示例|例如|样例|引用|比如)(?:输出|如下)?)[\s*_`#~.。-]*$/i;

// Require some prose outside indented code and Markdown separators.
const prose = /^ {0,3}(?=\S).*[\p{L}\p{N}]/mu;

function safeLeadIn(text: string): boolean {
  // Leave multiple notices, code samples and possible lazy quote continuations
  // to Paseo. Do not guess where an example ends in streamed Markdown.
  return prose.test(text) && !otherNotice.test(text) && !codeOrQuote.test(text) && !exampleLeadIn.test(text);
}

// Paseo can append a receipt directly to Markdown. Only consider column zero
// of the last nonblank line, before parseCompression trims standalone padding.
export function parseTrailingCompression(text: string): CompressionNotice | undefined {
  const start = text.trimEnd().lastIndexOf("\n") + 1;
  if (!start || !text.startsWith("📦 ", start)) return;
  const receipt = parseCompression(text.slice(start));
  if (!receipt?.foldedAt || receipt.hasOtherWarnings) return;

  const leadingMarkdown = text.slice(0, start);
  if (!safeLeadIn(leadingMarkdown)) return;
  return { ...receipt, leadingMarkdown };
}

// A single line break is only safe after an initial receipt. Inside a reply
// require the usual blank line. Keep all line endings in the original slices.
const beforeMarkdown = /^📦 \[ACP\] Compressed .+(?=\r?\n)/m;
const capacityError = /^(\r?\n)\[System Error\] Selected model is at capacity\. Please try a different model\.\1\1code: serverOverloaded$/;
const possibleExample = /\b(?:examples?|samples?|quotes?|receipts?)\b(?!\.\w)|示例|样例|例如|比如|引用|回执/i;
const possibleWarning = /📦|⚠|^[ \t]*(?:warnings?|warn|警告)[:：]/im;
const diagnostic = /\b(?:diagnostics?|warnings?|warn|errors?|fail(?:ed|ures?)?|invalid_argument|serverOverloaded|skipped range|excluded|last-user anchor|range truncated)\b|诊断|警告|告警|错误|失败/i;

// An ATX heading ends at the line break. In the Markdown that follows, look
// for notice markers and labels, not individual words in ordinary sentences.
const noticeDetail = /\[(?:System Error|warn(?:ing)?|errors?)\]|\b(?:invalid_argument|serverOverloaded|compression failed)\b/i;
const warningLine = /^[ \t]*(?:skipped range|excluded \d+|last-user anchor|range truncated)\b/im;
const noticeLabel = /^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?(?:diagnostics?|warnings?|warn|(?:system )?errors?|failed|failure|examples?|samples?|诊断|告警|警告|错误|失败|示例|样例)[:：]/im;

function hasClosedHeadingSpans(title: string): boolean {
  let codeTicks = 0;
  let bold = false;
  // Inside code, only a backtick run of the opening width is a delimiter.
  for (const [marker] of title.matchAll(/`+|\*\*/g)) {
    if (marker === "**") {
      if (!codeTicks) bold = !bold;
    } else if (!codeTicks) {
      codeTicks = marker.length;
    } else if (marker.length === codeTicks) {
      codeTicks = 0;
    }
  }
  return !codeTicks && !bold;
}

function startsWithAtxHeading(text: string): boolean {
  const title = /^\r?\n#{1,6}[ \t]+(\S.*)/.exec(text)?.[1];
  if (!title || !prose.test(title) || /^[>"'“‘「『]/.test(title)) return false;
  if (possibleExample.test(title) || diagnostic.test(title) || !hasClosedHeadingSpans(title)) return false;
  return !/\r(?!\n)|[\u2028\u2029]/.test(text) && !codeOrQuote.test(text)
    && !noticeDetail.test(text) && !warningLine.test(text) && !noticeLabel.test(text);
}

function startsWithBoldParagraph(text: string): boolean {
  // Accept a final line with or without its newline, or a paragraph break.
  const title = /^\r?\n\*\*([^*\r\n\u2028\u2029]+)\*\*(?=$|\r?\n$|\r?\n\r?\n)/.exec(text)?.[1];
  if (!title || title.trim() !== title || !prose.test(title) || title.endsWith("\\")) return false;
  return !/^[>`"'“‘「『]/.test(title) && !codeOrQuote.test(text)
    && !possibleExample.test(text) && !diagnostic.test(title);
}

const inlineCode = /`[ \t]*[^\s`][^`\r\n]*`/g;
const quotedOrLabeled = /^(?:[>"'“‘「『]|\[[^\]]+\](?!\())/;

function stripBold(line: string): string {
  return line.replace(/\*\*(?=\S)([^*]*[^\s*\\])\*\*/g, "$1");
}

// Code spans are already masked. Allow balanced bold text, including bold
// code, but leave quotes, bracketed labels and partial markers to Paseo.
function safeLine(line: string): boolean {
  const plain = stripBold(line);
  return prose.test(plain) && !plain.includes("*") && !quotedOrLabeled.test(plain) && !hasOpenLink(line);
}

// A streamed link may still be missing its closing bracket or destination.
function hasOpenLink(plain: string): boolean {
  if (!plain.includes("[") && !plain.includes("](")) return false;
  // A closing parenthesis in a path or a later link cannot finish an earlier one.
  let brackets = 0;
  let parens = 0;
  for (let i = 0; i < plain.length; i++) {
    const char = plain[i];
    if (char === "\\") {
      i++;
    } else if (parens) {
      if (char === "(") parens++;
      if (char === ")") parens--;
    } else if (char === "[") {
      brackets++;
    } else if (char === "]") {
      if (brackets) brackets--;
      if (plain[i + 1] === "(") {
        parens = 1;
        i++;
      }
    }
  }
  return brackets > 0 || parens > 0;
}

// An introduction needs content under each heading. Let Paseo handle the
// Markdown layout, including mixed lists, once the section is unambiguous.
function hasCompleteSections(text: string): boolean {
  for (const section of text.split(/\r?\n(?=[ \t]*#)/)) {
    const end = section.indexOf("\n");
    if (end < 0 || !startsWithAtxHeading("\n" + section) || !prose.test(section.slice(end + 1))) return false;
    for (const line of section.split(/\r?\n/)) {
      const plain = line.replace(inlineCode, "code");
      if (plain.includes("`") || !hasClosedHeadingSpans(plain) || hasOpenLink(plain)) return false;
      const item = /^[ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)(.*)/.exec(line)?.[1];
      if (item !== undefined && (!item || noticeLabel.test(item) || warningLine.test(item) || quotedOrLabeled.test(item))) {
        return false;
      }
    }
  }
  return true;
}

const nestedNumbered = /^( {2,5})(\d{1,9})([.)]) {1,4}(\S.*)/;
const nestedBullet = /^( {2,5})([-+*]) {1,4}(\S.*)/;
const embeddedErrorWord = /(?:\berrors?\b|错误)(?![ \t]*(?:\*\*[ \t]*)?(?:[:：—–]|-[ \t]))/gi;

// Inside a structured nested numbered item, keep diagnostic, failure, warning
// and exclusion terms blocked via `diagnostic`, allowing only embedded
// "错误"/"error"/"errors" within an ordinary sentence.
function hasSafeNestedBody(rawBody: string, plainBody: string): boolean {
  if (!diagnostic.test(rawBody)) return true;
  if (noticeDetail.test(rawBody) || /^(?:错误|errors?\b)/i.test(plainBody)) return false;
  const firstError = /\berrors?\b|错误/i.exec(plainBody);
  return Boolean(firstError && /\p{L}/u.test(plainBody.slice(0, firstError.index))
    && !diagnostic.test(rawBody.replace(embeddedErrorWord, " ")));
}

// Without a paragraph break, require a flat run of complete bullet sentences.
function hasList(text: string, raw: string): boolean {
  const [, intro, ...lines] = text.trimEnd().split(/\r?\n/);
  const [, , ...rawLines] = raw.trimEnd().split(/\r?\n/);
  if (!lines[1] || !/\p{L}/u.test(intro) || !safeLine(intro)) return false;
  const bullet = /^[-+*] {1,4}(\S.*)/;
  if (lines[0] !== "") {
    if (diagnostic.test(raw)) return false;
    return lines.every((line, i) => {
      const body = bullet.exec(line)?.[1];
      if (!body || line[0] !== lines[0][0] || !safeLine(body)) return false;
      const plain = stripBold(body).trimEnd();
      return /^[\p{L}\p{N}].*[。！？.!?]$/u.test(plain) && !/^\d+[.)] /.test(plain)
        && /\p{L}/u.test(rawLines[i].replace(inlineCode, ""));
    });
  }
  lines.shift();
  rawLines.shift();
  const unordered = bullet.test(lines[0]);
  if (unordered && !lines[1]) return false;
  if (!unordered && diagnostic.test(raw)) return false;
  // Each active item contributes the column just after its marker and padding.
  // A sibling or ancestor pops deeper columns, at most once per item.
  const childColumns: number[] = [];
  let topLevelBullets = 0;
  let nestedIndent = 0;
  let nestedKind: "" | "ordered" | "unordered" = "";
  let nestedOrder = 0;
  let nestedMarker = "";
  let nestedCount = 0;
  let hasFlatTopLevel = false;
  let groupedMode = false;
  for (const [i, line] of lines.entries()) {
    if (!line) continue;
    const rawLine = rawLines[i];
    if (unordered) {
      const top = bullet.exec(line);
      if (top) {
        if (line[0] !== lines[0][0] || !safeLine(top[1]) || diagnostic.test(rawLine)) {
          return false;
        }
        if (i > 0) {
          if (lines[i - 1] === "") {
            if (lines[i - 2] === "" || !nestedCount || hasFlatTopLevel) return false;
            groupedMode = true;
          } else if (!nestedCount) {
            if (groupedMode) return false;
            hasFlatTopLevel = true;
          }
        }
        topLevelBullets++;
        nestedIndent = /[:：]$/.test(stripBold(top[1]).trimEnd()) ? line.length - top[1].length : 0;
        nestedKind = "";
        nestedOrder = 0;
        nestedMarker = "";
        nestedCount = 0;
        continue;
      }
      const nested = nestedIndent ? nestedNumbered.exec(line) : null;
      if (nested) {
        if (lines[i - 1] === "" || nested[1].length !== nestedIndent) return false;
        if (nestedKind && nestedKind !== "ordered") return false;
        if (nested[2].startsWith("0") || Number(nested[2]) !== nestedOrder + 1) return false;
        if (nestedMarker && nested[3] !== nestedMarker) return false;
        const body = nested[4];
        const rawBody = rawLine.slice(line.length - body.length);
        if (!safeLine(body) || !hasSafeNestedBody(rawBody, stripBold(body))) return false;
        nestedKind = "ordered";
        nestedOrder++;
        nestedMarker = nested[3];
        nestedCount++;
        continue;
      }
      const subBullet = nestedIndent ? nestedBullet.exec(line) : null;
      if (subBullet) {
        if (lines[i - 1] === "" || subBullet[1].length !== nestedIndent) return false;
        if (nestedKind && nestedKind !== "unordered") return false;
        if (hasFlatTopLevel || (nestedMarker && subBullet[2] !== nestedMarker)) return false;
        const body = subBullet[3];
        const rawBody = rawLine.slice(line.length - body.length);
        if (!safeLine(body) || !hasSafeNestedBody(rawBody, stripBold(body))) return false;
        nestedKind = "unordered";
        nestedMarker = subBullet[2];
        nestedCount++;
        groupedMode = true;
        continue;
      }
      // A separate closing sentence must not be a truncated next item.
      return topLevelBullets >= 2 && lines[i - 1] === "" && i === lines.length - 1
        && (!groupedMode || (!hasFlatTopLevel && nestedCount > 0))
        && !/^\d+[.)]/.test(line) && /^[\p{L}\p{N}].*[。！？.!?]$/u.test(line)
        && safeLine(line) && !diagnostic.test(rawLine);
    }

    const item = /^(?:\d{1,9}[.)]| {2,}[-+*]) {1,4}(\S.*)/.exec(line);
    if (!item) {
      // A separate closing sentence must not be a truncated next item.
      return lines[i - 1] === "" && i === lines.length - 1 && !/^\d+[.)]/.test(line)
        && /^[\p{L}\p{N}].*[。！？.!?]$/u.test(line) && safeLine(line);
    }
    if (!safeLine(item[1])) return false;

    const indent = line.search(/\S/);
    if (!indent) {
      childColumns.length = 0;
    } else if (childColumns.length === 1 && indent <= 4) {
      // Preserve the 2–4 space first-level convention for each numbered item.
      childColumns[0] = indent;
    } else {
      while (childColumns.length && childColumns[childColumns.length - 1] > indent) childColumns.pop();
      if (childColumns[childColumns.length - 1] !== indent) return false;
    }
    childColumns.push(line.length - item[1].length);
  }
  return !unordered || (topLevelBullets >= 2 && (!groupedMode || (!hasFlatTopLevel && nestedCount > 0)));
}

function startsWithProseParagraph(text: string): boolean {
  const firstLine = /^\r?\n(.+)/.exec(text)?.[1].trimEnd();
  if (!firstLine) return false;
  // Plain prose needs a complete first line. A code-led sentence may wrap.
  const codeFirst = firstLine.startsWith("`");
  if (!codeFirst && !/^[\p{L}\p{N}]/u.test(firstLine)) return false;
  const introducesBlock = !codeFirst && /[:：]$/.test(firstLine);
  if (!codeFirst && !introducesBlock && !/[。！？.!?]$/.test(firstLine)) return false;
  const heading = introducesBlock && /^\r?\n.+\r?\n\r?\n(?=#)/.exec(text);
  const lead = heading ? firstLine : text;
  if (codeOrQuote.test(lead) || possibleExample.test(lead)) return false;
  if (diagnostic.test(introducesBlock ? firstLine : text)) return false;
  // Only accept unambiguous single-backtick spans.
  if (/``|\\`|\r(?!\n)|[\u2028\u2029]/.test(text)) return false;
  if (!introducesBlock && /^[ \t]/m.test(text)) return false;
  // A code span can fill a list item. Code-led paragraphs need prose outside the spans.
  const outside = lead.replace(inlineCode, introducesBlock ? "code" : " ");
  if (outside.includes("`")) return false;
  if (heading) {
    return /\p{L}/u.test(outside) && safeLine(outside)
      && hasCompleteSections(text.slice(heading[0].length));
  }
  if (introducesBlock) return hasList(outside, text);
  return !codeFirst || /\p{L}{2}/u.test(outside.split(/\r?\n\r?\n/, 1)[0]);
}

export function isCompressionFollowupMarkdown(markdown: string): boolean {
  if (otherNotice.test(markdown) || possibleWarning.test(markdown)) return false;
  return startsWithBoldParagraph(markdown) || startsWithProseParagraph(markdown);
}

export function parseCompressionBeforeMarkdown(text: string): CompressionNotice | undefined {
  const line = beforeMarkdown.exec(text);
  if (!line || !timestamp.test(line[0])) return;
  const prefix = text.slice(0, line.index);
  const leadingMarkdown = /^(?:\r?\n)*$/.test(prefix) ? "" : prefix;
  const end = line.index + line[0].length;
  const trailingMarkdown = text.slice(end);
  const blankLine = /^\r?\n\r?\n/.test(trailingMarkdown);
  // Inside a reply, only take a standalone paragraph with a clear lead-in.
  if (leadingMarkdown && (!blankLine || !/\r?\n\r?\n$/.test(prefix) || !safeLeadIn(prefix)
    || possibleExample.test(prefix) || possibleWarning.test(prefix))) return;

  const receipt = parseCompression(text.slice(leadingMarkdown.length, end));
  if (!receipt?.foldedAt || receipt.hasOtherWarnings) return;
  if (otherNotice.test(trailingMarkdown) || possibleWarning.test(trailingMarkdown)) return;
  if (blankLine) {
    if (!prose.test(trailingMarkdown)) return;
  } else if (!capacityError.test(trailingMarkdown) && !startsWithAtxHeading(trailingMarkdown)) {
    if (receipt.mediaCounts.length || receipt.skippedRanges || receipt.protectedGroups) return;
    if (!startsWithBoldParagraph(trailingMarkdown) && !startsWithProseParagraph(trailingMarkdown)) return;
  }
  return { ...receipt, ...(leadingMarkdown && { leadingMarkdown }), trailingMarkdown };
}
