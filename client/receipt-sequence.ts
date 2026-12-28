import type { PluginTimelineData, PluginTimelineItem } from "@getpaseo/plugin";
import { hasCredentialHint, parseActivityNotice, parsePendingSearchPrefix } from "./activity-notice.ts";
import {
  isCompressionFollowupMarkdown, parseCompression, parseCompressionBeforeMarkdown, parseTrailingCompression,
  type CompressionNotice,
} from "./compression.ts";
import { parseFailureNotice } from "./failure-notice.ts";
import { parseOverviewNotice } from "./overview-notice.ts";
import { parseSignatureNotice } from "./signature-notice.ts";
import { parseStatusNotice } from "./status-notice.ts";

export const COMPRESSION_NOTICE_KIND = "compression-notice";
export const COMPRESSION_NOTICE_VERSION = 1;
export const STATUS_NOTICE_KIND = "status-notice";
export const STATUS_NOTICE_VERSION = 1;
export const SIGNATURE_NOTICE_KIND = "signature-notice";
export const SIGNATURE_NOTICE_VERSION = 1;
export const ACTIVITY_NOTICE_KIND = "activity-notice";
export const ACTIVITY_NOTICE_VERSION = 1;
export const FAILURE_NOTICE_KIND = "failure-notice";
export const FAILURE_NOTICE_VERSION = 1;
export const OVERVIEW_NOTICE_KIND = "overview-notice";
export const OVERVIEW_NOTICE_VERSION = 1;
export const RECEIPT_MARKDOWN_KIND = "receipt-markdown";

type Phase = "streaming" | "complete";
type BodyPosition = "leading" | "between" | "trailing" | "growing";

// Additional tools only see one complete candidate, never the surrounding
// Markdown. They own validation and must return data for a registered renderer.
export type ReceiptParser = (raw: string, phase: Phase) => {
  kind: string;
  version: number;
  data: { raw: string; [key: string]: PluginTimelineData };
} | undefined;

function parseBuiltIn(text: string, phase: Phase, scope: "whole" | "first" | "next") {
  const whole = scope === "whole";
  const compression = parseCompression(text)
    ?? (whole ? parseTrailingCompression(text) ?? parseCompressionBeforeMarkdown(text) : undefined);
  if (compression) {
    if (!whole && (compression.hasOtherWarnings || (!compression.foldedAt && !compression.noop))) return;
    // Legacy Markdown can end in the beginning of another marker. Let the
    // sequence parser validate that line, including the pending search state.
    const { leadingMarkdown, trailingMarkdown } = compression;
    if (leadingMarkdown && (unsafeMarkdown(leadingMarkdown, "leading") || indented.test(leadingMarkdown)
      || leadingMarkdown.replace(inlineCode, "").includes("`"))) return;
    if (trailingMarkdown && (possibleMarker.test(trailingMarkdown) || isExample(trailingMarkdown))) return;
    return { kind: COMPRESSION_NOTICE_KIND, version: COMPRESSION_NOTICE_VERSION, data: compression } as const;
  }
  const status = parseStatusNotice(text);
  if (status) return { kind: STATUS_NOTICE_KIND, version: STATUS_NOTICE_VERSION, data: status } as const;
  const signature = parseSignatureNotice(text);
  if (signature) return { kind: SIGNATURE_NOTICE_KIND, version: SIGNATURE_NOTICE_VERSION, data: signature } as const;
  const activity = parseActivityNotice(text, phase)
    ?? (phase === "streaming" && scope === "next" ? parsePendingSearchPrefix(text) : undefined);
  if (activity) {
    if ("trailingMarkdown" in activity && activity.trailingMarkdown && possibleMarker.test(activity.trailingMarkdown)) return;
    // In a sequence the disclosure rules are those of a batch, even if two
    // searches have a different kind of receipt between them.
    if (!whole && activity.kind === "search") activity.pendingSearch = true;
    return { kind: ACTIVITY_NOTICE_KIND, version: ACTIVITY_NOTICE_VERSION, data: activity } as const;
  }
  const failure = parseFailureNotice(text);
  if (failure) return { kind: FAILURE_NOTICE_KIND, version: FAILURE_NOTICE_VERSION, data: failure } as const;
  const overview = parseOverviewNotice(text);
  if (overview) return { kind: OVERVIEW_NOTICE_KIND, version: OVERVIEW_NOTICE_VERSION, data: overview } as const;
}

