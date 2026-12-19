import { z } from "zod";

const ref = z.string().regex(/^m(?!00000$)(?:\d{5}|[1-9]\d{5,6})$/);
const unknownRange = z.object({
  startRef: ref, endRef: ref, endpoint: z.enum(["start", "end"]),
}).refine(({ startRef, endRef, endpoint }) => Number(startRef.slice(1)) <= Number(endRef.slice(1))
  && (endpoint === "start" || startRef !== endRef));

export const failureNoticeSchema = z.object({
  raw: z.string(),
  startRef: ref,
  endRef: ref,
  deadRefs: z.array(ref),
  unknownRanges: z.array(unknownRange).min(1).optional(),
  cause: z.string().regex(/^[a-z]+(?:-[a-z]+)*$/),
  rangeCount: z.int().nonnegative(),
}).refine(({ startRef, endRef, deadRefs, unknownRanges, cause }) => {
  if (!unknownRanges) return cause !== "stale-ref" && deadRefs.length > 0;
  return cause === "stale-ref" && !deadRefs.length
    && unknownRanges[0]?.startRef === startRef && unknownRanges[0]?.endRef === endRef;
});

export type FailureNotice = z.infer<typeof failureNoticeSchema>;

const marker = /^(?:[ \t]*\r?\n)*(?:---(?:[ \t]*\r?\n)+)?❌ \[ACP\] Compression FAILED:(?=[ \t]|\r?\n)/;

const diagnostics = [
  String.raw`\[diagnostics: session highest allocated ref=(m\d{5,7}) \(the ref space is sparse — numbers at or below it are NOT necessarily allocated,`,
  String.raw`so probing numbers will not find a valid one; use only refs acp_status lists\), unknown ranges in request=(\d{1,16})/([1-9]\d{0,15}),`,
  String.raw`session history=(\d{1,16}) compression\(s\), (\d{1,16}) block\(s\)\]`,
].join(" ");

// Match the entire DEAD explanation and diagnostics. Other failures can share
// both the marker and the recovery advice.
const failure = new RegExp([
  String.raw`^Requested range\(s\) cannot be anchored \(e\.g\. (m\d{5,7})\.\.(m\d{5,7})\): refs (m\d{5,7}(?:, m\d{5,7})*)`,
  String.raw`are known to this session but no longer back any visible or folded message — the client rewrote or dropped those messages`,
  String.raw`\(an edit reissues a new ref; host-native compaction or a bulk history rewrite drops them outright\), and no active block covers them\.`,
  String.raw`These refs are now recorded as DEAD: no range that includes them can compress now or later, whatever the neighbors\.`,
  String.raw`Do not retry this range in any form — run acp_status and target only the live refs it reports\.`,
  diagnostics + " ",
].join(" "));

const causes = [
  ["content-changed", "the messages behind those refs changed and carry new refs now"],
  ["substrate-destruction", "host-native compaction or bulk client-side history rewrite landed outside bili's knowledge (#1729/#2193); structural, report it"],
];

const snapshot = new RegExp([
  String.raw`^\[Context snapshot at the moment of THIS receipt — point-in-time only: refs are minted continuously,`,
  String.raw`so every earlier copy of this line in the transcript is stale, and the newest copy is the current frontier\.`,
  String.raw`Refs minted so far: (m\d{5,7})–(m\d{5,7}); the newest message is \2 — refs are minted in order and never pre-allocated,`,
  String.raw`so NOTHING numbered above \2 exists\. Currently visible: (\d{1,16}) message\(s\)`
    + String.raw`(?: and ([1-9]\d{0,15}) active block\(s\) \(their folded refs sit inside the same range\))?`,
  String.raw`— every visible ref is a SUBSET of \1–\2, not a tail beyond it\. Refs restart at m00001 after a session-generation change`,
  String.raw`— request only refs inside the newest such snapshot, or call acp_status for exact compressible ranges\.\] `,
].join(" "));

