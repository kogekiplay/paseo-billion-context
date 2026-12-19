import assert from "node:assert/strict";
import test from "node:test";
import { failureNoticeSchema, parseFailureNotice, type FailureNotice } from "../client/failure-notice.ts";
import { sampleFailure, staleCause, unknownFailure } from "./fixtures/failure.ts";

const expected: FailureNotice = {
  raw: sampleFailure, startRef: "m00018", endRef: "m00024", deadRefs: ["m00018"],
  cause: "content-changed", rangeCount: 2,
};
const [receipt, echo] = sampleFailure.split(" Errors: ");
const recovery = /Current compressible ranges .*?listed here\./;
const cause = /\[cause: [^\]]+\] /;

// Keep the official echo valid when testing a change to the first 200 characters.
function withEcho(body: string): string {
  return `${body} Errors: ${body.split("FAILED: ")[1].slice(0, 200)}…`;
}

test("accepts a complete standalone receipt, retaining the original separator and line breaks", () => {
  assert.equal(echo.length, 201);
  assert.equal(withEcho(receipt), sampleFailure);
  const wrapped = sampleFailure.replace("FAILED: ", "FAILED:\n").replace(" [Context", "\n[Context")
    .replace(" Current compressible", "\nCurrent compressible").replace(" m00027", "\n  m00027")
    .replace(" Errors: ", "\nErrors: ");
  for (const raw of [sampleFailure, `\n---\n\n${sampleFailure}\n`, `\r\n---  \r\n${wrapped.replaceAll("\n", "\r\n")}\r\n`]) {
    const parsed = parseFailureNotice(raw);
    assert.deepEqual(parsed, { ...expected, raw });
    assert.deepEqual(failureNoticeSchema.parse(parsed), parsed);
  }
});

test("keeps the example range separate from all dead refs in a batch and reports the cause code", () => {
  const raw = withEcho(receipt.replace("refs m00018 are", "refs m00018, m00024, m100000, m1234567 are")
    .replace("request=0/1", "request=0/3").replaceAll("m00060", "m1234568")
    .replace(cause, "[cause: substrate-destruction — host-native compaction or bulk client-side history rewrite landed outside bili's knowledge (#1729/#2193); structural, report it] "));
  assert.deepEqual(parseFailureNotice(raw), {
    ...expected, raw, deadRefs: ["m00018", "m00024", "m100000", "m1234567"], cause: "substrate-destruction",
  });
});

test("allows a missing cause, no active blocks and bili's optional candidate notes", () => {
  const raw = sampleFailure.replace(cause, "")
    .replace(" and 2 active block(s) (their folded refs sit inside the same range)", "")
    .replace("1 user msg", "2 user msgs  ⚠️ NOT recommended unless you are certain.");
  assert.deepEqual(parseFailureNotice(raw), { ...expected, raw, cause: "unknown" });
});

test("reads the candidate count independently of snapshot and request counts", () => {
  for (const rangeCount of [1, 37]) {
    const rows = Array.from({ length: rangeCount }, (_, i) => {
      const ref = `m${100000 + i * 3}`;
      return `${ref}–${ref}  1 msgs  2.8K [tool 100% | text 0%]`;
    });
    const raw = sampleFailure.replaceAll("m00060", "m100200").replace("42 message(s)", "91 message(s)")
      .replace(/\(2, oldest first\): .*? Do not repeat/, `(${rangeCount}, oldest first): ${rows.join(" ")} Do not repeat`);
    assert.deepEqual(parseFailureNotice(raw), { ...expected, raw, rangeCount });
    assert.equal(parseFailureNotice(raw.replace(rows[0], "")), undefined);
  }
});

