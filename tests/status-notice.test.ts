import assert from "node:assert/strict";
import test from "node:test";
import { parseStatusNotice, statusNoticeSchema, type StatusNotice } from "../client/status-notice.ts";

const title = "📊 [ACP] acp_status result:";
const list = `[acp-status]
UNCOMPRESSED — 39.3K | 62 msgs
Sorted by time

  m00001 (972) text
  (unrefed) (25) text
  m00003 (1.4K) exec

3 of 62 shown.
[/acp-status]`;

test("parses standalone message lists and keeps the exact original text", () => {
  for (const raw of [list, `  ${list}`, `  ---\n${list}`, `\n---\n \n${title}\n${list}\n`, `---  \n${list}\n`.replaceAll("\n", "\r\n")]) {
    const expected: StatusNotice = {
      raw, tokens: "39.3K", total: 62, sort: "time", toolFilter: "", percent: "",
      rows: [
        { ref: "m00001", tokens: "972", tool: "text", note: "" },
        { ref: "(unrefed)", tokens: "25", tool: "text", note: "" },
        { ref: "m00003", tokens: "1.4K", tool: "exec", note: "" },
      ],
    };
    assert.deepEqual(parseStatusNotice(raw), expected);
    assert.deepEqual(statusNoticeSchema.parse(expected), expected);
  }
});

const filtered = `[acp-status]
UNCOMPRESSED — exec: 975 | 1 msgs | 42% of visible
Sorted by size

  m123456 (975) exec
[/acp-status]`;

test("accepts a matching tool filter and a full list without a footer", () => {
  assert.deepEqual(parseStatusNotice(filtered), {
    raw: filtered, tokens: "975", total: 1, sort: "size", toolFilter: "exec", percent: "42%",
    rows: [{ ref: "m123456", tokens: "975", tool: "exec", note: "" }],
  });
});

test("recognizes only bili's exact unrefed row notes", () => {
  for (const sort of ["tool", "age"]) {
    const raw = `[acp-status]
UNCOMPRESSED — 2.0K | 3 msgs
Sorted by ${sort}

  (unrefed) (975) compress · aged — folds when a range spans it
  (unrefed) (512) compress · newest — working memory
  (unrefed) (512) mcp__example__read-file · protected
[/acp-status]`;
    const parsed = parseStatusNotice(raw);
    assert.ok(parsed && "rows" in parsed);
    assert.deepEqual(parsed.rows, [
      { ref: "(unrefed)", tokens: "975", tool: "compress", note: "aged" },
      { ref: "(unrefed)", tokens: "512", tool: "compress", note: "newest" },
      { ref: "(unrefed)", tokens: "512", tool: "mcp__example__read-file", note: "protected" },
    ]);
    assert.equal(parseStatusNotice(raw.replace(" — working memory", "")), undefined);
    assert.equal(parseStatusNotice(raw.replace("protected", "protected!")), undefined);
  }
});

test("leaves mixed, quoted, truncated and other status formats untouched", () => {
  for (const raw of [
    "", "Here is an example\n" + list, list + "\nreply", list + "\n" + filtered,
    "--- " + list, "---\n---\n" + list, "```text\n" + list + "\n```", "> " + list,
    list.replace(/^/gm, "    "), title + "\nWarning!\n" + list,
    list.slice(1), list.slice(0, -1), list.replace("UNCOMPRESSED", "COMPRESSED"),
    list.replace("time", "recent"), list.replace("m00001", "m00001–m00002"),
    list.replace("m00001", "b12"), list.replace("1.4K", "~1K"), list.replace("39.3K", "NaN"),
    list.replace("exec", "exec · protected"), list.replace("(25) text", "(25) text · unknown"),
    list.replace("3 of", "Warning!\n3 of"), list.replace("text\n", "text prose\n"),
  ]) assert.equal(parseStatusNotice(raw), undefined, raw);
});

test("rejects inconsistent counts, missing or extra footers and partial filters", () => {
  for (const raw of [
    list.replace("3 of", "2 of"), list.replace("of 62", "of 61"),
    list.replace("\n3 of 62 shown.\n", ""), list.replaceAll("62", "2"), list.replaceAll("62", "3"),
    list.replaceAll("62", "9007199254740992"), filtered.replace("1 msgs", "2 msgs"),
    filtered.replace("exec: ", ""), filtered.replace(" | 42% of visible", ""),
    filtered.replace("42%", "101%"), filtered.replace("exec:", "other:"),
    filtered.replace("  m123456 (975) exec\n", ""),
    "[acp-status]\nUNCOMPRESSED — 0 | 0 msgs\nSorted by time\n\n[/acp-status]",
  ]) assert.equal(parseStatusNotice(raw), undefined, raw);
});