const noRanges = [
  "No eligible message ranges are available now; continue the task without compressing. Recheck acp_status after the context changes.",
  "No eligible raw-message ranges remain. A block-distillation nudge is active; call acp_status to inspect its target blocks before requesting a block merge. Do not repeat the rejected message range.",
];
const list = /^Current compressible ranges \(use these refs exactly as listed\): Compressible ranges \(([1-9]\d{0,15}), oldest first\): /;
const advice = "Do not repeat the rejected call unchanged; use only the eligible ranges listed here.";

type Snapshot = { low: number; high: number; visible: number; unknown: Set<string> };

function currentRangeCount(body: string, context?: Snapshot): number | undefined {
  if (noRanges.includes(body)) return 0;
  const header = list.exec(body);
  if (!header || !body.endsWith(advice)) return;

  // Consume every row up to the advice. A stale list from the last compression
  // check, extra prose or a missing row cannot establish the count at failure.
  const row = /m(\d{5,7})–m(\d{5,7}) +([1-9]\d{0,15}) msgs +(?:[1-9]\d{0,2}|[1-9]\d{0,12}\.\dK) \[tool (100|[1-9]?\d)% \| text (100|[1-9]?\d)%\](?: · ([1-9]\d{0,15}) user msg(s?))?( +⚠️ NOT recommended unless you are certain\.)? /y;
  // The recovery hint can retain an extra space between flattened rows.
  if (context) body = body.replace(/  (?=m\d{5,7}–|· |Do not repeat)/g, " ");
  row.lastIndex = header[0].length;
  const end = body.length - advice.length;
  let count = 0;
  let total = 0;
  const seen = new Set<string>();
  while (row.lastIndex < end) {
    const entry = row.exec(body);
    if (!entry) return;
    const [, lo, hi, messages, tool, text, users, plural, warning] = entry;
    if (!Number(lo) || Number(lo) > Number(hi) || Number(tool) + Number(text) !== 100) return;
    if (users && (Number(users) > Number(messages) || plural !== (users === "1" ? "" : "s"))) return;
    if (context) {
      // Only the printed endpoints are known. Positions can outnumber or
      // cross the numeric span, including gaps in the middle of a row.
      total += Number(messages);
      if (warning || total > context.visible || (lo === hi) !== (messages === "1")) return;
      if (Number(lo) < context.low || Number(hi) > context.high) return;
      for (const id of [`m${lo}`, `m${hi}`]) {
        if (!ref.safeParse(id).success || context.unknown.has(id) || seen.has(id)) return;
      }
      seen.add(`m${lo}`).add(`m${hi}`);
    }
    count++;
  }
  if (row.lastIndex === end && count === Number(header[1])) return count;
}

export const staleRefCause = "stale-ref — the refs do not exist in this session's ref space (another generation, a typo, or pruned gaps)";
const unknownGate = new RegExp([
  String.raw`^None of the ([1-9]\d{0,15}) requested range\(s\) resolved — every ref is unknown to this session, failing endpoints: ((?:start|end)Id=m\d{5,7}(?:, (?:start|end)Id=m\d{5,7})*)\.`,
  String.raw`Refs are per-session snapshots, assigned once when a message is first rendered; no compress reassigns them\.`,
  String.raw`An unknown ref is usually a stale artifact from an earlier generation \(switching model or upstream mid-conversation starts a fresh session whose refs restart at m00001,`,
  String.raw`and a native-compaction rebase resets them the same way\) or a typo — but a number at or below the highest allocated ref may also simply be an unallocated gap: the ref space is sparse\.`,
  diagnostics,
  String.raw`Do not probe for valid numbers\. Run acp_status, then call the compress tool again using only the refs it reports\.$`,
].join(" "));
const gapError = /^range (m\d{5,7})\.\.(m\d{5,7}): (start|end)Id="(m\d{5,7})" was never allocated in this session or was pruned after allocation — the ref space is sparse, so a number at or below the highest is not necessarily present; this is not a cross-session ref\. run acp_status for current refs\.$/;

function validCount(value: string): boolean {
  return Number.isSafeInteger(Number(value)) && String(Number(value)) === value;
}