// buildVisibilityMarker emits one line at column zero, except for acp_status.
// A recognizable icon is a dispatch hint only. Every candidate must parse.
const possibleMarker = /^(?:(?:📦|🔍|📤|📊|❌|🗄️|♻️|✂️|🫧)(?: ?$| \[)|\[\/?acp-|\[(?:a|ac|acp)$)/mu;
const statusTitle = "📊 [ACP] acp_status result:";
const statusOpen = "[acp-status]";
const statusClose = "[/acp-status]";
const markerStarts = [
  "📦 [ACP] ", "🔍 [ACP] ", "📤 [ACP] ", "📊 [ACP] ", statusOpen, "❌ [ACP] ", "🗄️ [ACP] ", "♻️ [ACP] ",
  "✂️ [ACP] ", "🫧 [ACP] ", "⚠ INVALID_ARGUMENT (code 400): ", "⚠ request failed (code 400): ",
];
const separator = /^---[ \t]*\r?\n(?:[ \t]*\r?\n)*(?![\s\S])/m;
const paragraphBreak = /^\r?\n[ \t]*\r?\n/;
const sentenceEnd = /(?<!\.)[。！？.!?][”’）)\]*]*$/;
const shortLabel = /^[A-Za-z0-9_-]+(?:[ \t]+[A-Za-z0-9_-]+)?$/;
const unsafeContext = /\[\/?acp(?:-status)?\]|[⚠❌📦🔍📤📊]|~~~|``|\\`|<(?:pre|code|blockquote)\b|<!--|^[ \t]*["'“‘「『]/imu;
const indented = /^\t|^ {4}/m;
const listLine = /^ {0,3}(?:\d+[.)]|[-+*]) +\S/;
const inlineCode = /`[ \t]*[^\s`][^`\r\n]*`/g;
const exampleLabel = /^[ \t#*_~-]*(?:(?:for )?examples?|samples?|quotes?|示例|样例|举例|例如|比如|引用)[ \t*_]*(?:[:：。!！]|\.(?!\w)|of\b|(?<lineEnd>$))/im;
const exampleIntro = /\b(?:examples?|samples?|quotes?) (?:outputs?|receipts?|follows?|below)\b|\b(?:outputs?|receipts?) (?:examples?|samples?)\b|\b(?:here(?:'s| is| are)|this is|the following is|see) (?:an? |the |this )?(?:examples?|samples?|quotes?)\b/i;
const exampleIntroZh = /(?:回执|输出|通知)(?:示例|样例)|(?:示例|样例|引用|举例)(?:输出|回执|(?:的内容)?如下|[:：])|(?:这是|这里是|下面是|以下是|请看)(?:一个)?(?:示例|样例|引用)/;
const diagnostic = /\[(?:System Error|warn(?:ing)?|errors?|unknown)\]|\b(?:invalid_argument|serverOverloaded|sqlite_error|compression failed|skipped range|excluded \d+|last-user anchor|range truncated|unknown diagnostic)\b|\bfailed[.!]?$|^failed to\b|(?:\b(?:errors?|warnings?|warn|diagnostics?|fail(?:ed|ures?))\b|诊断|错误|告警|警告|失败|报错)(?:\*\*)?[ \t]*[:：]/im;

// Look for labels and introductions to a reproduced receipt. Words such as
// “receipts” or “例如” in an ordinary progress report carry no such meaning.
function isExample(markdown: string, growing = false): boolean {
  if (exampleIntro.test(markdown) || exampleIntroZh.test(markdown)) return true;
  const label = exampleLabel.exec(markdown);
  if (!label) return false;
  // The last word of a streaming frame can still become “For example, …”.
  return !growing || label.groups?.lineEnd === undefined || label.index + label[0].length < markdown.length;
}

function unsafeMarkdown(markdown: string, position: BodyPosition): boolean {
  // A quote can include a following marker via lazy paragraph continuation.
  // A separate paragraph after the last quote ends that context.
  if (markdown.trimStart().startsWith(">")) return true;
  if (position === "leading" || position === "between") {
    let quote = -1;
    for (const line of markdown.matchAll(/^[ \t]*>/gm)) quote = line.index;
    if (quote >= 0 && !/\r?\n[ \t]*\r?\n\S/.test(markdown.slice(quote))) return true;
  }
  return possibleMarker.test(markdown) || unsafeContext.test(markdown)
    || isExample(markdown, position === "growing") || diagnostic.test(markdown);
}

function hasIndentedCode(body: string): boolean {
  if (!indented.test(body)) return false;
  let inList = false;
  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (!indented.test(line)) {
      inList = listLine.test(line);
    } else if (!inList || !/^ {4}[-+*] +\S/.test(line)) {
      return true;
    }
  }
  return false;
}

// parseCompression already validated every protected group, including any
// historical anchor. Only warnings, media loss and unsafe skips bar a follow-up.
function allowsCompressionFollowup(notice: CompressionNotice): boolean {
  return Boolean(notice.foldedAt && !notice.noop && !notice.hasOtherWarnings
    && !notice.mediaCounts.length
    && !notice.skippedRanges?.some(skip => skip.reason !== "protected" && skip.reason !== "consumed"));
}

function isBody(
  markdown: string,
  previous: CompressionNotice | undefined,
  position: BodyPosition,
): boolean {
  const trimmed = markdown.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
  // Validate the sentence on its own so a divider cannot mask a quotation.
  // The renderer still receives the entire original Markdown span.
  const compact = position !== "leading" && /^---\r?\n(\S[^\r\n]*)$/.exec(trimmed);
  const body = compact ? compact[1] : trimmed;
  if (!body || /^[ \t]/.test(body) || unsafeMarkdown(body, position)) return false;
  // The receipt is already complete. Keep a partial span in the separate
  // Markdown item so it cannot expose a private query or historical quote.
  if (position === "growing") return true;
  if (compact && !sentenceEnd.test(body)) return false;
  if (body.startsWith("--")) {
    const divider = /^---[ \t]*\r?\n[ \t]*\r?\n/.exec(body);
    if (!divider || /^(?:---|>)/.test(body.slice(divider[0].length).trimStart())) return false;
  }

  // A span that is safe to display after a single legacy card may still
  // introduce an example or open a code span around the *next* candidate.
  const visible = body.replace(inlineCode, "\u0001");
  if (visible.includes("`")) return false;
  // Two validated markers or an explicit paragraph break delimit Markdown
  // without having to infer the end of a sentence from the last line.
  if (!compact && (position === "between" || (paragraphBreak.test(markdown) && !shortLabel.test(visible)))) {
    if (position !== "trailing" && /[:：]$/.test(visible)) return false;
    return /\p{L}/u.test(visible) && !/^[A-Za-z0-9_-]+$/.test(visible);
  }
  if (previous && !previous.noop) {
    // Reuse list, indentation and warning checks for legacy mixed cards
    // occurring inside a longer sequence.
    if (parseCompressionBeforeMarkdown(previous.raw + markdown)) return true;
    if (!allowsCompressionFollowup(previous)) return false;
    // A colon can introduce a separate Markdown paragraph. Keep ambiguous
    // compact lists and incomplete sections with the stricter legacy parser.
    const intro = /^[\p{L}\p{N}][^\r\n]*[:：][ \t]*(?=\r?\n)/u.exec(visible);
    if (intro) {
      if (isCompressionFollowupMarkdown(markdown)) return true;
      const rest = visible.slice(intro[0].length);
      if (/\bdiagnostic\b/i.test(intro[0])) return false;
      if (!paragraphBreak.test(rest) && !/^\r?\n\|[^\r\n]*\|\r?\n\|[ \t:|-]+\|/.test(rest)) return false;
      if (/^(?:[-+*][ \t]|\d+[.)](?![ \t]))/m.test(rest) || /\n#{1,6}[ \t]+[^\r\n]+$/.test(rest)) return false;
    }
  }
  if (hasIndentedCode(body)) return false;
  if (body.startsWith("`") && !/\p{L}/u.test(visible.split(/\r?\n/, 1)[0])) return false;
  if ((visible.match(/\*\*/g)?.length ?? 0) % 2) return false;
  if (/\]\([^)\r\n]*$/m.test(visible)) return false;
  if (/^#+(?![# \t])|^#+[ \t]*$|^#{7}|^(?:[-*+]|\d+[.)])[ \t]*$/m.test(visible)) return false;
  if (!/\p{L}/u.test(visible) || /[:：]$/.test(visible)) return false;
  const last = visible.slice(visible.lastIndexOf("\n") + 1);
  return /^(?:#{1,6}[ \t]+|[-*+] +|\d+[.)] +|\|.*\||\*\*.+\*\*$)/.test(last)
    || sentenceEnd.test(last);
}

function allowsGrowingFollowup(notice: CompressionNotice | undefined, tail: string): boolean {
  if (!notice || !allowsCompressionFollowup(notice)) return false;
  if (!notice.protectedGroups) return Boolean(notice.skippedRanges?.some(skip => skip.reason === "consumed"));
  // A new block after a separate closing sentence needs full validation.
  const closing = /\r?\n[ \t]*\r?\n(\p{L}[^\r\n]*)\r?\n[ \t]*\r?\n/u.exec(tail);
  if (closing && sentenceEnd.test(closing[1].trimEnd())) return false;
  // Keep headings and quotations strict while the report grows.
  return !tail.trimStart().startsWith("#") && !/^[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)?>/m.test(tail);
}

function markdownItem(markdown: string): PluginTimelineItem {
  return { type: "plugin", kind: RECEIPT_MARKDOWN_KIND, version: 1, data: { markdown } };
}

function statusEnd(text: string, start: number, line: string, phase: Phase): number | "pending" | undefined {
  let open = start;
  if (line === statusTitle) {
    const afterTitle = start + line.length;
    const newline = /^\r?\n/.exec(text.slice(afterTitle));
    if (!newline) return "pending";
    open = afterTitle + newline[0].length;
    if (!text.startsWith(statusOpen, open)) {
      if (statusOpen.startsWith(text.slice(open))) return "pending";
      return;
    }
  }
  const content = open + statusOpen.length;
  const close = text.indexOf("\n" + statusClose, content);
  if (close === -1) {
    if (!/\[ACP\]|\[acp-status\]/.test(text.slice(content))) return "pending";
    return;
  }
  const end = close + 1 + statusClose.length;
  if (end === text.length || /^\r?\n/.test(text.slice(end))
    || (phase === "streaming" && text.slice(end) === "\r")) return end;
}

export function parseAcpNoticeItems(
  text: string,
  phase: Phase,
  parseExtra?: ReceiptParser,
): PluginTimelineItem[] | undefined {
  if (!text.includes("[ACP]") && !text.includes(statusOpen) && !text.includes("⚠ ")) return;
  if (/\r(?!\n)|[\u2028\u2029]/.test(phase === "streaming" && text.endsWith("\r") ? text.slice(0, -1) : text)) return;
  if (/^[ \t]+(?:\S+ \[ACP\]|\[acp-status\]|⚠ )/m.test(text)) return;

  // Whole-message parsers own legacy cards, including search batches and
  // previously supported leading/trailing Markdown on a single card.
  const exact = parseBuiltIn(text, phase, "whole");
  if (exact) return [{ type: "plugin", ...exact }];

  const items: PluginTimelineItem[] = [];
  let cursor = 0;
  let previous: CompressionNotice | undefined;
  let privateSearch = false;
  let lastRaw: { raw: string } | undefined;
  let unverified = text.length;

  // Each receipt and intervening span is visited once. Never try progressively
  // larger prefixes or recursively transform the remainder of a message.
  for (const match of text.matchAll(/^[^\r\n]+/gm)) {
    const start = match.index;
    if (start < cursor) continue;
    const line = match[0];
    let end = start + line.length;
    const growing = phase === "streaming" && end === text.length;
    const pendingSearch = growing && line.startsWith("🔍");
    const keepPrefix = privateSearch && phase === "streaming";
    // A growing non-search header stays visible as Markdown until it parses.
    // Never include a partial search query in that visible tail.
    if (keepPrefix && growing && !pendingSearch && markerStarts.some(prefix => prefix.startsWith(line))) {
      unverified = start;
      break;
    }
    if (!pendingSearch && !markerStarts.some(prefix => line.startsWith(prefix))) continue;

    if (line === statusTitle || line === statusOpen) {
      const boundary = statusEnd(text, start, line, phase);
      if (boundary === "pending" && keepPrefix) {
        unverified = start;
        break;
      }
      if (typeof boundary !== "number") return;
      end = boundary;
    }
    const raw = text.slice(start, end);
    const itemPhase = end === text.length ? phase : "complete";
    const clean = pendingSearch || line.trimEnd() === line;
    const builtIn = clean ? parseBuiltIn(raw, itemPhase, cursor ? "next" : "first") : undefined;
    const receipt = builtIn ?? (clean ? parseExtra?.(raw, itemPhase) : undefined);
    if (!receipt) {
      if (keepPrefix && growing && !pendingSearch) {
        unverified = start;
        break;
      }
      return;
    }

    if (builtIn?.kind === ACTIVITY_NOTICE_KIND) {
      const activity = builtIn.data;
      if (activity.kind === "search-miss" || (activity.kind === "search"
        && (activity.historical || hasCredentialHint(activity.query)))) privateSearch = true;
    }
    const gap = text.slice(cursor, start);
    const separatorStart = separator.exec(gap)?.index ?? gap.length;
    const body = gap.slice(0, separatorStart);
    const hasBody = Boolean(body.trim());
    if (hasBody) {
      if (!isBody(body, previous, cursor ? "between" : "leading")) return;
      items.push(markdownItem(body));
    }
    const data = { ...receipt.data, raw: (hasBody ? gap.slice(separatorStart) : gap) + raw };
    items.push({ type: "plugin", kind: receipt.kind, version: receipt.version, data });
    previous = builtIn?.kind === COMPRESSION_NOTICE_KIND ? builtIn.data : undefined;
    lastRaw = data;
    cursor = end;
  }
  if (!lastRaw) return;
  const tail = text.slice(cursor, unverified);
  const hasTail = Boolean(tail.trim());
  const growing = phase === "streaming" && (privateSearch || allowsGrowingFollowup(previous, tail));
  if (hasTail && !isBody(tail, previous, growing ? "growing" : "trailing")) return;
  if (unverified < text.length || hasTail) {
    items.push(markdownItem(text.slice(cursor)));
  } else {
    lastRaw.raw += tail;
  }
  return items;
}