test("falls back on long malformed headers or rows", () => {
  const long = "9".repeat(100_000);
  assert.equal(parseStatusNotice(list.replace("39.3K", long)), undefined);
  assert.equal(parseStatusNotice(list.replace("972)", long)), undefined);
});

const foldExample = '  To fold one of the ranges above: compress({ content: "m00150–m00220 optional topic\\n<summary markdown>" })';
const rangesWithUnrefed = [
  title,
  "[acp-status]",
  "UNCOMPRESSED — 184.6K | 520 visible messages + 19 unrefed",
  "",
  "Sorted by size",
  "",
  "  m04120–m04165  (47 msgs, 35.5K (756/msg)) text",
  "  m03810–m03940  (22 msgs, 21.4K (973/msg)) exec",
  "  m02205–m02260  (18 msgs, 14.2K (789/msg)) read_file",
  "  m01900–m01930  (12 msgs, 9.8K (817/msg)) default_api:read_file",
  "  m01110  (1 msgs, 920) text",
  "  ... and 31 more ranges",
  "",
  foldExample,
  "",
  "UNREFED MESSAGES — 19 msg(s), 7.4K (protected rows — no m-ref to cite; cannot be folded by name)",
  "  other: 19 msg(s), 7.4K — hard protection (unrecoverable media / protectedTools)",
  "[/acp-status]",
].join("\n");

test("accepts a verified protected-mass ledger only at the end of a scoped report and confines excerpts to raw", () => {
  const mass = "PROTECTED MASS — ~7.4K tok in this context are outside every compress offer right now: "
    + "hard ~7.4K tok (19 msg(s), protection-bound — no numeric ref to cite) + zone 0 tok (0 msg(s), held by the "
    + 'protected recent window; they leave the zone as the context moves on). Top carriers: tool:exec "private-carrier" '
    + "(~3.5K tok), tool:exec (~2K tok), assistant (800 tok).";
  for (const report of [list, rangesWithUnrefed]) {
    const insert = (section: string) => report.replace("\n[/acp-status]", "\n\n" + section + "\n[/acp-status]");
    assert.equal(parseStatusNotice("    " + insert(mass)), undefined);
    assert.equal(parseStatusNotice("---\r\n\t" + insert(mass)), undefined);
    for (const nl of ["\n", "\r\n"]) {
      const raw = insert(mass).replaceAll("\n", nl);
      const parsed = statusNoticeSchema.parse(parseStatusNotice(raw));
      assert.deepEqual(parsed, { ...parseStatusNotice(report), raw });
      assert.doesNotMatch(JSON.stringify({ ...parsed, raw: undefined }), /private-carrier/);
    }
    for (const invalid of [
      mass.slice(0, -1), mass + "\nWarning!", mass + "\n\n" + mass, mass.replace("0 msg", "1 msg"),
      mass.replace("~3.5K", "0"), mass.replace("19 msg", "01 msg"), mass.replace("outside every", "inside every"),
    ]) assert.equal(parseStatusNotice(insert(invalid)), undefined);
  }
});

test("parses uncompressed ranges listing with unrefed hard protection, non-monotonic ref span, LF/CRLF and optional wrappers", () => {
  const bodyOnly = rangesWithUnrefed.slice(title.length + 1);
  for (const raw of [
    rangesWithUnrefed,
    bodyOnly,
    `\n---\n \n${rangesWithUnrefed}\n`,
    `---  \n${rangesWithUnrefed}\n`.replaceAll("\n", "\r\n"),
  ]) {
    const expected: StatusNotice = {
      kind: "ranges",
      raw,
      tokens: "184.6K",
      visible: 520,
      unrefedCount: 19,
      sort: "size",
      ranges: [
        { range: "m04120–m04165", count: 47, tokens: "35.5K", avgTokens: 756, tool: "text" },
        { range: "m03810–m03940", count: 22, tokens: "21.4K", avgTokens: 973, tool: "exec" },
        { range: "m02205–m02260", count: 18, tokens: "14.2K", avgTokens: 789, tool: "read_file" },
        { range: "m01900–m01930", count: 12, tokens: "9.8K", avgTokens: 817, tool: "default_api:read_file" },
        { range: "m01110", count: 1, tokens: "920", tool: "text" },
      ],
      moreRanges: 31,
      unrefed: {
        count: 19,
        tokens: "7.4K",
        other: { count: 19, tokens: "7.4K" },
      },
    };
    assert.deepEqual(parseStatusNotice(raw), expected);
    assert.deepEqual(statusNoticeSchema.parse(expected), expected);
  }
});

