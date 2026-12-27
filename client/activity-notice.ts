import { z } from "zod";
import { parseProtectedMass } from "./status-notice.ts";

const blockId = z.string().regex(/^b[1-9]\d{0,8}$/);
const tokens = z.string().regex(/^(?:0|[1-9]\d{0,2}|[1-9]\d{0,12}\.\dK)$/);
const count = z.int().positive();
const block = z.object({
  id: blockId,
  tier: z.string().regex(/^T[123]$/),
  retired: z.literal(true).optional(),
  original: tokens,
  summary: tokens,
  count,
  age: z.int().nonnegative(),
  generation: z.string().regex(/^(?:young|old)?$/),
  nested: z.array(blockId),
  topic: z.string().min(1),
});
const blockFields = {
  raw: z.string(),
  surface: z.string().optional(),
  protectedMass: z.strictObject({
    total: z.string().regex(/^~(?:[5-9](?:\.[1-9])?|[1-9]\d{1,11})K$/),
    hard: z.int().nonnegative(),
    zone: z.int().nonnegative(),
  }).optional(),
};

const historical = z.literal(true).optional();
const searchCounts = {
  count,
  originals: z.boolean(),
  historical,
};
const searchMiss = z.object({
  kind: z.literal("search-miss"),
  ...searchCounts,
});
const searchEmpty = z.object({ kind: z.literal("search-empty"), historical });
// Existing v1 hit entries have no discriminator. Keep them query-free in batches.
const searchBatchEntry = z.union([
  z.object({ kind: z.literal("search").optional(), ...searchCounts }),
  searchMiss,
  searchEmpty,
]);
const searchFields = {
  raw: z.string(),
  trailingMarkdown: z.string().optional(),
  pendingSearch: z.literal(true).optional(),
};

export const activityNoticeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("blocks"),
    ...blockFields,
    total: count,
    original: tokens,
    summary: tokens,
    rows: z.array(block),
    tiers: z.string().optional(),
  }).refine(({ rows, total, raw }) => rows.length > 0 || raw.split(/\r?\n/).includes(`0 of ${total} shown.`)),
  z.object({ kind: z.literal("blocks-empty"), ...blockFields }),
  z.object({
    kind: z.literal("search"),
    ...searchFields,
    ...searchCounts,
    query: z.string().min(1),
  }),
  searchMiss.extend(searchFields),
  searchEmpty.extend(searchFields),
  z.object({ kind: z.literal("search-pending"), raw: z.string() }),
  z.object({
    kind: z.literal("search-batch"),
    raw: z.string(),
    trailingMarkdown: z.string().optional(),
    entries: z.array(searchBatchEntry).min(2),
  }),
  z.object({
    kind: z.literal("expand"),
    raw: z.string(),
    id: blockId,
    count: z.int().nonnegative(),
    full: z.boolean(),
    range: z.string().regex(/^[mM]0*[1-9]\d{0,6}–[mM]0*[1-9]\d{0,6}$/).optional(),
    derived: z.literal(true).optional(),
  }),
  z.object({
    kind: z.literal("expand-images"),
    raw: z.string(),
    count: z.int().nonnegative(),
    ref: z.string().regex(/^m(?!00000$)(?:\d{5}|[1-9]\d{5,6})$/).optional(),
  }).refine((data) => data.ref ? data.count > 0 : data.count <= 50),
]);

export type ActivityNotice = z.infer<typeof activityNoticeSchema>;

const title = "📊 [ACP] acp_status result:";
const surfaceLine = /^ACTIVE SURFACE: (.+)$/;
const pack = /^pack=[\w.-]+(?: v[\w.-]+)?$/;
const host = /^host=[\w.-]+(?: \d+\.\d+\.\d+(?:[-+][\w.-]+)?(?: \([\w.-]+\))?)?$/;
const header = /^COMPRESSED — ([1-9]\d{0,15}) blocks \| (\S+) original → (\S+) summary$/;
const emptyBlocksHeader = "COMPRESSED — 0 blocks | 0 original → 0 summary";
const tierUsage = /^Tier usage: (.+)$/;
const tierPart = /^(T[123]): (\S+) \(([1-9]\d{0,15}) blocks\)$/;
const row = /^  (\S+) \((T[123])(, retired)?\)  ([\d.K]+)→([\d.K]+)  ([1-9]\d{0,15}) msgs(?:  age=(0|[1-9]\d{0,15}) (young|old))?(?: nested=\[(b[1-9]\d{0,8}(?:,b[1-9]\d{0,8})*)\])?$/;
const topicLine = /^    "(.+)"$/;