function parseUnknownFailure(raw: string, body: string): FailureNotice | undefined {
  const [errors, rest, extra] = body.split(` [cause: ${staleRefCause}] `, 3);
  if (!rest || extra !== undefined) return;
  const [gate, ...details] = errors.split(/; (?=range )/);
  const match = unknownGate.exec(gate);
  if (!match) return;
  const [, requested, endpoints, highest, missing, total, commits, blocks] = match;
  if (requested !== missing || requested !== total || requested !== String(details.length)) return;

  const context = snapshot.exec(rest);
  if (!context || context[2] !== highest || !ref.safeParse(highest).success || !ref.safeParse(context[1]).success) return;
  if (![commits, blocks, context[3], context[4] ?? "0"].every(validCount) || Number(context[4] ?? 0) > Number(blocks)) return;
  const low = Number(context[1].slice(1));
  const high = Number(highest.slice(1));
  if (low > high) return;

  // The kernel resolves the start first, reports one failing side per range,
  // and de-duplicates the endpoint labels in first-seen order.
  const labels = new Set<string>();
  const unknown = new Set<string>();
  const unknownRanges: NonNullable<FailureNotice["unknownRanges"]> = [];
  for (const detail of details) {
    const error = gapError.exec(detail);
    if (!error) return;
    const [, startRef, endRef, side, id] = error;
    const endpoint = side === "start" ? "start" : "end";
    if (id !== (endpoint === "start" ? startRef : endRef)) return;
    if (Number(endRef.slice(1)) > high || id === context[1] || id === highest) return;
    labels.add(`${endpoint}Id=${id}`);
    unknown.add(id);
    unknownRanges.push({ startRef, endRef, endpoint });
  }
  if ([...labels].join(", ") !== endpoints) return;
  if (unknownRanges.some(({ startRef, endpoint }) => endpoint === "end"
    && (unknown.has(startRef) || Number(startRef.slice(1)) < low))) return;

  // applyErrorNote copies the first three errors, including the gate itself.
  const echoes = [gate, ...details.slice(0, 2)].map(error => error.slice(0, 200) + "…");
  const tail = ` Errors: ${echoes.join(" | ")}`;
  if (!rest.endsWith(tail)) return;
  const rangeCount = currentRangeCount(rest.slice(context[0].length, -tail.length),
    { low, high, visible: Number(context[3]), unknown });
  if (rangeCount === undefined) return;
  const { startRef, endRef } = unknownRanges[0];
  return failureNoticeSchema.safeParse({
    raw, startRef, endRef, deadRefs: [], cause: "stale-ref", unknownRanges, rangeCount,
  }).data;
}

export function parseFailureNotice(text: string): FailureNotice | undefined {
  const prefix = marker.exec(text);
  if (!prefix) return;
  const body = text.slice(prefix[0].length).split(/\r?\n/).map(line => line.trim()).filter(Boolean).join(" ");
  if (body.startsWith("None of the ")) return parseUnknownFailure(text, body);
  const error = failure.exec(body);
  if (!error) return;
  const [, startRef, endRef, refs, highest] = error;
  if (Number(startRef.slice(1)) > Number(endRef.slice(1))) return;

  // bili 0.1.219 echoes the first 200 characters after FAILED: and a single
  // ellipsis. The echo is required, even though it ends mid-sentence.
  const tail = ` Errors: ${body.slice(0, 200)}…`;
  if (!body.endsWith(tail)) return;
  let rest = body.slice(error[0].length, -tail.length);
  let cause = "unknown";
  for (const [code, detail] of causes) {
    const tag = `[cause: ${code} — ${detail}] `;
    if (rest.startsWith(tag)) {
      cause = code;
      rest = rest.slice(tag.length);
      break;
    }
  }

  const context = snapshot.exec(rest);
  if (!context || context[2] !== highest) return;
  const rangeCount = currentRangeCount(rest.slice(context[0].length));
  if (rangeCount === undefined) return;
  return failureNoticeSchema.safeParse({
    raw: text, startRef, endRef, deadRefs: refs.split(", "), cause, rangeCount,
  }).data;
}
