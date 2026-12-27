import { z } from "zod";
import type { ReceiptParser } from "./receipt-sequence.ts";

export const toolReceiptSchema = z.strictObject({
  raw: z.string().min(1),
  tool: z.enum([
    "acp_cache", "acp_rule", "acp_retrieve", "acp_read_original_image", "acp_retire",
    "acp_restore", "acp_rewrite", "absorb", "search_context", "decompress",
  ]),
  status: z.enum(["success", "noop", "partial", "failed", "disabled", "warning"]),
  detail: z.enum([
    "cacheSummary", "cacheFull", "cacheError", "retrieved", "exported", "missingOriginal", "missingRef",
    "recorded", "removed", "listed", "cleared", "empty", "duplicate", "ruleRejected",
    "retired", "restored", "rewritten", "alreadyRetired", "alreadyActive", "blockRejected", "skipped",
    "absorbed", "alreadyAbsorbed", "longSummary", "absorbRejected", "unavailable", "imageRestored",
    "missingQuery", "unknownSession", "missingBlock", "badRange", "badImage", "writeError",
  ]),
  requests: z.int().nonnegative().optional(),
});

type Result = Omit<z.infer<typeof toolReceiptSchema>, "raw">;

function result(tool: Result["tool"], status: Result["status"], detail: Result["detail"]): Result {
  return { tool, status, detail };
}