test("parses ranges sorted by time, not-foldable flags, summary nodes, compress receipts, and zero-plain states", () => {
  const flagged = [
    "[acp-status]",
    "UNCOMPRESSED — 8.2K | 8 visible messages",
    "",
    "Sorted by time",
    "",
    "  m00010–m00012  (3 msgs, 1.5K (500/msg)) text  ⚠ not foldable: refs unresolvable",
    "  m00020–m00021  (2 msgs, 2.4K (1200/msg)) exec  ⚠ not foldable: protected zone only",
    "  m00030–m00031  (2 msgs, 3.8K (1900/msg)) read_file  ⚠ not foldable: would split 2 turn(s) and 1 tool call/result pair(s)",
    "  m00040  (1 msgs, 500) text  ⚠ not foldable: nothing new to fold",
    "",
    foldExample,
    "[/acp-status]",
  ].join("\n");
  const parsedFlagged = parseStatusNotice(flagged);
  assert.ok(parsedFlagged && "kind" in parsedFlagged);
  assert.equal(parsedFlagged.sort, "time");
  assert.equal(parsedFlagged.moreRanges, 0);
  assert.deepEqual(
    parsedFlagged.ranges.map((r) => r.notFoldable),
    ["unresolvable", "protected-zone", "split", "nothing-new"],
  );

  const withSummaryAndMixedUnrefed = [
    "[acp-status]",
    "UNCOMPRESSED — 12.6K | 5 visible messages + 8 unrefed",
    "",
    "Sorted by size",
    "",
    "  m00500–m00504  (5 msgs, 7.2K (1440/msg)) exec",
    "",
    foldExample,
    "",
    "ALREADY-COMPRESSED SUMMARY NODES — 3 node(s), 4.5K",
    "  b1 (T1) 1.5K · b2 (T1) 1.6K",
    '  ... and 1 more nodes (scope:"compressed" lists every block)',
    "  These are block summaries already in the view — plain m-ref ranges do not fold them; only tier distillation (block-ID boundaries) does.",
    '  Tier distillation is actionable now: compress({ content: "b1–b3 optional topic\\nsummary markdown..." }) merges those tier-1 blocks into one tier-2 block.',
    "",
    "UNREFED MESSAGES — 8 msg(s), 5.4K (protected rows — no m-ref to cite; cannot be folded by name)",
    "  compress: 3 exchange(s), 3.1K — pinned compress receipts: 2 newest = working memory; the 1 older exchange(s) are consumed by any fold that spans their position (cite the refs on either side)",
    "  other: 2 msg(s), 2.3K — hard protection (unrecoverable media / protectedTools)",
    "[/acp-status]",
  ].join("\n");
  const parsedMixed = parseStatusNotice(withSummaryAndMixedUnrefed);
  assert.ok(parsedMixed && "kind" in parsedMixed);
  assert.deepEqual(parsedMixed.summaryNodes, {
    total: 3,
    tokens: "4.5K",
    nodes: [
      { id: "b1", tier: "T1", tokens: "1.5K" },
      { id: "b2", tier: "T1", tokens: "1.6K" },
    ],
    moreNodes: 1,
    actionable: "distill",
  });
  assert.deepEqual(parsedMixed.unrefed, {
    count: 8,
    tokens: "5.4K",
    compress: { exchanges: 3, tokens: "3.1K", newest: 2, aged: 1 },
    other: { count: 2, tokens: "2.3K" },
  });

  const onlyUnrefed = [
    "[acp-status]",
    "UNCOMPRESSED — 2.4K | 0 visible messages + 4 unrefed",
    "",
    "Sorted by size",
    "",
    "  (no raw uncompressed messages)",
    "",
    "UNREFED MESSAGES — 4 msg(s), 2.4K (protected rows — no m-ref to cite; cannot be folded by name)",
    "  compress: 2 exchange(s), 2.4K — pinned compress receipts: 2 newest = working memory; all 2 are protected working memory (newest 3 stay pinned)",
    "[/acp-status]",
  ].join("\n");
  const parsedOnlyUnrefed = parseStatusNotice(onlyUnrefed);
  assert.ok(parsedOnlyUnrefed && "kind" in parsedOnlyUnrefed);
  assert.equal(parsedOnlyUnrefed.visible, 0);
  assert.deepEqual(parsedOnlyUnrefed.ranges, []);
  assert.deepEqual(parsedOnlyUnrefed.unrefed, {
    count: 4,
    tokens: "2.4K",
    compress: { exchanges: 2, tokens: "2.4K", newest: 2, aged: 0 },
  });

  const empty = [
    "[acp-status]",
    "UNCOMPRESSED — 0 | 0 visible messages",
    "",
    "  (no uncompressed messages)",
    "[/acp-status]",
  ].join("\n");
  assert.deepEqual(parseStatusNotice(empty), {
    kind: "ranges",
    raw: empty,
    tokens: "0",
    visible: 0,
    unrefedCount: 0,
    ranges: [],
    moreRanges: 0,
  });
});