test("uses zero only for explicit live no-range hints", () => {
  for (const hint of [
    "No eligible message ranges are available now; continue the task without compressing. Recheck acp_status after the context changes.",
    "No eligible raw-message ranges remain. A block-distillation nudge is active; call acp_status to inspect its target blocks before requesting a block merge. Do not repeat the rejected message range.",
  ]) {
    const raw = sampleFailure.replace(recovery, hint);
    assert.deepEqual(parseFailureNotice(raw), { ...expected, raw, rangeCount: 0 });
  }
  for (const hint of [
    "", "No eligible message ranges are available now;",
    "Current compression eligibility could not be determined. Call acp_status before retrying; do not repeat the rejected range blindly.",
    "Current compressible ranges from the last compression check (use these refs exactly as listed; recheck acp_status if one is rejected): Compressible ranges (1, oldest first): m00003–m00006  4 msgs  1.2K [tool 75% | text 25%] Do not repeat the rejected call unchanged.",
  ]) assert.equal(parseFailureNotice(sampleFailure.replace(recovery, hint)), undefined);
});

test("leaves ordinary messages, examples, mixed text and other failures untouched", () => {
  for (const raw of [
    "", "hello".repeat(20_000), "❌ [ACP] Compression FAILED: cancelled. Nothing compressed.",
    "Before\n" + sampleFailure, sampleFailure + "\nAfter", sampleFailure + "\n" + sampleFailure,
    "> " + sampleFailure, "    " + sampleFailure, "```\n" + sampleFailure + "\n```",
    "--- " + sampleFailure, "---\n---\n" + sampleFailure, sampleFailure.slice(1),
    withEcho(receipt.replace("cannot be anchored", "already compressed")),
    withEcho(receipt.replace("no longer back", "still back")),
    sampleFailure.replace("as DEAD", "as stale"), sampleFailure.replace("[diagnostics:", "comment [diagnostics:"),
    sampleFailure.replace(cause, "[cause: content-changed — unrelated prose] "),
    sampleFailure.replace(/ \[Context .*?\] /, " "), sampleFailure.replace("newest message is m00060", "newest message is m00001"),
  ]) assert.equal(parseFailureNotice(raw), undefined);
});

test("rejects malformed refs and lists, including with a correct echo", () => {
  for (const refs of ["", "b1", "m00000", "m0018", "m12345678", "m00018,", "m00018 and m00024", "m00018, extra"]) {
    assert.equal(parseFailureNotice(withEcho(receipt.replace("refs m00018 are", `refs ${refs} are`))), undefined);
  }
  for (const range of ["m00024..m00018", "m00000..m00018", "m00018–m00024", "m1..m00024", "m00018..b1"]) {
    assert.equal(parseFailureNotice(withEcho(receipt.replace("m00018..m00024", range))), undefined);
  }
});

test("counts whole candidate rows and rejects count mismatches, malformed rows and inserted prose", () => {
  for (const count of ["0", "1", "02", "3", "9".repeat(100_000)]) {
    assert.equal(parseFailureNotice(sampleFailure.replace("(2, oldest", `(${count}, oldest`)), undefined);
  }
  for (const raw of [
    sampleFailure.replace(/ m00027.*?%]/, ""), sampleFailure.replace("950", "NaN"),
    sampleFailure.replace("m00027–m00031", "m00031–m00027"), sampleFailure.replace("5 msgs", "0 msgs"),
    sampleFailure.replace("60%", "80%"), sampleFailure.replace("60%", "060%"),
    sampleFailure.replace("1 user msg", "8 user msgs"), sampleFailure.replace("1 user msg", "1 user msgs"),
    sampleFailure.replace("· 1 user msg", "· reply"), sampleFailure.replace("Do not repeat", "comment\nDo not repeat"),
    sampleFailure.replace("listed here.", "listed here. Extra text"), sampleFailure.replace("listed here.", "listed here"),
  ]) assert.equal(parseFailureNotice(raw), undefined);
});