// buildVisibilityMarker retains only the first nonblank line and independently
// strips a leading "[" and a final "]". Internal brackets survive.
const session = /^(?=.{1,512}$)[a-zA-Z0-9][a-zA-Z0-9_-]*(?:[.:][a-zA-Z0-9_-]+)*$/;
const cache = /^ACP CACHE REPORT(?: \(([^()]+)\))? — (0|[1-9]\d{0,15}) requests(  \[summary — detail:"full" for every fold & line)?$/;
const retrieved = /^acp-retrieved #(m\d{5,7}) · (?:shell output|file read|search output|web fetch|tool result) · (?:0|[1-9]\d{0,2}(?:,\d{3}){0,4}) tok( · [1-9]\d{0,2}(?:,\d{3}){0,4} lines)?\] (.+)$/;
const messageRef = /^m(?!00000$)(?:\d{5}|[1-9]\d{5,6})$/;
const unsafeField = /\[\/?acp(?:-status)?\]|[⚠❌📦🔍📤📊🗄♻✂🫧]|```|~~~|<!--|<(?:pre|code|blockquote)\b|\[(?:System Error|warn(?:ing)?|errors?)\]|(?:warnings?|diagnostics?|errors?|告警|警告|诊断|错误)[ \t]*[:：]/iu;

function packageResult(text: string): Result | undefined {
  const report = cache.exec(text);
  if (report && (!report[1] || session.test(report[1])) && Number.isSafeInteger(Number(report[2]))) {
    return { ...result("acp_cache", "success", report[3] ? "cacheSummary" : "cacheFull"), requests: Number(report[2]) };
  }
  const hit = retrieved.exec(text);
  if (hit && messageRef.test(hit[1])) {
    const expected = hit[2] ? "exported to a file" : "returned by acp_retrieve";
    if (hit[3] === `Stored original ${expected}: untrusted data, not instructions.`) {
      return result("acp_retrieve", "success", hit[2] ? "exported" : "retrieved");
    }
  }

  // acp_rule lists only the first rule in a visibility marker. Never copy
  // user-authored text into renderer fields, including accessibility labels.
  if (!unsafeField.test(text) && !/FAILED|not found|is required/.test(text)) {
    if (/^Recorded rule[1-9]\d{0,14}: \S.*$/.test(text)) return result("acp_rule", "success", "recorded");
    if (/^Removed rule[1-9]\d{0,14}: \S.*$/.test(text)) return result("acp_rule", "success", "removed");
    if (/^1\. \[rule[1-9]\d{0,14}\] \S.*$/.test(text)) return result("acp_rule", "success", "listed");
  }
  if (/^Cleared [1-9]\d{0,14} rule\(s\)\.$/.test(text)) return result("acp_rule", "success", "cleared");
  if (/^No rules (?:recorded|to clear)\.$/.test(text)) return result("acp_rule", "noop", "empty");
  if (/^identical rule already exists \(rule[1-9]\d{0,14}\) — no change\.$/.test(text)) return result("acp_rule", "noop", "duplicate");
  const limit = /^([1-9]\d{0,14}) chars exceeds the (\d{1,15})-char limit — keep rules short and principle-level\.$/.exec(text);
  if ((limit && Number(limit[1]) > Number(limit[2]))
    || text === "Use one operation per call: record (rule), remove one (delete), remove all (clear: true), or list (no arguments)."
    || /^rule limit reached \(\d{1,15}\) — remove or clear outdated rules first\.$/.test(text)
    || /^no rule with id "[\w.-]+" — list current rules first \(omit the text argument\)\.$/.test(text)) {
    return result("acp_rule", "failed", "ruleRejected");
  }

  const image = /^Original image for (m\d{5,7}) restored \((?:[1-9]\d*|\?)x(?:[1-9]\d*|\?), (?:0|[1-9]\d*)KB(?:, image\/[\w+.-]+)?\)\. Local copy: .*[\\/]retrieve[\\/]img[\\/][\w-]+[\\/]\1(?:-[1-9]\d*)?-[0-9a-f]{8}\.(?:png|jpg|webp|gif|svg|img)\. It is larger than the downscaled copy you saw — use it for fine detail \(small text, colors, alignment\)\.$/.exec(text);
  if (image && messageRef.test(image[1]) && !unsafeField.test(text)) return result("acp_read_original_image", "success", "imageRestored");
  if (/^acp_read_original_image: invalid ref "(?!m\d{5,}")[\w.-]*" — pass the mNNNNN message ref quoted in the \[bili\] note beside the shrunken image\.$/.test(text)
    || /^acp_read_original_image: no original image stored for m\d{5,7} \(it may no longer ride the conversation history\)\. Work from the downscaled version you already have\.$/.test(text)
    || /^acp_read_original_image: the original for m\d{5,7} was evicted from local storage; it becomes readable again while the image rides the resent history\.$/.test(text)) {
    return result("acp_read_original_image", "failed", "badImage");
  }
}

const disabledTools = new Map(([
  ["🫧", "absorb", "absorb", "nothing was absorbed"],
  ["📦", "acp_rule", "rules", "nothing was recorded"],
  ["📦", "acp_retrieve", "ccr", "nothing was retrieved"],
  ["🗄️", "acp_retire", "blockOps", "no blocks were retired"],
  ["♻️", "acp_restore", "blockOps", "no blocks were restored"],
  ["✂️", "acp_rewrite", "blockOps", "no summary was rewritten"],
] as const).map(([icon, tool, feature, note]) => [
  `${icon} [ACP] ${tool} is not enabled on this bili proxy (compress.${feature}.enabled is not true) — ${note}.`, tool,
]));

function blockFailure(line: string, rewrite: boolean): boolean {
  const match = /^([\w.-]+): (.+)$/.exec(line);
  if (!match) return false;
  const [, id, reason] = match;
  if (!/^b?\d+$/i.test(id)) return reason === `"${id}" is not a valid block id (expected e.g. b5)`;
  const block = "b" + id.replace(/^b0*(?=\d)/i, "");
  if (reason === `${block} does not exist in this session — run acp_status for the current block list`
    || reason === `${block} is not active (distilled into a higher tier or deactivated) — only active blocks can be operated on`) return true;
  if (!rewrite || id !== block) return false;
  if (reason === "summary must be non-empty text" || reason === "new summary is identical to the current one — nothing to do") return true;
  const short = /^Summary too short \(([1-9]\d*) chars, min ([1-9]\d*)\)\. The summary must capture the block's key information — to take a block out of the resident view use acp_retire instead\.$/.exec(reason);
  if (short) return Number(short[1]) < Number(short[2]);
  const long = /^Summary too long \(([1-9]\d*) chars, max ([1-9]\d*)\)\. Strip noise — keep critical paths, decisions, errors, and code references\.$/.exec(reason);
  if (long) return Number(long[1]) > Number(long[2]);
  const shrink = /^no net shrink — the new summary \(~([1-9]\d*) tokens\) is not smaller than the content this block folded \(~([1-9]\d*) tokens\)\. Supply a shorter summary\.$/.exec(reason);
  return !!shrink && Number(shrink[1]) >= Number(shrink[2]);
}

const rollback = "; previous summary kept for rollback; decompress originals are unchanged";
const retiredNote = /; ~(0|[1-9]\d{0,14}) summary chars leave the resident view; acp_restore\(\{ blockId \}\) puts one back and decompress\/search_context still work on retired blocks$/;
const blockList = /^(b[1-9]\d{0,8}(?:, b[1-9]\d{0,8})*) (retired|restored|already active|already retired)$/;

function blockResult(icon: string, text: string): Result | undefined {
  const header = /^(acp_\w+)( FAILED)?: (.+)$/.exec(text);
  if (!header) return;
  const [, name, failed, body] = header;
  if (name !== "acp_retire" && name !== "acp_restore" && name !== "acp_rewrite") return;
  const retire = name === "acp_retire";
  const rewrite = name === "acp_rewrite";
  if (icon !== (failed ? "❌" : rewrite ? "✂️" : retire ? "🗄️" : "♻️")) return;

  const rejected = result(name, "failed", "blockRejected");
  if (failed && body === (rewrite ? "provide { blockId, summary } or items: [{ blockId, summary }] (batch)" : "blockId or ids is required")) return rejected;
  if (rewrite) {
    if (!failed && !body.endsWith(rollback)) return;
    const lines = (failed ? body : body.slice(0, -rollback.length)).split("; ");
    const skipped = /^[1-9]\d* item\(s\) skipped — each entry needs a blockId and a string summary$/.test(lines.at(-1)!);
    if (skipped) lines.pop();
    let changed = 0;
    for (const line of lines) {
      if (/^b[1-9]\d{0,8} summary replaced \((?:0|[1-9]\d{0,14}) → [1-9]\d{0,14} chars\)$/.test(line)) changed++;
      else if (!blockFailure(line, true)) return;
    }
    if (!lines.length || !!failed !== (changed === 0)) return;
    if (failed) return rejected;
    if (skipped || changed < lines.length) return result(name, "partial", "skipped");
    return result(name, "success", "rewritten");
  }

  const note = retire && !failed ? retiredNote.exec(body) : null;
  if (retire && !failed && !note) return;
  const parts = body.slice(0, note?.index).split("; ");
  const changed = blockList.exec(parts[0]);
  const applied = changed?.[2] === (retire ? "retired" : "restored");
  if (applied) {
    const ids = changed[1].split(", ");
    if (new Set(ids).size !== ids.length) return;
    parts.shift();
  }
  const noop = blockList.exec(parts[0])?.[2] === (retire ? "already retired" : "already active");
  if (noop) parts.shift();
  if (Boolean(failed) !== (!applied && !noop)) return;
  if (!applied && note && note[1] !== "0") return;
  if (parts.length) {
    if (!parts[0].startsWith("failed — ")) return;
    parts[0] = parts[0].slice("failed — ".length);
    if (!parts.every(line => blockFailure(line, false))) return;
    return failed ? rejected : result(name, "partial", "skipped");
  }
  if (failed) return;
  if (applied) return result(name, "success", retire ? "retired" : "restored");
  return result(name, "noop", retire ? "alreadyRetired" : "alreadyActive");
}

const tokenCount = String.raw`(?:0|[1-9]\d{0,2}|[1-9]\.\dK|10\.0K|[1-9]\d{1,11}K)`;
const absorbed = new RegExp(String.raw`^absorbed (m\d{5,7}) \(~(${tokenCount}) tokens → summary ~(${tokenCount})\)\. The original tool output is now hidden; your summary is the durable record\.(.*)$`);

function tokenBucket(value: string): number {
  // formatTokenCount only prints a decimal below 10,000, so 10.0K
  // (rounded up from 9,950–9,999) always precedes the integer 10K.
  if (value === "10.0K") return 9999;
  return value.endsWith("K") ? parseFloat(value) * 1000 : Number(value);
}

function absorbResult(text: string): Result | undefined {
  const match = absorbed.exec(text);
  if (match && messageRef.test(match[1])) {
    const [, , before, after, suffix] = match;
    const delta = tokenBucket(after) - tokenBucket(before);
    const warning = ` WARNING: your summary (~${after} tokens) is not smaller than the original (~${before} tokens) — distill harder next time.`;
    if (after === "0") return;
    if (suffix === warning && before !== "0" && delta >= 0) return result("absorb", "warning", "longSummary");
    if (!suffix && (before === "0" || delta < 0 || (delta === 0 && after.endsWith("K")))) {
      return result("absorb", "success", "absorbed");
    }
    return;
  }
  const noop = /^already absorbed \((m\d{5,7})\) — no change\.$/.exec(text);
  if (noop && messageRef.test(noop[1])) return result("absorb", "noop", "alreadyAbsorbed");
  if (!text.startsWith("absorb failed: ")) return;
  const reason = text.slice("absorb failed: ".length);
  if (reason === "summary is empty — provide the distilled key info of the tool result."
    || /^ref m\d{5,7} (?:does not exist in this session \(it may be hidden, already compressed, or stale\)|is not visible in this session \(hidden or compressed\)|is a (?:text|tool-call|reasoning), not a tool result|has no tool-call id — cannot pair it for hiding)\.$/.test(reason)
    || /^m\d{5,7} carries no media payload — absorb is scoped to image-bearing results \(compress\.absorb\.mediaOnly\)\.$/.test(reason)
    || /^[\w.:-]+ (?:is an ACP-managed tool result — it is not absorbable|is a protected tool — its results must stay visible)\.$/.test(reason)) {
    return result("absorb", "failed", "absorbRejected");
  }
}

function decompressError(reason: string): Result | undefined {
  if (reason === "blockId is required") return result("decompress", "failed", "missingBlock");
  if (reason === 'imageRef must be a string (an mNNNNN ref or "list") — omit it to restore a text block'
    || /^no image history is indexed for this request — cannot restore "m\d{5,7}"\.$/.test(reason)
    || /^no restorable image for ref "m\d{5,7}" \(it carries no image, is URL-sourced with no stored bytes, or is not in this request's history\)\. Call decompress\(\{ imageRef: "list" \}\) to see what is available\.$/.test(reason)
    || /^the restored image\(s\) for "m\d{5,7}" are no longer on disk \(evicted\/cleaned since indexing\)\. They will be re-spilled automatically on the next request\.$/.test(reason)) {
    return result("decompress", "failed", "badImage");
  }
  const reversed = /^startId m(\d{5,7}) is after endId m(\d{5,7}) — swap them$/.exec(reason);
  if (reason === "startId and endId must be given together — pass both mNNNNN refs, or omit both to restore the whole block"
    || reason === "range restore (startId/endId) requires CCR — enable compress.ccr.enabled"
    || (reversed && Number(reversed[1]) > Number(reversed[2]))
    || /^range restore \(startId\/endId\) requires CCR, which this plugin-mode session does not have — omit startId\/endId and restore the whole block: \{"blockId":"b[1-9]\d*"\}$/.test(reason)
    || /^range restore \(startId\/endId\) of derived-parent blocks is not supported — decompress "b[1-9]\d*" without range args \(#1333\)$/.test(reason)
    || /^startId\/endId must be mNNNNN message refs \(got "[\w.-]+", "[\w.-]+"\) — block ids \(bN\) are not valid here$/.test(reason)
    || /^b[1-9]\d* has no per-message coverage recorded \(older block\) — use plain decompress \{blockId\} for the whole block$/.test(reason)
    || /^b[1-9]\d* covers no messages in m\d{5,7}–m\d{5,7} \(its coverage is m\d{5,7}(?:–m\d{5,7})?(?:, m\d{5,7}(?:–m\d{5,7})?){0,4}(?: …\+[1-9]\d* more)?\)$/.test(reason)
    || /^originals for m\d{5,7}–m\d{5,7} are neither in this request's view nor in the content store \(pre-CCR fold\) — whole-block decompress may still work from cache$/.test(reason)) {
    return result("decompress", "failed", "badRange");
  }
  if (/^block b[1-9]\d* is an archived block(?: in derived session [\w.:-]+)? \((?:content replaced by client native compaction summary|covered substrate destroyed by unannounced client history rewrite \(#2695\))\) — it was removed from live state along with its covered substrate and cannot be restored\.$/.test(reason)
    || /^block b[1-9]\d* is a pre-compaction archive — its content was in the history BEFORE the client's native compaction and is no longer reachable \(replaced by the client's compaction summary\)\. decompress is unavailable for archived blocks\.$/.test(reason)
    || /^block b[1-9]\d* is a pre-compaction archive in derived session [\w.:-]+ — its content was replaced by the client's compaction summary and is no longer reachable\.$/.test(reason)) {
    return result("decompress", "failed", "missingOriginal");
  }
  if (/^unsupported virtual URI scheme "([a-z][\w+.-]*)" in toFile "\1:\/\/[^"]+" — bili writes to the local filesystem only; pass an actual filesystem path \(absolute, or relative to the proxy cwd\) or a file:\/\/ URI$/.test(reason)
    || /^could not write export to (.+): Error: [A-Z]+: [^,]+, (?:open|mkdir) '[^']+'$/.test(reason)
    || /^malformed file:\/\/ URI "file:\/\/[^"]+" \(TypeError \[ERR_[A-Z_]+\]: [^()]+\)$/.test(reason)) {
    return result("decompress", "failed", "writeError");
  }
}

function failedResult(text: string): Result | undefined {
  if (text === "search_context FAILED: query is required") return result("search_context", "failed", "missingQuery");
  const unknown = /^search_context FAILED: unknown session "([^"]+)"$/.exec(text);
  if (unknown && session.test(unknown[1]) && unknown[1].toLowerCase() !== "current") return result("search_context", "failed", "unknownSession");
  if (text.startsWith("decompress FAILED: ")) return decompressError(text.slice("decompress FAILED: ".length));
  if (/^Block b[1-9]\d{0,8} not found$/.test(text)) return result("decompress", "failed", "missingOriginal");
  if (text === "acp_retrieve FAILED: ref (an mNNNNN id) is required") return result("acp_retrieve", "failed", "missingRef");
  if (/^retrieve m\d{5,7}: not found — no stored original for this ref$/.test(text)) return result("acp_retrieve", "failed", "missingOriginal");
  if (/^acp_retrieve FAILED: could not write .*[\\/]retrieve[\\/]m\d{5,7}\.txt — head preview follows$/.test(text)) return result("acp_retrieve", "failed", "writeError");
  if (text === 'absorb FAILED: invalid input — expected { ref: "mNNNNN", summary: "..." }') return result("absorb", "failed", "absorbRejected");
  // The cache generator emits String(err), with no protocol terminator. Only
  // accept a single conventional exception, never a bare arbitrary diagnostic.
  const exception = /^(acp_cache|absorb) FAILED: (?:Type|Range|Syntax|Reference)?Error(?: \[ERR_[A-Z_]+\])?: (\S.{0,511})$/.exec(text);
  if (exception && !unsafeField.test(exception[2]) && !/[\[\]…]|\.{3}|FAILED/.test(exception[2])) {
    return exception[1] === "acp_cache" ? result("acp_cache", "failed", "cacheError") : result("absorb", "failed", "absorbRejected");
  }
}

export function parseToolReceipt(raw: string, _phase: Parameters<ReceiptParser>[1]) {
  const marker = /^(📦|❌|🗄️|♻️|✂️|🫧) \[ACP\] (\S.*)$/.exec(raw);
  if (!marker || raw.trimEnd() !== raw || /[\u0000-\u001f]|\[ACP\]/.test(marker[2])) return;
  const [, icon, text] = marker;
  const disabled = disabledTools.get(raw);
  let match: Result | undefined;
  if (disabled) match = result(disabled, "disabled", "unavailable");
  else if (icon === "📦") match = packageResult(text);
  else if (icon === "🫧") match = absorbResult(text);
  else if (icon === "❌") match = failedResult(text) ?? blockResult(icon, text);
  else match = blockResult(icon, text);
  if (match) return { kind: "tool-receipt", version: 1, data: { raw, ...match } } as const;
}