test("rejects contradictory, mixed, quoted, truncated, or malformed uncompressed ranges reports", () => {
  for (const raw of [
    // Mixed prose / markdown wrappers / dual notices / truncated
    "Here is the status:\n" + rangesWithUnrefed,
    rangesWithUnrefed + "\nFollowing explanation",
    rangesWithUnrefed + "\n" + list,
    "```text\n" + rangesWithUnrefed + "\n```",
    "> " + rangesWithUnrefed,
    rangesWithUnrefed.replace(/^/gm, "    "),
    "    " + rangesWithUnrefed,
    rangesWithUnrefed.slice(0, -1),
    rangesWithUnrefed.replace("\n[/acp-status]", ""),
    rangesWithUnrefed.replace(`\n${foldExample}`, ""),
    rangesWithUnrefed.replace("<summary markdown>", "summary markdown"),
    // Spacing / header / sort / flag mismatches
    rangesWithUnrefed.replace("  (47 msgs", " (47 msgs"),
    rangesWithUnrefed.replace("UNCOMPRESSED — 184.6K | 520 visible messages + 19 unrefed\n\n", "UNCOMPRESSED — 184.6K | 520 visible messages + 19 unrefed\n"),
    rangesWithUnrefed.replace("Sorted by size", "Sorted by tool"),
    rangesWithUnrefed.replace("Sorted by size", "Sorted by age"),
    rangesWithUnrefed.replace(") text\n", ") text  ⚠ not foldable: custom unknown\n"),
    rangesWithUnrefed.replace("[/acp-status]", "EXTRA SECTION\n[/acp-status]"),
    // Contradictory counts, unrefed mismatches, token bounds, avg, endpoints, sort order
    rangesWithUnrefed.replace(" + 19 unrefed", ""),
    rangesWithUnrefed.replace("UNREFED MESSAGES — 19 msg(s)", "UNREFED MESSAGES — 18 msg(s)"),
    rangesWithUnrefed.replace("other: 19 msg(s)", "other: 18 msg(s)"),
    rangesWithUnrefed.replace("\n\nUNREFED MESSAGES — 19 msg(s), 7.4K (protected rows — no m-ref to cite; cannot be folded by name)\n  other: 19 msg(s), 7.4K — hard protection (unrecoverable media / protectedTools)", ""),
    rangesWithUnrefed.replace("520 visible messages", "100 visible messages"),
    rangesWithUnrefed.replace("  ... and 31 more ranges\n", ""),
    rangesWithUnrefed.replace("184.6K", "40.0K"),
    rangesWithUnrefed.replace("(756/msg)", "(999/msg)"),
    rangesWithUnrefed.replace(" (756/msg)", ""),
    rangesWithUnrefed.replace("m01110  (1 msgs, 920)", "m01110  (1 msgs, 920 (920/msg))"),
    rangesWithUnrefed.replace("m01110  (1 msgs, 920)", "m01110–m01110  (1 msgs, 920)"),
    rangesWithUnrefed.replace("m04120–m04165", "m04165–m04120"),
    rangesWithUnrefed.replace("m04120–m04165", "m00000–m04165"),
    rangesWithUnrefed.replace("m03810–m03940", "m04120–m03940"),
    rangesWithUnrefed.replace("21.4K (973/msg)", "40.0K (1818/msg)"),
    "[acp-status]\nUNCOMPRESSED — 0 | 0 visible messages\n\nSorted by size\n\n  (no raw uncompressed messages)\n[/acp-status]",
  ]) {
    assert.equal(parseStatusNotice(raw), undefined, raw);
  }
});
