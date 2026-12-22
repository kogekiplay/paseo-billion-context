import { z } from "zod";

const messageRef = z.string().regex(/^m\d{5,7}$/);
const range = /^(?:m\d{5,7}|b[1-9]\d{0,6})–(?:m\d{5,7}|b[1-9]\d{0,6})$/;
const skippedRange = z.discriminatedUnion("reason", [
  z.object({ range: z.string().regex(range), reason: z.literal("dead"), refs: z.array(messageRef).min(1).max(2) }),
  z.object({ range: z.string().regex(range), reason: z.enum(["overlap", "consumed"]) }),
]);

export const compressionSchema = z.object({
  raw: z.string(),
  leadingMarkdown: z.string().optional(),
  trailingMarkdown: z.string().optional(),
  ranges: z.array(z.string()).min(1),
  blocks: z.int().positive(),
  tokens: z.int().nonnegative(),
  foldedAt: z.string(),
  mediaCounts: z.array(z.int().positive()),
  skippedRanges: z.array(skippedRange).min(1).optional(),
  protectedGroups: z.array(z.object({
    refs: z.array(messageRef).min(1),
    anchorRef: messageRef.optional(),
    laterCount: z.int().positive().optional(),
  })).min(1).optional(),
  hasOtherWarnings: z.boolean(),
}).refine(({ ranges, skippedRanges }) => {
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
const skippedWarning = /^Skipped range \(([mb]\d{1,7})\.\.([mb]\d{1,7})\) — /;
const deadDetail = /^its refs (m\d{5,7}(?:, m\d{5,7})?) are DEAD \(the client rewrote or dropped those messages\); this range can never compress, do not retry it\./;
const skipDetails = [
  ["overlap", "overlaps an earlier range in the batch; the earlier range takes precedence. Keep ranges disjoint."],
  ["consumed", "already compressed (messages consumed by existing block(s)); nothing to compress."],
] as const;
const mediaDetail = "message(s) carrying unrecoverable media (no stored bytes and no re-access handle in the message) "
  + "from compression range — folding would destroy them permanently (billion-context#1188/#2609). "
  + "Ref-based media (remote URL / file id) folds normally since #5620 with its handle recorded in the summary; "
  + "inline images fold normally too and stay restorable via decompress({ imageRef }).";
const protectedWarning = /^Excluded (\S+) protected message\(s\) (m\d{5,7}(?:, m\d{5,7})*) from compression range \(recent\/last-user zone\) — they stay visible outside the new block; do not target them in another compress call\./;
// bili collapses whitespace and takes 40 UTF-16 units without escaping quotes.
// Stop before another warning or a second timestamp, even if it ends in a quote.
const anchor = /^ Last-user anchor \(historical quote, NOT a new user message\): (m\d{5,7}) ".{0,40}?"\.(?=; | Range truncated at that boundary — |\] folded at |$)/;
const truncated = /^ Range truncated at that boundary — ([1-9]\d{0,15}) later message\(s\) \(including replies to the protected message\) stay visible too, so no summary can land above the question it answers \(#3953\)\./;
const unsafeWarning = /[\[\]]|\b(?:errors?|fail(?:ed|ures?)?)\b|失败|❌/i;

function parseSkippedWarning(text: string) {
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
}

export function parseCompression(text: string): CompressionNotice | undefined {
  const line = text.trim().replace(/^---[ \t]*\r?\n/, "").trimStart();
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
  if (/[\r\n\u2028\u2029]/.test(body)) return;

  const mediaCounts: number[] = [];
  const skippedRanges: NonNullable<CompressionNotice["skippedRanges"]> = [];
  const protectedGroups: NonNullable<CompressionNotice["protectedGroups"]> = [];
  let hasOtherWarnings = false;
  let rest = body.slice(1);
  while (rest) {
    const skipped = parseSkippedWarning(rest);
    const protection = protectedWarning.exec(rest);
    const excluded = /^Excluded (\S+) /.exec(rest);
    if (skipped) {
      skippedRanges.push(skipped.skip);
      rest = skipped.rest;
    } else if (protection) {
      const refs = protection[2].split(", ");
      if (protection[1] !== String(refs.length)) return;
      rest = rest.slice(protection[0].length);
      const quote = anchor.exec(rest);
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
      // Without a closing timestamp, arbitrary prose could be a continuation or a partial warning.
      if (!stamp) return;
      const end = rest.indexOf("; ");
      const part = end < 0 ? rest : rest.slice(0, end);
      if (!part.trim() || unsafeWarning.test(part)) return;
      hasOtherWarnings = true;
      rest = rest.slice(part.length);
    }
    if (!rest) break;
    if (!rest.startsWith("; ") || rest.length === 2) return;
    rest = rest.slice(2);
  }

  return compressionSchema.safeParse({
    raw: text, ranges, blocks: Number(match[2]), tokens: Number(match[3]),
    foldedAt, mediaCounts, hasOtherWarnings,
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

function startsWithProseParagraph(text: string): boolean {
  const firstLine = /^\r?\n(.+)/.exec(text)?.[1];
  if (!firstLine) return false;
  // Plain prose needs a complete first line. A code-led sentence may wrap.
  const codeFirst = firstLine.startsWith("`");
  if (!codeFirst && (!/^[\p{L}\p{N}]/u.test(firstLine) || !/[。！？.!?]$/.test(firstLine.trimEnd()))) return false;
  if (codeOrQuote.test(text) || possibleExample.test(text) || diagnostic.test(text)) return false;
  // Only accept unambiguous single-backtick spans on unindented lines.
  if (/^[ \t]|``|\\`|\r(?!\n)|[\u2028\u2029]/m.test(text)) return false;
  if (!text.includes("`")) return true;
  const outside = text.replace(/`[ \t]*[^\s`][^`\r\n]*`/g, " ");
  // All spans must close. Code-led paragraphs also need prose outside the spans.
  return !outside.includes("`") && (!codeFirst || /\p{L}{2}/u.test(outside.split(/\r?\n\r?\n/, 1)[0]));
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