test("requires the exact 200-character echo and one ellipsis, with no other trailer", () => {
  for (const suffix of [
    "", " Errors: ", " Errors: …", " Errors: " + echo.slice(0, -1), " Errors: " + echo.slice(1),
    " Errors: " + echo.replace("m00018", "m00019"), " Errors: " + echo.replace("…", "..."),
    " Errors: " + echo + "…", " Errors: " + echo + " | something else", " Errors: " + echo + "\n---",
  ]) assert.equal(parseFailureNotice(receipt + suffix), undefined);
});

const unknownStart = unknownFailure(["m00012", "m00017", "start"]);
const unknownEnd = unknownFailure(["m00012", "m00017", "end"]);
const batch = unknownFailure(["m00012", "m00017", "start"], ["m00022", "m00023", "end"], ["m00012", "m00025", "start"]);

test("distinguishes sparse start and end refs from DEAD while retaining the exact receipt", () => {
  const three = unknownEnd.replace("(2, oldest", "(3, oldest")
    .replace(" · 1 user", "  · 1 user")
    .replace(" Do not repeat", "  m00042–m00044  7 msgs  2.9K [tool 71% | text 29%] · 2 user msgs Do not repeat");
  const wrapped = "---\n\n" + three.replace("FAILED: ", "FAILED:\n").replace("; range", ";\nrange")
    .replace(" [cause:", "\n[cause:").replace(" [Context", "\n[Context").replace(" m00027", "\n  m00027")
    .replace(" Errors: ", "\nErrors: ").replace("… | ", "… |\n") + "\n";
  for (const [raw, endpoint, rangeCount] of [
    [unknownStart, "start", 2], [unknownEnd, "end", 2], [three, "end", 3],
    [wrapped, "end", 3], [wrapped.replaceAll("\n", "\r\n"), "end", 3],
    [unknownStart.replace(recovery, "No eligible message ranges are available now; continue the task without compressing. Recheck acp_status after the context changes."), "start", 0],
  ] as const) {
    const parsed = parseFailureNotice(raw);
    assert.deepEqual(parsed, {
      raw, startRef: "m00012", endRef: "m00017", cause: "stale-ref", deadRefs: [], rangeCount,
      unknownRanges: [{ startRef: "m00012", endRef: "m00017", endpoint }],
    });
    assert.deepEqual(failureNoticeSchema.parse(parsed), parsed);
  }

  // Positions can straddle an unallocated number. Only an actual endpoint is evidence.
  assert.equal(parseFailureNotice(unknownStart.replace("m00003–m00006", "m00003–m00013"))?.rangeCount, 2);
  assert.equal(parseFailureNotice(unknownStart.replace(" and 2 active block(s) (their folded refs sit inside the same range)", ""))?.rangeCount, 2);
});

test("checks each failed range in a batch, including a repeated start beyond the echo limit", () => {
  const parsed = parseFailureNotice(batch);
  assert.deepEqual(parsed?.unknownRanges, [
    { startRef: "m00012", endRef: "m00017", endpoint: "start" },
    { startRef: "m00022", endRef: "m00023", endpoint: "end" },
    { startRef: "m00012", endRef: "m00025", endpoint: "start" },
  ]);
  assert.equal(parsed?.rangeCount, 2);
  assert.deepEqual(batch.split(" Errors: ")[1].split(" | ").map(v => v.length), [201, 201, 201]);
  for (const changes of [
    { deadRefs: ["m00012"] }, { cause: "content-changed" }, { unknownRanges: [] }, { unknownRanges: undefined },
    { startRef: "m00011" }, { endRef: "m00018" }, { unknownRanges: [{ ...parsed?.unknownRanges?.[0], endpoint: "both" }] },
  ]) assert.equal(failureNoticeSchema.safeParse({ ...parsed, ...changes }).success, false);
});

// Recompute correct echoes to isolate contradictions in the diagnostics themselves.
function refreshEcho(raw: string): string {
  const body = raw.split(" Errors: ")[0];
  const errors = body.split("FAILED: ")[1].split(" [cause: ")[0].split(/; (?=range )/);
  return body + " Errors: " + errors.slice(0, 3).map(s => s.slice(0, 200) + "…").join(" | ");
}

