// Synthetic bili 0.1.219 receipt. The proxy repeats just the start of the error.
const error = [
  "Requested range(s) cannot be anchored (e.g. m00018..m00024): refs m00018 are known to this session but no longer back any visible or folded message —",
  "the client rewrote or dropped those messages (an edit reissues a new ref; host-native compaction or a bulk history rewrite drops them outright), and no active block covers them.",
  "These refs are now recorded as DEAD: no range that includes them can compress now or later, whatever the neighbors.",
  "Do not retry this range in any form — run acp_status and target only the live refs it reports.",
  "[diagnostics: session highest allocated ref=m00060 (the ref space is sparse — numbers at or below it are NOT necessarily allocated, so probing numbers will not find a valid one; use only refs acp_status lists),",
  "unknown ranges in request=0/1, session history=2 compression(s), 2 block(s)]",
].join(" ");

export const sampleFailure = [
  "❌ [ACP] Compression FAILED:", error,
  "[cause: content-changed — the messages behind those refs changed and carry new refs now]",
  "[Context snapshot at the moment of THIS receipt — point-in-time only: refs are minted continuously, so every earlier copy of this line in the transcript is stale, and the newest copy is the current frontier.",
  "Refs minted so far: m00001–m00060; the newest message is m00060 — refs are minted in order and never pre-allocated, so NOTHING numbered above m00060 exists.",
  "Currently visible: 42 message(s) and 2 active block(s) (their folded refs sit inside the same range) — every visible ref is a SUBSET of m00001–m00060, not a tail beyond it.",
  "Refs restart at m00001 after a session-generation change — request only refs inside the newest such snapshot, or call acp_status for exact compressible ranges.]",
  "Current compressible ranges (use these refs exactly as listed): Compressible ranges (2, oldest first):",
  "m00003–m00006  4 msgs  1.2K [tool 75% | text 25%] · 1 user msg",
  "m00027–m00031  5 msgs  950 [tool 60% | text 40%]",
  "Do not repeat the rejected call unchanged; use only the eligible ranges listed here.",
  `Errors: ${error.slice(0, 200)}…`,
].join(" ");

// Synthetic sparse-ref failures. Bili emits one diagnostic per rejected range
// but de-duplicates labels in the gate and echoes only the first three errors.
export const staleCause = "stale-ref — the refs do not exist in this session's ref space (another generation, a typo, or pruned gaps)";

export function unknownFailure(...ranges: [string, string, "start" | "end"][]): string {
  const endpoints = new Set<string>();
  const details = ranges.map(([start, end, side]) => {
    const ref = side === "start" ? start : end;
    endpoints.add(`${side}Id=${ref}`);
    return `range ${start}..${end}: ${side}Id="${ref}" was never allocated in this session or was pruned after allocation — the ref space is sparse, so a number at or below the highest is not necessarily present; this is not a cross-session ref. run acp_status for current refs.`;
  });
  const n = ranges.length;
  const gate = [
    `None of the ${n} requested range(s) resolved — every ref is unknown to this session, failing endpoints: ${[...endpoints].join(", ")}.`,
    "Refs are per-session snapshots, assigned once when a message is first rendered; no compress reassigns them.",
    "An unknown ref is usually a stale artifact from an earlier generation (switching model or upstream mid-conversation starts a fresh session whose refs restart at m00001, and a native-compaction rebase resets them the same way) or a typo — but a number at or below the highest allocated ref may also simply be an unallocated gap: the ref space is sparse.",
    error.slice(error.indexOf("[diagnostics:")).replace("request=0/1", `request=${n}/${n}`),
    "Do not probe for valid numbers. Run acp_status, then call the compress tool again using only the refs it reports.",
  ].join(" ");
  const snapshot = sampleFailure.slice(sampleFailure.indexOf("[Context snapshot"), sampleFailure.indexOf(" Errors:"));
  const errors = [gate, ...details];
  const echoes = errors.slice(0, 3).map(part => part.slice(0, 200) + "…").join(" | ");
  return `❌ [ACP] Compression FAILED: ${errors.join("; ")} [cause: ${staleCause}] ${snapshot} Errors: ${echoes}`;
}