// Tier counts describe all blocks, including any omitted by the display limit.
function validTiers(tiers: string, total: number, rows: z.infer<typeof block>[]): boolean {
  const parts = tiers.split(" | ", 4);
  if (parts.length < 2 || parts.length > 3) return false;
  let previous = "";
  let sum = 0;
  const remaining = new Map<string, number>();
  for (const part of parts) {
    const match = tierPart.exec(part);
    if (!match || match[1] <= previous || !tokens.safeParse(match[2]).success) return false;
    previous = match[1];
    remaining.set(match[1], Number(match[3]));
    sum += Number(match[3]);
  }
  if (sum !== total) return false;
  for (const { tier } of rows) {
    const left = remaining.get(tier);
    if (!left) return false;
    remaining.set(tier, left - 1);
  }
  return true;
}

function parseBlocks(raw: string, body: string): ActivityNotice | undefined {
  const lines = body.split(/\r?\n/);
  let i = lines[0] === title ? 1 : 0;
  if (lines[i++] !== "[acp-status]" || lines.pop() !== "[/acp-status]") return;

  const surface = surfaceLine.exec(lines[i])?.[1];
  if (surface) {
    const parts = surface.split(" | ", 3);
    if (pack.test(parts[0])) parts.shift();
    if (parts.length > 1 || (parts.length === 1 && !host.test(parts[0]))) return;
    i++;
    if (lines[i++] !== "") return;
  }
  const protectedMass = parseProtectedMass(lines.at(-1) ?? "");
  if (protectedMass) {
    lines.pop();
    if (lines.pop() !== "") return;
  }
  const fields = { raw, ...(surface && { surface }), ...(protectedMass && { protectedMass }) };
  if (lines[i] === emptyBlocksHeader) {
    i++;
    // The empty ledger ends in a newline. Appending the mass line makes
    // that newline internal, so buildVisibilityMarker's trim preserves it.
    if (protectedMass && lines[i++] !== "") return;
    if (i !== lines.length) return;
    return activityNoticeSchema.safeParse({ kind: "blocks-empty", ...fields }).data;
  }
  const match = header.exec(lines[i++]);
  if (!match) return;
  const total = Number(match[1]);
  const tiers = tierUsage.exec(lines[i])?.[1];
  if (tiers) i++;
  if (lines[i++] !== "") return;

  const rows: z.infer<typeof block>[] = [];
  const ids = new Set<string>();
  while (i < lines.length && lines[i] !== "") {
    const entry = row.exec(lines[i++]);
    const topic = topicLine.exec(lines[i++])?.[1];
    if (!entry || !topic?.trim()) return;
    const [, id, tier, retired, original, summary, size, age = "0", generation = "", children] = entry;
    const nested = children ? children.split(",") : [];
    // Consumed children are inactive and cannot occur in another row.
    for (const blockId of [id, ...nested]) {
      if (ids.has(blockId)) return;
      ids.add(blockId);
    }
    rows.push({
      id, tier, ...(retired && { retired: true as const }), original, summary,
      count: Number(size), age: Number(age), generation, nested, topic,
    });
  }
  // Keep age-less legacy rows, but current reports always print age and generation.
  const current = Boolean(protectedMass) || rows.some(row => row.retired);
  if (current && rows.some(row => !row.generation)) return;
  // A zero display limit still emits an explicit "0 of N shown." footer.
  if (rows.length < total) {
    if (lines[i++] !== "" || lines[i++] !== `${rows.length} of ${total} shown.`) return;
  }
  if (rows.length > total || i !== lines.length) return;
  if (tiers && !validTiers(tiers, total, rows)) return;
  if (current && !tiers && rows.some(row => row.tier !== rows[0].tier)) return;
  return activityNoticeSchema.safeParse({
    kind: "blocks", ...fields, total, original: match[2], summary: match[3], rows, ...(tiers && { tiers }),
  }).data;
}