test("does not hide conflicting diagnostic counts, endpoint labels or missing ranges behind a valid echo", () => {
  for (const raw of [
    unknownStart.replace("startId=m00012", "endId=m00012"), unknownStart.replace('startId="m00012"', 'startId="m00017"'),
    unknownEnd.replace("m00012..m00017", "m00012..m00018"), unknownEnd.replace("endId=m00017", "endId=m00012"),
    unknownStart.replace("None of the 1", "None of the 2"), unknownStart.replace("request=1/1", "request=2/2"),
    unknownStart.replace("request=1/1", "request=1/2"), unknownStart.replace("request=1/1", "request=0/1"),
    unknownStart.replace("request=1/1", "request=01/1"), unknownStart.replace("Do not probe", "Try probing"),
    unknownStart.replace("was never allocated", "was allocated"), unknownStart.replace("reports.; range", "reports. range"),
    batch.replace("m00012..m00025", "m00013..m00025"), batch.replace("request=3/3", "request=2/3"),
    batch.replace("startId=m00012, endId=m00023", "endId=m00023, startId=m00012"),
    batch.replace(", endId=m00023", ", endId=m00023, startId=m00012"),
    unknownFailure(["m00015", "m00013", "start"]), unknownFailure(["m00012", "m00012", "end"]),
    unknownFailure(["m00012", "m00013", "start"], ["m00012", "m00014", "end"]),
    unknownFailure(["m00000", "m00017", "start"]), unknownFailure(["m00012", "m000017", "start"]),
  ]) assert.equal(parseFailureNotice(refreshEcho(raw)), undefined);
});

test("requires a consistent snapshot, current offer, exact stale-ref cause and all echoes", () => {
  const [body, echoes] = unknownStart.split(" Errors: ");
  const [gateEcho, detailEcho] = echoes.split(" | ");
  for (const raw of [
    unknownStart.replace(staleCause, "stale-ref"), unknownStart.replace(cause, ""),
    unknownStart.replace(staleCause, "content-changed — the messages behind those refs changed and carry new refs now"),
    unknownStart.replace("highest allocated ref=m00060", "highest allocated ref=m00061"),
    unknownStart.replace("newest message is m00060", "newest message is m00059"),
    unknownStart.replaceAll("m00001–", "m00061–"), unknownStart.replaceAll("m00060", "m00014"),
    unknownStart.replace("2 active block(s)", "3 active block(s)"), unknownStart.replace("42 message(s)", "8 message(s)"),
    unknownStart.replace("m00003–m00006", "m00003–m00012"), unknownEnd.replace("m00027", "m00017"),
    unknownStart.replace("m00031", "m00061"), unknownStart.replace("m00031", "m00027"),
    unknownStart.replace("m00031", "m000031"), unknownStart.replace("m00027–m00031", "m00003–m00006"),
    unknownStart.replace("1 user msg", "2 user msg"), unknownStart.replace("2, oldest", "1, oldest"),
    unknownStart.replace("1 user msg", "1 user msg  ⚠️ NOT recommended unless you are certain."),
    unknownStart.replace("ranges (use", "ranges from the last compression check (use"),
    unknownStart.replace(" [Context", " WARNING [Context"), "Example\n" + unknownStart, unknownStart + "\nReply",
    unknownStart + "\n" + sampleFailure, unknownStart.slice(0, -1), body, body + " Errors: " + gateEcho,
    body + " Errors: " + detailEcho, body + " Errors: " + detailEcho + " | " + gateEcho,
    body + " Errors: " + echoes.replace("startId=m00012", "startId=m00013"),
    body + " Errors: " + echoes.replace("m00012..m00017", "m00012..m00018"),
    body + " Errors: " + echoes.replace("…", "..."), batch.slice(0, -204), batch + " | " + detailEcho,
  ]) assert.equal(parseFailureNotice(raw), undefined);
});