const leadingPrefix = /^(?:[ \t]*\r?\n)*(?:---(?:[ \t]*\r?\n)+)?/;
const headerSeparator = /^\r?\n(?:[ \t]*\r?\n)*/;
const trailingWhitespaceOnly = /^(?:\r?\n[ \t]*)*$/;
const trailingWhitespaceOnlyStreaming = /^(?:\r?\n[ \t]*)*\r?$/;
const foundHead = "🔍 [ACP] Found ";
const originalsHead = '🔍 [ACP] Found 0 summary block(s) for "';
const missHead = '🔍 [ACP] No blocks matched "';
const emptyHead = "🔍 [ACP] No compressed blocks exist yet";
const sessionStart = " in session ";
const sessionToken = /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:[.:][a-zA-Z0-9_-]+)*/;
const missScope = ". Scope = compressed topics/summaries (active + folded-away)";
const missEnd = " — NOT visible messages or other sessions; absence here ≠ never-discussed.";
const summaryScope = missScope + missEnd;
const originalsScope = missScope + " + the folded original text" + missEnd;
const expand = /^📤 \[ACP\] Block (\S+) content — (0|[1-9]\d{0,15}) item\(s\)(, full)?(?: · read-only from derived session (\S+) \(#1333\))?$/;
const restore = /^📤 \[ACP\] decompress (\S+) (\S+): restored ([1-9]\d{0,15}) item\(s\) — full content follows$/;
const rangeContent = /^📤 \[ACP\] Block (\S+) content — (\S+) — ([1-9]\d{0,15}) item\(s\)$/;
const noImages = "📤 [ACP] No restorable images right now — this request carries no indexed historical images (the client must resend history bytes for them to be indexed).";
const listImages = /^📤 \[ACP\] Restorable images \((0|[1-9]\d?)\):$/;
const restoreImages = /^📤 \[ACP\] Restored ([1-9]\d{0,15}) image\(s\) for (m\d{5,7}):$/;

const credentialHint = /password|passwd|passphrase|secret(?!ary)|credential|(?:api|access|secret|private|signing|ssh|auth|master|client)[-_.\s]*(?:key|token)|(?:refresh|session|bearer|oauth|id)[-_.\s]*token|(?:^|[^a-z0-9])(?:bearer|jwt)(?:[^a-z0-9]|$)|(?:^|[^a-z0-9])(?:sk|ghp|gho|ghu|ghs|glpat|xox[baprs]|akia)[-_][a-z0-9_-]{4,}|密码|口令|密钥|私钥|令牌|凭据|凭证/i;
const inlineCode = /`[ \t]*[^\s`][^`\r\n]*`/g;
const otherNotice = /\[acp(?:-status)?\]|[⚠❌📦🔍📤📊]|\[(?:System Error|warn(?:ing)?|errors?)\]|\b(?:invalid_argument|serverOverloaded|sqlite_error|compression failed|skipped range|excluded \d+|last-user anchor|range truncated)\b/iu;
const diagnosticLine = /^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?(?:(?:(?:system )?errors?|warnings?|warn|diagnostics?|fail(?:ed|ures?)|诊断|告警|警告|报错|错误|失败)(?:\*\*)?[ \t]*[:：]|failed to\b|(?:[a-z0-9_-]+[ \t]+){1,2}failed[.!]?[ \t]*$)/im;
const exampleText = /\b(?:examples?|samples?|quotes?|receipts?)\b(?!\.\w)|示例|样例|例如|比如|举例|引用|回执/i;
const codeOrQuote = /\r(?!\n)|[\u0001\u2028\u2029]|```|~~~|``|\\`|^(?: {4}|\t)|^[ \t]*>|^[ \t]*[`"'“‘「『]{1,2}[ \t]*$|<(?:pre|code|blockquote)\b|<!--/imu;
const quotedOrLabeled = /^(?:[>"'“‘「『]|\[[^\]]+\](?!\())/;
const blankBreak = /^\r?\n(?:[ \t]*\r?\n)+/;
const isolatedAsciiWord = /^[A-Za-z0-9_-]+(?:\r?\n)*$/;
const completeSentence = /[\p{L}\p{N}\u0001\])）】」』》”’][。！？]|(?<!\.)[\p{L}\p{N}\u0001\])”’][.!?](?:$|[ \t]+\S)/u;

export function hasCredentialHint(query: string): boolean {
  return credentialHint.test(query)
    || /(?:^|[^a-z0-9])(?:token|pwd|cookie|authorization)["']?\s*[:=]/i.test(query);
}

type SearchHeader = { entry: z.infer<typeof searchBatchEntry>; query?: string };
type Incomplete = "pending" | undefined;

// Complete and streaming frames use the same grammar. Only a proper prefix
// may return "pending", and only on the last, still-growing line.
function readCount(text: string, suffix: string): { count: number; rest: string } | Incomplete {
  if (!text) return "pending";
  const digits = /^[1-9]\d{0,15}/.exec(text)?.[0];
  if (!digits || !Number.isSafeInteger(Number(digits))) return;
  const after = text.slice(digits.length);
  if (!after.startsWith(suffix)) return suffix.startsWith(after) ? "pending" : undefined;
  return { count: Number(digits), rest: after.slice(suffix.length) };
}

function readSession(text: string, endsWithColon = false): { rest: string; historical?: true } | Incomplete {
  if (sessionStart.startsWith(text)) return "pending";
  if (!text.startsWith(sessionStart)) return { rest: text };
  const value = text.slice(sessionStart.length);
  const id = sessionToken.exec(value)?.[0];
  if (!id || id.length > 512) return;
  const rest = value.slice(id.length);
  if (!rest || rest === "." || (rest === ":" && !endsWithColon)) return "pending";
  if (id.toLowerCase() === "current") return;
  return { rest, historical: true };
}

function parseSearchMiss(query: string, tail: string): SearchHeader | Incomplete {
  const among = " among ";
  if (!tail.startsWith(among)) return among.startsWith(tail) ? "pending" : undefined;
  const counted = readCount(tail.slice(among.length), " block(s)");
  if (!counted || counted === "pending") return counted;
  const session = readSession(counted.rest);
  if (!session || session === "pending") return session;
  const { rest, ...scope } = session;
  const originals = rest === originalsScope;
  if (!originals && rest !== summaryScope) {
    return summaryScope.startsWith(rest) || originalsScope.startsWith(rest) ? "pending" : undefined;
  }
  return { query, entry: { kind: "search-miss", count: counted.count, originals, ...scope } };
}

function parseSearchHit(query: string, tail: string, hits: number): SearchHeader | Incomplete {
  const session = readSession(tail, hits > 0);
  if (!session || session === "pending") return session;
  const { rest, ...scope } = session;
  if (hits) {
    if (rest === ":") return { query, entry: { count: hits, originals: false, ...scope } };
    return;
  }
  const but = " — but ";
  if (!rest.startsWith(but)) return but.startsWith(rest) ? "pending" : undefined;
  const folded = readCount(rest.slice(but.length), " folded original(s) match:");
  if (!folded || folded === "pending") return folded;
  if (!folded.rest) return { query, entry: { count: folded.count, originals: true, ...scope } };
}

function parseSearchHeader(line: string, growing: boolean): SearchHeader | Incomplete {
  if (!line || /[\r\n\u2028\u2029]/.test(line)) return;
  if ([foundHead, originalsHead, missHead, emptyHead].some((head) => head.startsWith(line))) return "pending";
  if (line.startsWith(emptyHead)) {
    const session = readSession(line.slice(emptyHead.length));
    if (!session || session === "pending") return session;
    const { rest, ...scope } = session;
    const ending = " — nothing to search.";
    if (rest === ending) return { entry: { kind: "search-empty", ...scope } };
    return ending.startsWith(rest) ? "pending" : undefined;
  }

  let value: string;
  let hits = 0;
  const miss = line.startsWith(missHead);
  if (miss) {
    value = line.slice(missHead.length);
  } else if (line.startsWith(originalsHead)) {
    value = line.slice(originalsHead.length);
  } else if (line.startsWith(foundHead)) {
    const counted = readCount(line.slice(foundHead.length), ' block(s) for "');
    if (!counted || counted === "pending") return counted;
    value = counted.rest;
    hits = counted.count;
  } else {
    return;
  }

  // The generator interpolates quotes literally. Match from the right so
  // quoted terms and punctuation survive, without absorbing adjacent notices.
  if (/(?:🔍|📤|📦|⚠|❌|📊|🗄️|♻️|✂️|🫧) \[ACP\]/u.test(value)) return;
  const lastQuote = value.lastIndexOf('"');
  if (lastQuote === -1) return "pending";
  const query = value.slice(0, lastQuote);
  const tail = value.slice(lastQuote + 1);
  // A quoted JSON key has the very same quote-colon ending as a hit.
  // Don't announce it while that key is still arriving inside the query.
  const quotedTerm = /(?:^|[\s=({[,:])"[^"]+$/.test(query);
  if (hits && tail === ":" && quotedTerm && (growing || /[{,]\s*"[^"]+$/.test(query))) return "pending";
  if (query.trim()) {
    const parsed = miss ? parseSearchMiss(query, tail) : parseSearchHit(query, tail, hits);
    if (parsed) return parsed;
  }
  // A still-open inner quote can contain further prose. Once a protocol
  // suffix starts, a broken count, scope or delimiter must fall back.
  if (/^ (?:among\b|in (?:session|other)\b|across\b|\(session\b|— but\b)/.test(tail)) return;
  if (query && !query.trim()) return;
  if (tail.startsWith(":") && !quotedTerm) return;
  if (query.includes('"')) return "pending";
  if (!query || /^\S/.test(tail) || /[\s=({[:]/.test(query.slice(-1))) return "pending";
}

// Composition may already have identified a previous receipt when only
// part of the next search marker has arrived. Never consume its separator.
export function parsePendingSearchPrefix(
  line: string,
): Extract<ActivityNotice, { kind: "search-pending" }> | undefined {
  if (parseSearchHeader(line, true) === "pending") return { kind: "search-pending", raw: line };
}

function parseSearchSequence(
  text: string,
  startOffset: number,
  phase: "streaming" | "complete",
): ActivityNotice | undefined {
  const streaming = phase === "streaming";
  const headers: SearchHeader[] = [];
  let offset = startOffset;
  let end = startOffset;
  let pending = false;
  while (offset < text.length) {
    const newline = text.indexOf("\n", offset);
    const lineEnd = newline === -1 ? text.length : newline;
    const hasCr = text[lineEnd - 1] === "\r" && (newline !== -1 || streaming);
    const line = text.slice(offset, hasCr ? lineEnd - 1 : lineEnd);
    const growing = streaming && newline === -1 && !hasCr;
    const header = parseSearchHeader(line, growing);
    if (!header) break;
    if (header === "pending") {
      if (!growing) return;
      if (!headers.length) {
        // Wait for a distinctive marker before claiming the first line.
        if (!line.startsWith("🔍 [ACP] F") && !line.startsWith("🔍 [ACP] No b")
          && !line.startsWith(emptyHead + sessionStart)) return;
        return { kind: "search-pending", raw: text };
      }
      pending = true;
      break;
    }
    headers.push(header);
    end = offset + line.length;
    const separator = headerSeparator.exec(text.slice(end));
    if (!separator) break;
    offset = end + separator[0].length;
  }
  if (!headers.length) return;

  const after = text.slice(end);
  const whitespace = streaming ? trailingWhitespaceOnlyStreaming : trailingWhitespaceOnly;
  let raw = text;
  let trailingMarkdown: string | undefined;
  if (!pending && !whitespace.test(after)) {
    const sensitive = headers.some(({ query, entry }) =>
      (query && hasCredentialHint(query)) || (streaming && (entry.historical || entry.kind === "search-miss"))
    );
    if (!isValidSearchTrailingMarkdown(after, { sensitive, streaming })) return;
    raw = text.slice(0, end);
    trailingMarkdown = after;
  }
  const fields = trailingMarkdown ? { raw, trailingMarkdown } : { raw };
  if (headers.length > 1) {
    return { kind: "search-batch", ...fields, entries: headers.map(({ entry }) => entry) };
  }
  const { entry, query } = headers[0];
  const single = { ...fields, ...(pending && { pendingSearch: true as const }) };
  if (entry.kind === "search-empty" || entry.kind === "search-miss") return { ...single, ...entry };
  if (query) return { kind: "search", ...single, ...entry, query };
}

function stripBold(line: string): string {
  return line.replace(/\*\*(?=\S)([^*]*[^\s*\\])\*\*/g, "$1");
}

function hasProseBeforeOpenTick(text: string): boolean {
  return /\p{L}/u.test(text.replace(inlineCode, " ").split("`", 1)[0]);
}

function isValidSearchTrailingMarkdown(
  trailingMarkdown: string,
  { sensitive, streaming }: { sensitive: boolean; streaming: boolean },
): boolean {
  const checkText = streaming && trailingMarkdown.endsWith("\r") && !trailingMarkdown.endsWith("\r\r")
    ? trailingMarkdown.slice(0, -1)
    : trailingMarkdown;
  if (
    otherNotice.test(checkText)
    || diagnosticLine.test(checkText)
    || exampleText.test(checkText)
    || codeOrQuote.test(checkText)
  ) return false;

  const blank = blankBreak.exec(checkText);
  if (blank) {
    const content = checkText.slice(blank[0].length);
    if (!content || /^[ \t]/.test(content) || quotedOrLabeled.test(content)) return false;
    if (!sensitive && isolatedAsciiWord.test(content)) return false;
    return hasProseBeforeOpenTick(content);
  }

  const firstLine = /^\r?\n(.+)/.exec(checkText)?.[1].trimEnd();
  if (!firstLine || /^[ \t]/.test(firstLine) || quotedOrLabeled.test(firstLine)) return false;
  if (sensitive) {
    if (!streaming && isolatedAsciiWord.test(firstLine)) return false;
    return hasProseBeforeOpenTick(firstLine);
  }

  const plain = stripBold(firstLine.replace(inlineCode, "\u0001"));
  if (!/^(?:[\p{L}\p{N}]|\u0001)/u.test(plain) || /^\d+[.)][ \t]/.test(plain) || quotedOrLabeled.test(plain)) {
    return false;
  }
  const sentence = completeSentence.exec(plain);
  if (sentence) {
    const completed = plain.slice(0, sentence.index + sentence[0].length);
    return !/[`*]/.test(completed) && /\p{L}/u.test(completed);
  }
  if (!streaming || !firstLine.includes("`") || !/^\p{L}/u.test(plain) || plain.includes("*")) return false;
  return /\p{L}/u.test(plain.split(/[\u0001`]/, 1)[0]);
}

export function parseActivityNotice(
  text: string,
  phase: "streaming" | "complete" = "complete",
): ActivityNotice | undefined {
  if (!text.includes("[ACP]") && !text.includes("[acp-status]")) return;
  // Only strip blank lines and one separator. Keep indented code examples intact.
  const prefix = leadingPrefix.exec(text)?.[0] ?? "";
  const rest = text.slice(prefix.length);
  const body = rest.trimEnd();
  if (body.startsWith(title) || body.startsWith("[acp-status]")) return parseBlocks(text, body);

  if (rest.startsWith("🔍 [ACP]")) return parseSearchSequence(text, prefix.length, phase);
  if (!rest.startsWith("📤 [ACP]") || /[\u2028\u2029]/.test(rest)) return;
  const whitespace = phase === "streaming" ? trailingWhitespaceOnlyStreaming : trailingWhitespaceOnly;
  if (!whitespace.test(rest.slice(body.length))) return;

  if (body === noImages) return { kind: "expand-images", raw: text, count: 0 };
  const image = listImages.exec(body) ?? restoreImages.exec(body);
  if (image) {
    return activityNoticeSchema.safeParse({
      kind: "expand-images", raw: text, count: Number(image[1]), ...(image[2] && { ref: image[2] }),
    }).data;
  }
  const whole = expand.exec(body);
  if (whole) {
    const [, id, size, full, parent] = whole;
    if (parent && (parent.length > 512 || sessionToken.exec(parent)?.[0] !== parent)) return;
    return activityNoticeSchema.safeParse({
      kind: "expand", raw: text, id, count: Number(size), full: !!full, ...(parent && { derived: true }),
    }).data;
  }
  const part = restore.exec(body) ?? rangeContent.exec(body);
  if (!part) return;
  const [, id, range, size] = part;
  const [first, last] = range.split("–", 2).map((ref) => Number(ref.slice(1)));
  if (Number(size) > last - first + 1) return;
  return activityNoticeSchema.safeParse({
    kind: "expand", raw: text, id, count: Number(size), full: true, range,
  }).data;
}
