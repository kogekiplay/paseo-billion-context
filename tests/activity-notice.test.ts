import assert from "node:assert/strict";
import test from "node:test";
import {
  activityNoticeSchema, hasCredentialHint, parseActivityNotice, parsePendingSearchPrefix, type ActivityNotice,
} from "../client/activity-notice.ts";

const prefix = "\n\n---\n\n\n";
const title = "📊 [ACP] acp_status result:";
const surface = "pack=default | host=billion-context 0.1.219 (1234abcd)";
const tiers = "T1: 512 (1 blocks) | T2: 1.2K (2 blocks)";
const blocks = `[acp-status]
COMPRESSED — 1 blocks | 7.8K original → 512 summary

  b7 (T1)  7.8K→512  15 msgs  age=0 young nested=[b3,b5]
    "Garden notes"
[/acp-status]`;
const listing = `${title}
[acp-status]
ACTIVE SURFACE: ${surface}

COMPRESSED — 3 blocks | 20.4K original → 1.7K summary
Tier usage: ${tiers}

  b7 (T1)  7.8K→512  15 msgs  age=0 young nested=[b3,b5]
    "Garden notes"
  b9 (T2)  6.2K→604  12 msgs  age=11 old
    "花期记录"

2 of 3 shown.
[/acp-status]`;
const emptyBlocks = `[acp-status]
COMPRESSED — 0 blocks | 0 original → 0 summary
[/acp-status]`;
const emptyListing = `${title}
[acp-status]
ACTIVE SURFACE: ${surface}

COMPRESSED — 0 blocks | 0 original → 0 summary
[/acp-status]`;
const mass = "PROTECTED MASS — ~7.5K tok in this context are outside every compress offer right now: "
  + "hard ~5.5K tok (2 msg(s), protection-bound — no numeric ref to cite) + "
  + "zone ~2K tok (1 msg(s), held by the protected recent window; they leave the zone as the context moves on). "
  + 'Top carriers: tool:exec "demo_password" (~3K tok), assistant (~2.5K tok), user (~2K tok).';
const protectedMass = { total: "~7.5K", hard: 2, zone: 1 };
const retiredListing = listing.replace("(T1)", "(T1, retired)");
const zeroShown = listing.slice(0, listing.indexOf("  b7")) + "\n0 of 3 shown.\n[/acp-status]";

function withMass(report: string) {
  const empty = report.includes("COMPRESSED — 0 blocks");
  return report.replace("\n[/acp-status]", (empty ? "\n\n\n" : "\n\n") + mass + "\n[/acp-status]");
}

const search = '🔍 [ACP] Found 3 block(s) for "garden/roses.txt":';
const originals = '🔍 [ACP] Found 0 summary block(s) for "白色 玫瑰" — but 4 folded original(s) match:';
const searchEmpty = "🔍 [ACP] No compressed blocks exist yet — nothing to search.";
const searchMiss = '🔍 [ACP] No blocks matched "demo-guid" among 17 block(s). Scope = compressed topics/summaries (active + folded-away) + the folded original text — NOT visible messages or other sessions; absence here ≠ never-discussed.';
const summaryMiss = searchMiss.replace(" + the folded original text", "");
const expand = "📤 [ACP] Block b17 content — 15 item(s)";
const range = "📤 [ACP] decompress b17 m00005–m00009: restored 3 item(s) — full content follows";

function check(expected: ActivityNotice) {
  assert.deepEqual(parseActivityNotice(expected.raw), expected);
  assert.deepEqual(activityNoticeSchema.parse(expected), expected);
}

function reject(...cases: string[]) {
  for (const raw of cases) assert.equal(parseActivityNotice(raw), undefined, raw.slice(0, 200));
}

test("parses block rows, keeps tier labels, nested ids, display totals and unmodified raw text", () => {
  for (const raw of [listing, prefix + listing + "\n", (prefix + listing + "\n").replaceAll("\n", "\r\n")]) {
    check({
      kind: "blocks", raw, total: 3, original: "20.4K", summary: "1.7K", surface, tiers,
      rows: [
        {
          id: "b7", tier: "T1", original: "7.8K", summary: "512", count: 15, age: 0, generation: "young",
          nested: ["b3", "b5"], topic: "Garden notes",
        },
        {
          id: "b9", tier: "T2", original: "6.2K", summary: "604", count: 12, age: 11, generation: "old",
          nested: [], topic: "花期记录",
        },
      ],
    });
  }
});

test("records the retired flag on its own row, preserving the tier, age, children and topic", () => {
  const raw = blocks.replace("(T1)", "(T1, retired)");
  check({
    kind: "blocks", raw, total: 1, original: "7.8K", summary: "512",
    rows: [{
      id: "b7", tier: "T1", retired: true, original: "7.8K", summary: "512", count: 15, age: 0,
      generation: "young", nested: ["b3", "b5"], topic: "Garden notes",
    }],
  });
  for (const tier of ["T2", "T3"]) {
    const retired = raw.replace("T1", tier).replace("0 young", "42 old").replace("Garden notes", "(no topic)");
    const result = parseActivityNotice(retired);
    assert.ok(result?.kind === "blocks");
    assert.deepEqual(result.rows[0], {
      id: "b7", tier, retired: true, original: "7.8K", summary: "512", count: 15, age: 42,
      generation: "old", nested: ["b3", "b5"], topic: "(no topic)",
    });
  }
});

test("keeps protected-mass excerpts in raw only for empty, limited and complete block reports", () => {
  const existing = parseActivityNotice(listing);
  assert.ok(existing?.kind === "blocks");
  for (const report of [emptyListing, emptyBlocks, blocks, retiredListing, zeroShown]) {
    const base = parseActivityNotice(report);
    assert.ok(base?.kind === "blocks" || base?.kind === "blocks-empty");
    if (report === retiredListing) {
      assert.deepEqual(base, {
        ...existing, raw: report, rows: [{ ...existing.rows[0], retired: true }, existing.rows[1]],
      });
    } else if (report === zeroShown) {
      assert.deepEqual(base, { ...existing, raw: report, rows: [] });
    }
    for (const eol of ["\n", "\r\n"]) {
      const raw = (prefix + withMass(report) + "\n").replaceAll("\n", eol);
      for (const phase of ["streaming", "complete"] as const) {
        const parsed = parseActivityNotice(raw, phase);
        assert.deepEqual(parsed, { ...base, raw, protectedMass });
        assert.deepEqual(activityNoticeSchema.parse(parsed), parsed);
        assert.doesNotMatch(JSON.stringify({ ...parsed, raw: undefined }), /demo_password|tool:exec/);
        assert.equal(parseActivityNotice(raw.slice(0, raw.lastIndexOf("]")), phase), undefined);
      }
    }
  }
});

test("rejects malformed retirement flags, age, nested references and zero-limit footers", () => {
  const limited = parseActivityNotice(zeroShown);
  assert.ok(limited?.kind === "blocks");
  assert.equal(activityNoticeSchema.safeParse({ ...limited, raw: listing }).success, false);
  assert.equal(activityNoticeSchema.safeParse({ ...limited, total: 4 }).success, false);
  assert.equal(activityNoticeSchema.safeParse({
    ...limited, protectedMass: { ...protectedMass, carriers: ["demo_password"] },
  }).success, false);
  for (const replacement of ["(T1,retired)", "(T1, Retired)", "(T1, retired, retired)", "(T1 retired)", "(T1, active)"]) {
    reject(retiredListing.replace("(T1, retired)", replacement));
  }
  reject(retiredListing.replace("  age=0 young", ""), retiredListing.replace("  age=11 old", ""),
    retiredListing.replace("age=0", "age=00"), retiredListing.replace("young", "young, retired"),
    retiredListing.replace("b3,b5", "b3,b9"), retiredListing.replace("11 old", "11 old nested=[b5]"),
    retiredListing.replace("Tier usage: " + tiers + "\n", ""),
    zeroShown.replace("0 of", "1 of"), zeroShown.replace("0 of", "00 of"),
    zeroShown.replace("\n0 of 3 shown.", ""), zeroShown.replace("\n\n\n0 of", "\n\n0 of"));
});

test("only accepts the exact final protected-mass line and separator emitted by the scoped report", () => {
  const raw = withMass(retiredListing);
  for (const line of [
    mass.slice(0, -1), mass.replace("~5.5K", "~4K"), mass.replace("2 msg", "02 msg"),
    mass.replace("~3K", "0"), mass + "\n\n" + mass, mass + "\nSQLITE_ERROR: locked",
  ]) reject(raw.replace(mass, line));
  reject(withMass(emptyListing).replace("\n\n\nPROTECTED", "\n\nPROTECTED"),
    raw.replace("\n\nPROTECTED", "\nPROTECTED"), raw.replace("\n\nPROTECTED", "\n\n\nPROTECTED"),
    raw.replace("2 of 3 shown.\n\n" + mass, mass + "\n\n2 of 3 shown."),
    raw.replace("📊", "❌"), "Example\n" + raw, "> " + raw, "    " + raw, "```\n" + raw + "\n```",
    raw + "\nKeep this text.");
});

test("supports a full listing without a surface, title, tier breakdown or age", () => {
  const raw = blocks.replace("  age=0 young", "");
  check({
    kind: "blocks", raw, total: 1, original: "7.8K", summary: "512",
    rows: [{
      id: "b7", tier: "T1", original: "7.8K", summary: "512", count: 15, age: 0, generation: "",
      nested: ["b3", "b5"], topic: "Garden notes",
    }],
  });
  for (const value of ["pack=sample v1.2.3", "host=billion-context 0.1.219 (1234abcd)", surface]) {
    const raw = blocks.replace("COMPRESSED", `ACTIVE SURFACE: ${value}\n\nCOMPRESSED`);
    const result = parseActivityNotice(raw);
    assert.ok(result?.kind === "blocks");
    assert.equal(result.surface, value);
  }
});

test("a complete multi-block listing needs no footer and keeps the same visible rows", () => {
  const complete = listing.replace("3 blocks | 20.4K original → 1.7K", "2 blocks | 14.0K original → 1.1K")
    .replace("1.2K (2 blocks)", "604 (1 blocks)").replace("\n2 of 3 shown.\n", "");
  const partial = parseActivityNotice(listing);
  const result = parseActivityNotice(complete);
  assert.ok(partial?.kind === "blocks" && result?.kind === "blocks");
  assert.equal(result.total, 2);
  assert.deepEqual(result.rows, partial.rows);
  reject(complete.replace("2 blocks |", "1 blocks |"), complete.replace("[/acp-status]", "\n2 of 2 shown.\n[/acp-status]"));
});

test("parses empty compressed blocks status with optional title and surface, preserving raw verbatim", () => {
  const realNotice = `\n${emptyListing}\n`;
  for (const raw of [
    realNotice,
    emptyListing,
    prefix + emptyListing + "\n",
    realNotice.replaceAll("\n", "\r\n"),
    (prefix + emptyListing + "\n").replaceAll("\n", "\r\n"),
  ]) {
    check({ kind: "blocks-empty", raw, surface });
    const parsed = parseActivityNotice(raw);
    assert.ok(parsed?.kind === "blocks-empty");
    assert.equal(parsed.raw, raw);
    assert.equal("rows" in parsed, false);
    assert.equal("total" in parsed, false);
  }
  for (const raw of [emptyBlocks, `${title}\n${emptyBlocks}`, prefix + emptyBlocks + "\n"]) {
    check({ kind: "blocks-empty", raw });
    const parsed = parseActivityNotice(raw);
    assert.ok(parsed?.kind === "blocks-empty");
    assert.equal("surface" in parsed, false);
  }
  for (const value of ["pack=sample v1.2.3", "host=billion-context 0.1.219 (1234abcd)", surface]) {
    const raw = emptyBlocks.replace("COMPRESSED", `ACTIVE SURFACE: ${value}\n\nCOMPRESSED`);
    check({ kind: "blocks-empty", raw, surface: value });
  }
  assert.equal(
    activityNoticeSchema.safeParse({ kind: "blocks", raw: emptyBlocks, total: 0, original: "0", summary: "0", rows: [] }).success,
    false,
  );
});

test("distinguishes summary hits from original-only hits and reads the matching count", () => {
  for (const raw of [search, prefix + search + "\n"]) {
    check({ kind: "search", raw, query: "garden/roses.txt", count: 3, originals: false });
  }
  for (const raw of [originals, prefix + originals + "\n"]) {
    check({ kind: "search", raw, query: "白色 玫瑰", count: 4, originals: true });
  }
});

test("parses standalone empty search notice, preserves raw verbatim and avoids fake query or count", () => {
  const realNotice = `\n${searchEmpty}\n`;
  for (const raw of [
    realNotice,
    searchEmpty,
    ` \t\n${searchEmpty}\n\n`,
    prefix + searchEmpty + "\n",
    realNotice.replaceAll("\n", "\r\n"),
    (prefix + searchEmpty + "\n").replaceAll("\n", "\r\n"),
  ]) {
    check({ kind: "search-empty", raw });
    const parsed = parseActivityNotice(raw);
    assert.ok(parsed?.kind === "search-empty");
    assert.equal(parsed.raw, raw);
    assert.equal("query" in parsed, false);
    assert.equal("count" in parsed, false);
  }
});

test("distinguishes one-tier, full and message-range restores", () => {
  for (const raw of [expand, prefix + expand + "\n"]) {
    check({ kind: "expand", raw, id: "b17", count: 15, full: false });
  }
  check({ kind: "expand", raw: expand + ", full", id: "b17", count: 15, full: true });
  check({ kind: "expand", raw: prefix + range + "\n", id: "b17", count: 3, full: true, range: "m00005–m00009" });
});

test("leaves examples, mixed content, other notices and partial markers untouched", () => {
  reject("", "[acp-status]\n[/acp-status]", blocks.replace("COMPRESSED", "UNCOMPRESSED"),
    blocks.replace("[acp-status]", title), listing.replace(title, "❌ [ACP] acp_status result:"),
    emptyListing.replace(title, "❌ [ACP] acp_status result:"),
    emptyListing.replace("[acp-status]\n", ""), emptyListing.replace("\n[/acp-status]", ""),
    emptyListing.replace(surface, "unknown=value"), emptyListing.replace(surface, "pack=default | "),
    emptyListing.replace(`${surface}\n\n`, `${surface}\n`),
    `\`${emptyBlocks}\``,
    emptyBlocks.replace("0 original", "1 original"), emptyBlocks.replace("0 summary", "1 summary"),
    emptyBlocks.replace("0 original", "1.2K original"), emptyBlocks.replace("0 original", "0.0K original"),
    emptyBlocks.replace("0 blocks", "00 blocks"), emptyBlocks.replace("—", "-"), emptyBlocks.replace("→", "->"),
    emptyBlocks.replace("[/acp-status]", '\n  b7 (T1)  7.8K→512  15 msgs  age=0 young\n    "Garden notes"\n[/acp-status]'),
    emptyBlocks.replace("[/acp-status]", `Tier usage: ${tiers}\n[/acp-status]`),
    emptyBlocks.replace("[/acp-status]", "\n0 of 0 shown.\n[/acp-status]"),
    emptyBlocks.replace("[/acp-status]", "\n[/acp-status]"),
    emptyBlocks.replace("[/acp-status]", "\nSQLITE_ERROR: no such table: blocks\n[/acp-status]"),
    emptyListing.replace("COMPRESSED", "SQLITE_ERROR: database is locked\nCOMPRESSED"),
    search.replace("🔍 ", ""), searchEmpty.replace("🔍 ", ""), searchEmpty.replace("🔍", "❌"),
    expand.replace("📤", "❌"), originals.replace("0 summary", "1 summary"),
    search.replace("garden/roses.txt", " "), search.replace("garden/roses.txt", "a\nb"),
    search.replace("garden/roses.txt", "a\u2028b"), search + " " + search,
    `\`${searchEmpty}\``, " " + searchEmpty, "\t" + searchEmpty,
    "Note: " + searchEmpty, searchEmpty + " extra",
    "🔍 [ACP] No compressed blocks exist yet", "🔍 [ACP] No compressed blocks exist yet —",
    searchEmpty.replace("—", "-"), searchEmpty.replace("—", "–"),
    searchEmpty.replace("No compressed", "no compressed"),
    searchEmpty.replace("nothing to search.", "nothing to search!"),
    '🔍 [ACP] Found 0 block(s) for "garden/roses.txt":',
    '🔍 [ACP] No matches found for "garden/roses.txt".',
    "🔍 [ACP] No compressed blocks exist yet in this session — nothing to search.",
    "🔍 [ACP] No compressed blocks exist in other sessions — nothing to search.",
    expand + ", partial", range.replace("–", "-"), range.replace("m00005", "m00010"),
    range.replace("m00005", "m00000"), range.replace("3 item", "6 item"));
  for (const body of [blocks, listing, emptyBlocks, emptyListing, search, originals, searchEmpty, expand, range]) {
    reject(body.slice(0, -1), "Example\n" + body, "> " + body, "    " + body, "```\n" + body + "\n```",
      body + "\nmore", body + prefix + search, "---\n---\n" + body, "--- " + body);
  }
});

test("rejects unknown block metadata, malformed tokens and missing or malformed titles", () => {
  reject(listing.replace(surface, "unknown=value"), listing.replace(surface, "pack=default | "),
    listing.replace(surface, "pack=demohost=test"), listing.replace(surface, "host=test | pack=default"),
    listing.replace("T1:", "T4:"), listing.replace("512 (1", "NaN (1"),
    blocks.replace("7.8K", "7K"), blocks.replace("→512", "→1234"),
    blocks.replace("b7", "b0"), blocks.replace("(T1)", "(T9)"),
    blocks.replace("young", "unknown"), blocks.replace(" young", ""), blocks.replace("age=0", "age=-1"),
    blocks.replace("b3,b5", "b7"), blocks.replace("b3,b5", "b3,b3"), blocks.replace("b3,b5", "b3,"),
    blocks.replace("b3,b5", "m00003"), blocks.replace("b3,b5", ""), blocks.replace('    "Garden notes"\n', ""),
    blocks.replace('"Garden notes"', '""'), blocks.replace('notes"', "notes"), blocks.replace("15 msgs", "15 msgs ?"));
});

test("requires exact display and tier counts, with a footer only when truncated", () => {
  reject(listing.replace("2 of", "1 of"), listing.replace("of 3", "of 4"), listing.replace("\n2 of 3 shown.\n", ""),
    listing.replaceAll("3 blocks", "2 blocks").replace("of 3", "of 2"), listing.replace("b9", "b7"),
    listing.replace("(1 blocks)", "(2 blocks)"), listing.replace("(T2)", "(T1)"), listing.replace("(T2)", "(T3)"),
    blocks.replace("1 blocks", "2 blocks"), blocks.replace("[/acp-status]", "\n1 of 1 shown.\n[/acp-status]"));
});

test("falls back on unsafe numbers and long malformed lines", () => {
  for (const n of ["0", "01", "+2", "2.0", "9007199254740992", "9".repeat(100_000)]) {
    reject(search.replace("3 block", n + " block"), originals.replace("4 folded", n + " folded"),
      searchMiss.replace("17 block", n + " block"), blocks.replace("15 msgs", n + " msgs"));
    const whole = expand.replace("15 item", n + " item");
    // A cache miss with no covered messages returns the block summary and a zero count.
    if (n === "0") check({ kind: "expand", raw: whole, id: "b17", count: 0, full: false });
    else reject(whole);
  }
  reject(blocks.replace("age=0", "age=9007199254740992"), blocks.replace("7.8K→512", "7→".repeat(100_000)),
    blocks.replace("b3,b5", "b1,".repeat(100_000)), search.replace('txt":', "x".repeat(100_000)),
    listing.replace(surface, "host=billion-context 1.0." + "9".repeat(100_000) + "!"));
});

const mixedSearch = '🔍 [ACP] Found 5 block(s) for "spring":';
const zhSentence = "已向 `[garden]` 提供花园资料继续执行 `spring` 复查、浇水及状态采集。";
const enSentence = "Forwarded `[garden]` notes to continue `spring` review, watering, and status collection.";

test("parses the exact search miss and all hosted scopes, keeping queries and session ids in raw only", () => {
  check({ kind: "search-miss", raw: `\n${searchMiss}\n`, count: 17, originals: true });
  const query = '查找 "demo_password" 或 {"key":"🌹"}，路径 /a?name="rose":v2';
  for (const eol of ["\n", "\r\n"]) {
    for (const phase of ["streaming", "complete"] as const) {
      for (const session of ["", " in session pfa-archive_2026.1"]) {
        const scope = session ? { historical: true } : {};
        for (const [line, hasOriginals] of [[searchMiss, true], [summaryMiss, false]] as const) {
          const raw = prefix.replaceAll("\n", eol) + line.replace("demo-guid", query)
            .replace("block(s).", `block(s)${session}.`);
          const expected = { kind: "search-miss", count: 17, originals: hasOriginals, ...scope };
          const result = parseActivityNotice(raw + eol, phase);
          assert.deepEqual(result, { ...expected, raw: raw + eol });
          assert.deepEqual(activityNoticeSchema.parse({ ...result, query, sessionId: session }), result);
          for (const trailingMarkdown of [eol + zhSentence, eol.repeat(2) + enSentence]) {
            const body = parseActivityNotice(raw + trailingMarkdown, phase);
            assert.deepEqual(body, { ...expected, raw, trailingMarkdown });
            assert.equal(body.raw + body.trailingMarkdown, raw + trailingMarkdown);
          }
        }
      }
    }
  }
  for (const count of [0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(activityNoticeSchema.safeParse({ kind: "search-miss", raw: searchMiss, count, originals: true }).success, false);
  }
});

test("preserves literal quotes in queries and recognizes each foreign session suffix at its generated position", () => {
  for (const query of ['"garden"', 'key="red", "blue": iris', '测试"词"和 🌷!', 'a"b', "v1.5 (#1333): [ACP] › x?"]) {
    for (const session of ["", " in session pfa-old", " in session ses_1.test-2", " in session host:alpha"]) {
      const scope = session ? { historical: true as const } : {};
      check({
        kind: "search", count: 3, originals: false, query, ...scope,
        raw: `🔍 [ACP] Found 3 block(s) for "${query}"${session}:`,
      });
      check({
        kind: "search", count: 4, originals: true, query, ...scope,
        raw: `🔍 [ACP] Found 0 summary block(s) for "${query}"${session} — but 4 folded original(s) match:`,
      });
      check({
        kind: "search-empty", ...scope,
        raw: `🔍 [ACP] No compressed blocks exist yet${session} — nothing to search.`,
      });
    }
  }
});

const scopedMiss = summaryMiss.replace("block(s).", "block(s) in session pfa-private_24.");
const scopedEmpty = searchEmpty.replace("yet", "yet in session pfa-private_24");
const scopedHit = originals.replace(" — but", " in session pfa-private_24 — but");
const searchCases = [
  [mixedSearch, { count: 5, originals: false }],
  [scopedHit, { count: 4, originals: true, historical: true }],
  [searchMiss, { kind: "search-miss", count: 17, originals: true }],
  [scopedMiss, { kind: "search-miss", count: 17, originals: false, historical: true }],
  [searchEmpty, { kind: "search-empty" }],
  [scopedEmpty, { kind: "search-empty", historical: true }],
] as const;

test("combines every adjacent search pair in order with lossless raw, optional Markdown, and query-free entries", () => {
  for (const eol of ["\n", "\r\n"]) {
    for (const [line1, entry1] of searchCases) {
      for (const [line2, entry2] of searchCases) {
        for (const phase of ["streaming", "complete"] as const) {
          for (const gap of [eol, eol.repeat(2), eol + " \t" + eol]) {
            const raw = eol + line1 + gap + line2;
            const entries = [entry1, entry2];
            const batch = parseActivityNotice(raw + eol, phase);
            assert.deepEqual(batch, { kind: "search-batch", raw: raw + eol, entries });
            assert.deepEqual(activityNoticeSchema.parse(batch), batch);
            const trailingMarkdown = eol + zhSentence + eol.repeat(2) + enSentence;
            const mixed = parseActivityNotice(raw + trailingMarkdown, phase);
            assert.deepEqual(mixed, { kind: "search-batch", raw, trailingMarkdown, entries });
            assert.equal(mixed.raw + mixed.trailingMarkdown, raw + trailingMarkdown);
          }
        }
      }
    }
  }
  check({
    kind: "search-batch",
    raw: searchCases.map(([line]) => line).join("\r\n\n"),
    entries: searchCases.map(([, entry]) => entry),
  });
});

test("streams quoted queries and historical scopes without disclosing an unfinished first or subsequent search", () => {
  const quoted = '查找 "fake_password_rose" 和 "测试密钥" 🌹';
  for (const [line, start] of [
    [searchMiss.replace("demo-guid", quoted), "No b"],
    [scopedMiss.replace("demo-guid", 'password="fixture"'), 'matched "'],
    [searchMiss.replace("demo-guid", '测试"fake_password_rose"标点'), 'matched "'],
    [searchMiss.replace("demo-guid", 'fake_password "one" in notes'), 'matched "'],
    [mixedSearch.replace("spring", quoted), 'for "'],
    [mixedSearch.replace("spring", '{"account": "fake_password_rose"}'), 'for "'],
    [scopedHit.replace("白色 玫瑰", quoted), 'for "'],
    [scopedEmpty, " in session "],
  ] as const) {
    const firstChar = line.indexOf(start) + start.length;
    for (let i = 1; i < line.length; i++) {
      const partial = line.slice(0, i);
      assert.deepEqual(parsePendingSearchPrefix(partial), { kind: "search-pending", raw: partial });
      for (const eol of ["\n", "\r\n"]) {
        if (i >= firstChar) {
          const raw = eol + partial;
          const pending = parseActivityNotice(raw, "streaming");
          assert.deepEqual(pending, { kind: "search-pending", raw }, raw);
          assert.deepEqual(activityNoticeSchema.parse(pending), pending);
          assert.equal(parseActivityNotice(raw, "complete"), undefined, raw);
        }
        const raw = scopedEmpty + eol + searchMiss + eol.repeat(2) + partial;
        const batch = parseActivityNotice(raw, "streaming");
        assert.deepEqual(batch, {
          kind: "search-batch", raw, entries: [searchCases[5][1], searchCases[2][1]],
        }, raw);
        assert.equal(parseActivityNotice(raw, "complete"), undefined, raw);
      }
    }
    const full = parseActivityNotice(line, "complete");
    assert.ok(full && full.kind !== "search-pending");
    assert.equal(parsePendingSearchPrefix(line), undefined);
    assert.deepEqual(parseActivityNotice(line, "streaming"), full);
  }
  for (const eol of ["\n", "\r\n"]) {
    const marker = scopedMiss.replace("demo-guid", quoted);
    for (const raw of [marker, searchEmpty + eol + marker + eol + search]) {
      const body = eol + enSentence;
      for (let i = 0; i <= body.length; i++) {
        const text = raw + body.slice(0, i);
        const frame = parseActivityNotice(text, "streaming");
        assert.ok(frame?.kind === "search-miss" || frame?.kind === "search-batch");
        assert.equal(frame.raw + (frame.trailingMarkdown ?? ""), text);
      }
    }
  }
});

test("rejects forged scopes, broken punctuation, multiline queries, unsafe contexts, and malformed counts in both phases", () => {
  const badSessions = ["in other sessions", "in session  ", "in session current", "in session a b", "in session /tmp/demo", "in session s1,", "in session s1!"];
  for (const line of [
    ...badSessions.flatMap((invalid) => [
      searchMiss.replace("block(s).", `block(s) ${invalid}.`),
      scopedHit.replace("in session pfa-private_24", invalid),
      scopedEmpty.replace("in session pfa-private_24", invalid),
      mixedSearch.replace('":', `" ${invalid}:`),
    ]),
    ...["", "   ", "a\nb", "a\rb", "a\r\nb", "a\u2028b", "a\u2029b"].map((query) => searchMiss.replace("demo-guid", query)),
    searchMiss.replace("No blocks", "No block"),
    searchMiss.replace("17 block(s)", "0 block(s)"),
    searchMiss.replace("17 block(s)", "01 block(s)"),
    searchMiss.replace("17 block(s)", "9007199254740992 block(s)"),
    searchMiss.replace("17 block(s)", "17 blocks"),
    searchMiss.replace("active + folded-away", "active"),
    searchMiss.replace(" + the folded", " + folded"),
    searchMiss.replace("NOT visible", "visible"),
    searchMiss.replace("never-discussed.", "never-discussed!"),
    searchMiss + " extra",
    searchMiss + "\n🔍 [ACP] No blocks matched wrong",
    searchMiss + "\n" + searchMiss.slice(0, -3) + "\n",
    searchMiss + "\n\nExample: unmatched.",
    searchMiss + "\nError: upstream timeout.",
    searchMiss + "\n\n错误：无法连接。",
    searchMiss + "\n\n> quote",
    searchMiss + "\n\n    code",
    searchMiss + " " + searchMiss,
    "📤 " + searchMiss,
    "  " + searchMiss,
    "> " + searchMiss,
    "示例\n" + searchMiss,
    "```\n" + searchMiss + "\n```",
    "❌" + searchMiss.slice(2),
  ]) {
    assert.equal(parsePendingSearchPrefix(line), undefined, line);
    for (const phase of ["streaming", "complete"] as const) {
      assert.equal(parseActivityNotice(line, phase), undefined, line);
      assert.equal(parseActivityNotice(search + "\n" + line, phase), undefined, line);
    }
  }
  reject(searchMiss.slice(0, -1), searchMiss.replace('" among', " among"), searchMiss + "\r");
});

test("covers image listing, image restoration, range forms and derived-parent restores using only emitted first lines", () => {
  const none = "📤 [ACP] No restorable images right now — this request carries no indexed historical images (the client must resend history bytes for them to be indexed).";
  const list = "📤 [ACP] Restorable images (50):";
  const restored = "📤 [ACP] Restored 2 image(s) for m00120:";
  const derived = "📤 [ACP] Block b7 content — 0 item(s), full · read-only from derived session pfa-old (#1333)";
  const content = "📤 [ACP] Block b17 content — m00005–m00009 — 3 item(s)";
  for (const eol of ["\n", "\r\n"]) {
    for (const [line, fields] of [
      [none, { kind: "expand-images", count: 0 }],
      [list, { kind: "expand-images", count: 50 }],
      [restored, { kind: "expand-images", count: 2, ref: "m00120" }],
      [content, { kind: "expand", id: "b17", range: "m00005–m00009", full: true, count: 3 }],
      [range.replace("m00005–m00009", "M5–m09"), { kind: "expand", id: "b17", range: "M5–m09", full: true, count: 3 }],
      [derived, { kind: "expand", id: "b7", count: 0, full: true, derived: true }],
      [derived.replace("0 item(s), full", "2 item(s)"), { kind: "expand", id: "b7", count: 2, full: false, derived: true }],
    ] as const) {
      const raw = eol + line + eol;
      check({ raw, ...fields });
      assert.deepEqual(parseActivityNotice(raw, "streaming"), { raw, ...fields });
      reject(line.slice(0, -1), "    " + line, "> " + line, "Example\n" + line, line + " extra", line.replace("📤", "❌"));
    }
  }
  reject(
    none.replace("no indexed", "indexed"), list.replace("50", "51"), list.replace("50", "01"),
    restored.replace("m00120", "m00000"), restored.replace("m00120", "m12"), restored.replace("2 image", "0 image"),
    restored.replace("m00120", "b7"), restored.replace("2 image", "9007199254740992 image"),
    derived.replace("#1333", "#1334"), derived.replace("pfa-old", "pfa old"), derived.replace("pfa-old", "/tmp/archive"),
    range.replace("m00005", "m0"), range.replace("m00009", "m10000000"), range.replace("3 item", "0 item"),
    content.replace("m00005", "m00010"), content.replace("3 item", "6 item"), content + ", full",
  );
});

test("parses initial positive search receipts followed by normal Markdown while preserving exact slices", () => {
  for (const newline of ["\n", "\r\n"]) {
    for (const [headerLine, query, count, originalsFlag] of [
      [mixedSearch, "spring", 5, false],
      [originals, "白色 玫瑰", 4, true],
    ] as const) {
      for (const lead of ["", newline, prefix.replaceAll("\n", newline)]) {
        for (const body of [
          newline + zhSentence,
          newline + enSentence,
          newline + "`[garden]` 已收到资料，继续执行 `spring` 复查。",
          newline + "`garden/check.ts` is ready for `spring` review.",
          newline.repeat(2) + zhSentence,
          newline.repeat(2) + enSentence + newline.repeat(2) + "- Water `mint`" + newline + "- Check `iris`",
          newline + zhSentence + newline.repeat(2) + "接下来核对 `mint` 湿度。",
        ]) {
          const raw = lead + headerLine;
          const text = raw + body;
          const parsed = parseActivityNotice(text);
          const expected: ActivityNotice = {
            kind: "search",
            raw,
            trailingMarkdown: body,
            query,
            count,
            originals: originalsFlag,
          };
          assert.deepEqual(parsed, expected);
          assert.deepEqual(activityNoticeSchema.parse(parsed), expected);
          assert.equal(parsed.raw + parsed.trailingMarkdown, text);
        }
      }
    }
  }
});

test("keeps streaming growth after a complete search receipt folded without unnecessary fallback", () => {
  // Blank-line paragraph streaming from standalone receipt through growing body
  for (const raw of [mixedSearch, `${mixedSearch}\n`, `${mixedSearch}\n\n`]) {
    const parsed = parseActivityNotice(raw);
    assert.ok(parsed?.kind === "search");
    assert.equal(parsed.raw, raw);
    assert.equal(parsed.trailingMarkdown, undefined);
  }
  for (const trailing of [
    "\n\n已",
    "\n\n已向 ",
    "\n\n已向 `[garden",
    "\n\n已向 `[garden]` 提供花园资料",
    `\n\n${zhSentence}`,
    `\n\n${zhSentence}\n\n继续检查 \`min`,
    `\n\n${zhSentence}\n\n继续检查 \`mint\`。`,
  ]) {
    const parsed = parseActivityNotice(mixedSearch + trailing);
    assert.ok(parsed?.kind === "search", trailing);
    assert.equal(parsed.raw, mixedSearch);
    assert.equal(parsed.trailingMarkdown, trailing);
    assert.equal(parsed.raw + parsed.trailingMarkdown, mixedSearch + trailing);
  }

  // Single-newline streaming stays folded once the first sentence is complete
  for (const trailing of [
    "\n已向 `[garden]` 提供花园资料。",
    "\n已向 `[garden]` 提供花园资料。继续执行",
    "\n已向 `[garden]` 提供花园资料。继续执行 `spr",
    "\n已向 `[garden]` 提供花园资料。继续执行 `spring` 复查。",
    "\n已向 `[garden]` 提供花园资料。\n\n接下来核对 `wat",
    "\nForwarded `[garden]` notes.",
    "\nForwarded `[garden]` notes. ",
    "\nForwarded `[garden]` notes. Continuing `spr",
    "\nForwarded `[garden]` notes. Continuing `spring` review.",
  ]) {
    const parsed = parseActivityNotice(mixedSearch + trailing);
    assert.ok(parsed?.kind === "search", trailing);
    assert.equal(parsed.raw, mixedSearch);
    assert.equal(parsed.trailingMarkdown, trailing);
    assert.equal(parsed.raw + parsed.trailingMarkdown, mixedSearch + trailing);
  }
});

test("rejects ambiguous, malformed, cross-session, diagnostic or truncated mixed search texts", () => {
  const trailingMarkdown = `\n\n${zhSentence}`;
  assert.deepEqual(parseActivityNotice(searchEmpty + trailingMarkdown), {
    kind: "search-empty", raw: searchEmpty, trailingMarkdown,
  });
  check({
    kind: "search-batch", raw: `${mixedSearch}\n\n${searchEmpty}`,
    entries: [{ count: 5, originals: false }, { kind: "search-empty" }],
  });
  reject(
    // Examples, code blocks, quotes, indentation, embedded receipts
    `Example\n${mixedSearch}\n\n${zhSentence}`,
    `前文说明\n\n${mixedSearch}\n\n${zhSentence}`,
    `Inline ${mixedSearch}\n\n${zhSentence}`,
    `> ${mixedSearch}\n\n${zhSentence}`,
    `    ${mixedSearch}\n\n${zhSentence}`,
    `\`\`\`\n${mixedSearch}\n\`\`\`\n\n${zhSentence}`,
    `---\n---\n${mixedSearch}\n\n${zhSentence}`,
    `--- ${mixedSearch}\n\n${zhSentence}`,
    `${mixedSearch}\n\nExample: ${enSentence}`,
    `${mixedSearch}\n\n回执示例。`,
    `${mixedSearch}\nHere is an example.`,
    `${mixedSearch}\n\n\`\`\`ts\nconst a = 1;\n\`\`\``,
    `${mixedSearch}\n\`\`\`ts\nconst a = 1;\n\`\`\``,
    `${mixedSearch}\n\n~~~\nnotes\n~~~`,
    `${mixedSearch}\n\n> ${zhSentence}`,
    `${mixedSearch}\n> ${zhSentence}`,
    `${mixedSearch}\n\n    ${zhSentence}`,
    `${mixedSearch}\n    ${zhSentence}`,
    `${mixedSearch}\n ${zhSentence}`,
    `${mixedSearch}\n\n  b7 (T1)  7.8K→512  15 msgs`,
    `${mixedSearch}\n${zhSentence}\n\n\`\`\`txt\ncode\n\`\`\``,
    `${mixedSearch}\n${zhSentence}\n> quote`,
    `${mixedSearch}\n${zhSentence}\n    indented()`,
    // Other notices and errors / warnings
    `${mixedSearch}\n\n[acp-status]`,
    `${mixedSearch}\n\n📦 [ACP] Compre`,
    `${mixedSearch}\n\n🔍 [ACP`,
    `${mixedSearch}\n${zhSentence}\n${mixedSearch}`,
    `${mixedSearch}\n\nWarning: retry`,
    `${mixedSearch}\n\nError: failed`,
    `${mixedSearch}\n\n[System Error] busy`,
    `${mixedSearch}\n\n⚠ 告警`,
    `${mixedSearch}\n\n❌ 失败`,
    `${mixedSearch}\n\n告警：中断`,
    `${mixedSearch}\n\n报错：异常`,
    `${mixedSearch}\nError: failed.`,
    `${mixedSearch}\n告警：已中断。`,
    // Malformed, truncated, zero, or invalid session headers
    `${mixedSearch.slice(0, -1)}\n\n${zhSentence}`,
    `${mixedSearch} extra\n\n${zhSentence}`,
    `🔍 [ACP] Found 0 block(s) for "spring":\n\n${zhSentence}`,
    `🔍 [ACP] Found 5 block(s) for "spring" in other sessions:\n\n${zhSentence}`,
    `🔍 [ACP] Found 5 block(s) for "spring" across 2 sessions:\n\n${zhSentence}`,
    `🔍 [ACP] Found 0 summary block(s) for "spring" — but 0 folded original(s) match:\n\n${zhSentence}`,
    // Single-newline fragments, '\nmore', unclosed inline code, bad line breaks
    `${mixedSearch}\nmore`,
    `${originals}\nmore`,
    `${mixedSearch}\n\nmore`,
    `${mixedSearch}\n\nnext`,
    `${mixedSearch}\n\nmore\n`,
    `${mixedSearch}\nExtra trailing reply`,
    `${mixedSearch}\nPlain text`,
    `${mixedSearch}\n花园正在整理，`,
    `${mixedSearch}\n已向 \`[garden]\``,
    `${mixedSearch}\n已向 \`[garden 提供资料。`,
    `${mixedSearch}\n1. 复查 \`spring\`。`,
    `${mixedSearch}\n\`spring\`。`,
    `${mixedSearch}\n[garden] 已收到资料。`,
    `${mixedSearch}\n\n[garden] 已收到资料。`,
    `${mixedSearch}\n${zhSentence}\r下一行`,
    `${mixedSearch}\n${zhSentence}\u2028下一行`,
  );
  // Blank-line isolated ASCII word and single-newline non-code fragments stay rejected during streaming too.
  for (const raw of [
    `${mixedSearch}\nmore`,
    `${mixedSearch}\n\nmore`,
    `${mixedSearch}\n\nnext`,
    `${mixedSearch}\nExtra trailing reply`,
  ]) {
    assert.equal(parseActivityNotice(raw, "streaming"), undefined, raw);
  }
});

test("keeps sensitive single-newline streaming folded char-by-char and distinguishes streaming inline-code fragments", () => {
  // Case-insensitive fictional credential hints without affecting ordinary queries
  for (const query of [
    "fake_password_fixture", "fake_Password_Fixture", "fake_passwd_entry", "测试密码占位词",
    '{"token": "mock"}', "pwd=mock", "cookie: mock", "Authorization: mock",
  ]) {
    assert.equal(hasCredentialHint(query), true, query);
  }
  for (const query of ["spring", "garden/roses.txt", "cached tokens", "cache key"]) {
    assert.equal(hasCredentialHint(query), false, query);
  }

  // Every character frame of a normal body after a valid sensitive search header stays folded
  for (const [eol, headerLine, body] of [
    ["\n", '🔍 [ACP] Found 5 block(s) for "fake_password_fixture":', zhSentence],
    ["\r\n", '\r\n---\r\n\r\n🔍 [ACP] Found 0 summary block(s) for "fake_Password_Fixture" — but 3 folded original(s) match:', zhSentence],
    ["\n", '🔍 [ACP] Found 5 block(s) for "测试密码占位词":', enSentence],
  ] as const) {
    const chars = Array.from(body);
    for (let i = 1; i <= chars.length; i++) {
      const trailing = eol + chars.slice(0, i).join("");
      const text = headerLine + trailing;
      const parsed = parseActivityNotice(text, "streaming");
      assert.ok(parsed?.kind === "search", `frame ${i}`);
      assert.equal(parsed.raw, headerLine);
      assert.equal(parsed.trailingMarkdown, trailing);
      assert.equal(parsed.raw + parsed.trailingMarkdown, text);
    }
    // Diagnostics, quotes, examples and code blocks still fall back even for sensitive headers
    for (const bad of [`${eol}> quoted`, `${eol}Error: failed.`, `${eol}回执示例。`, `${eol}\`\`\`ts\ncode\n\`\`\``]) {
      assert.equal(parseActivityNotice(headerLine + bad, "streaming"), undefined, bad);
    }
  }

  // Ordinary single-newline prose starting with text + inline code stays folded while streaming, strict on complete
  for (const trailing of ["\n已向 `[garden", "\n已向 `[garden]`", "\r\n已向 `[garden", "\r\n已向 `[garden]`"]) {
    const text = mixedSearch + trailing;
    const streaming = parseActivityNotice(text, "streaming");
    assert.ok(streaming?.kind === "search", trailing);
    assert.equal(streaming.raw, mixedSearch);
    assert.equal(streaming.trailingMarkdown, trailing);
    assert.equal(parseActivityNotice(text, "complete"), undefined, trailing);
  }

  // Blank-line streaming keeps CJK and English word-with-space starts folded
  for (const trailing of ["\n\n已", "\n\nShared "]) {
    const parsed = parseActivityNotice(mixedSearch + trailing, "streaming");
    assert.ok(parsed?.kind === "search", trailing);
    assert.equal(parsed.raw, mixedSearch);
    assert.equal(parsed.trailingMarkdown, trailing);
  }

  // Ordinary emojis sharing high surrogates and normal prose mentioning error words stay folded
  const sensitiveHeader = '🔍 [ACP] Found 5 block(s) for "fake_password_fixture":';
  for (const [header, trailing] of [
    [mixedSearch, `\n\n${zhSentence} 🙂`],
    [mixedSearch, "\n已修正错误。🙂"],
    [mixedSearch, "\nNo errors were found. 🚀"],
    [sensitiveHeader, "\n已修正错误。"],
    [sensitiveHeader, "\nNo errors were found."],
    [sensitiveHeader, `\n${zhSentence} 🚀`],
  ] as const) {
    const text = header + trailing;
    const parsed = parseActivityNotice(text, "complete");
    assert.ok(parsed?.kind === "search", text);
    assert.equal(parsed.raw, header);
    assert.equal(parsed.trailingMarkdown, trailing);
  }
  // Standalone failure sentences and notice emojis still fall back
  for (const bad of ["\n\nRequest failed.", "\n\nFailed to save log.", "\n\n⚠ 传感器离线。", "\n\n❌ 搜索中止。"]) {
    assert.equal(parseActivityNotice(mixedSearch + bad, "complete"), undefined, bad);
    assert.equal(parseActivityNotice(sensitiveHeader + bad, "streaming"), undefined, bad);
  }
});

test("parses consecutive positive search receipts into a single search-batch with exact raw and ordered entries", () => {
  const sensitiveSearch = '🔍 [ACP] Found 5 block(s) for "fake_password_fixture":';
  const thirdSearch = '🔍 [ACP] Found 1 block(s) for "iris/water":';

  // Exact reported shape: leading LF + normal search + blank line + sensitive search + trailing LF
  const reportedShape = `\n${mixedSearch}\n\n${sensitiveSearch}\n`;
  for (const phase of ["streaming", "complete"] as const) {
    const parsed = parseActivityNotice(reportedShape, phase);
    assert.deepEqual(parsed, {
      kind: "search-batch",
      raw: reportedShape,
      entries: [
        { count: 5, originals: false },
        { count: 5, originals: false },
      ],
    });
    assert.deepEqual(activityNoticeSchema.parse(parsed), parsed);
    assert.equal("query" in parsed, false);
    assert.equal("trailingMarkdown" in parsed, false);
    assert.deepEqual(parsed.entries.map((entry) => Object.keys(entry).sort()), [["count", "originals"], ["count", "originals"]]);
  }

  // Old conflicting cases now parse positively as search-batch
  for (const [raw, entries] of [
    [`${mixedSearch}\n${mixedSearch}`, [{ count: 5, originals: false }, { count: 5, originals: false }]],
    [`${mixedSearch}\n\n${mixedSearch}`, [{ count: 5, originals: false }, { count: 5, originals: false }]],
    [`${mixedSearch}\n\n${originals}`, [{ count: 5, originals: false }, { count: 4, originals: true }]],
  ] as const) {
    const parsed = parseActivityNotice(raw, "complete");
    assert.deepEqual(parsed, { kind: "search-batch", raw, entries: [...entries] });
  }

  // LF / CRLF, single newline / blank lines, optional leading separator, trailing newlines, 2 and 3 headers
  for (const eol of ["\n", "\r\n"]) {
    const leads = ["", eol, prefix.replaceAll("\n", eol)];
    const seps = [eol, eol.repeat(2), `${eol} \t${eol}`];
    const tails = ["", eol, eol.repeat(2)];
    for (const lead of leads) {
      for (const sep of seps) {
        for (const tail of tails) {
          const raw2 = `${lead}${mixedSearch}${sep}${originals}${tail}`;
          const parsed2 = parseActivityNotice(raw2, "complete");
          assert.deepEqual(parsed2, {
            kind: "search-batch",
            raw: raw2,
            entries: [
              { count: 5, originals: false },
              { count: 4, originals: true },
            ],
          });

          const raw3 = `${lead}${mixedSearch}${sep}${sensitiveSearch}${eol}${thirdSearch}${tail}`;
          const parsed3 = parseActivityNotice(raw3, "complete");
          assert.deepEqual(parsed3, {
            kind: "search-batch",
            raw: raw3,
            entries: [
              { count: 5, originals: false },
              { count: 5, originals: false },
              { count: 1, originals: false },
            ],
          });
        }
      }
    }
  }

  // Followed by valid trailing Markdown (single-newline and blank-line, LF and CRLF, streaming and complete)
  for (const eol of ["\n", "\r\n"]) {
    for (const lead of ["", eol, prefix.replaceAll("\n", eol)]) {
      for (const sep of [eol, eol.repeat(2)]) {
        for (const body of [
          eol + zhSentence,
          eol + enSentence,
          eol.repeat(2) + zhSentence,
          eol.repeat(2) + enSentence + eol.repeat(2) + "- Water `mint`" + eol + "- Check `iris`",
        ]) {
          const raw = `${lead}${mixedSearch}${sep}${originals}`;
          const text = raw + body;
          for (const phase of ["streaming", "complete"] as const) {
            const parsed = parseActivityNotice(text, phase);
            assert.deepEqual(parsed, {
              kind: "search-batch",
              raw,
              trailingMarkdown: body,
              entries: [
                { count: 5, originals: false },
                { count: 4, originals: true },
              ],
            });
            assert.equal(parsed.raw + parsed.trailingMarkdown, text);
          }
        }
      }
    }
  }

  // Schema enforces >= 2 entries, positive safe counts, and strips/rejects invalid fields
  assert.equal(activityNoticeSchema.safeParse({ kind: "search-batch", raw: mixedSearch, entries: [] }).success, false);
  assert.equal(activityNoticeSchema.safeParse({ kind: "search-batch", raw: mixedSearch, entries: [{ count: 5, originals: false }] }).success, false);
  assert.equal(activityNoticeSchema.safeParse({
    kind: "search-batch", raw: mixedSearch, entries: [{ count: 0, originals: false }, { count: 5, originals: false }],
  }).success, false);
  assert.equal(activityNoticeSchema.safeParse({
    kind: "search-batch", raw: mixedSearch, entries: [{ count: 5, originals: false }, { count: 9007199254740992, originals: false }],
  }).success, false);
  assert.equal(activityNoticeSchema.safeParse({
    kind: "search-batch", raw: mixedSearch, trailingMarkdown: 123, entries: [{ count: 5, originals: false }, { count: 2, originals: true }],
  }).success, false);
  assert.deepEqual(activityNoticeSchema.parse({
    kind: "search-batch",
    raw: reportedShape,
    entries: [
      { count: 5, originals: false, query: "should_strip" },
      { count: 4, originals: true, query: "fake_password_fixture" },
    ],
  }), {
    kind: "search-batch",
    raw: reportedShape,
    entries: [
      { count: 5, originals: false },
      { count: 4, originals: true },
    ],
  });
});

test("keeps growing second and subsequent search headers folded during streaming without leaking queries or inflating counts, while rejecting incomplete headers on complete", () => {
  const sensitiveH1 = '🔍 [ACP] Found 5 block(s) for "fake_password_first":';
  const sensitiveH2 = '🔍 [ACP] Found 5 block(s) for "fake_password_second":';
  const sensitiveOrig = '🔍 [ACP] Found 0 summary block(s) for "fake_passwd_orig" — but 3 folded original(s) match:';

  // Growing 2nd header after 1 complete header (normal+sensitive, sensitive+normal, blocks+originals, LF & CRLF)
  for (const [lead, h1, sep, h2, e1, e2] of [
    ["\n", mixedSearch, "\n\n", sensitiveH2, { count: 5, originals: false }, { count: 5, originals: false }],
    ["\r\n", sensitiveH1, "\r\n\r\n", mixedSearch, { count: 5, originals: false }, { count: 5, originals: false }],
    ["", mixedSearch, "\n", sensitiveOrig, { count: 5, originals: false }, { count: 3, originals: true }],
    ["\n---\n", sensitiveOrig, "\n\n", sensitiveH2, { count: 3, originals: true }, { count: 5, originals: false }],
  ] as const) {
    // Check both UTF-16 slice (how some stream harnesses slice) and codepoint-by-codepoint growth
    const tail = sep + h2;
    for (let i = 1; i < tail.length; i++) {
      const text = lead + h1 + tail.slice(0, i);
      const streaming = parseActivityNotice(text, "streaming");
      assert.ok(streaming?.kind === "search", `expected folded single search during streaming at ${i}: ${JSON.stringify(text)}`);
      assert.equal(streaming.raw, text);
      assert.equal(streaming.trailingMarkdown, undefined);
      assert.equal(streaming.count, e1.count);
      assert.equal(streaming.originals, e1.originals);

      // Once any character of h2 has started (past separator), mark pendingSearch to hide H1 query and reject on complete
      if (i > sep.length) {
        assert.equal(streaming.pendingSearch, true, `streaming must set pendingSearch at ${i}`);
        assert.equal(parseActivityNotice(text, "complete"), undefined, `complete must reject partial h2 at ${i}: ${JSON.stringify(text)}`);
      } else {
        assert.equal("pendingSearch" in streaming, false, `separator-only frame must not set pendingSearch at ${i}`);
      }
    }
    // Standalone H1 keeps pendingSearch omitted, and schema rejects pendingSearch: false
    const standalone = parseActivityNotice(lead + h1, "complete");
    assert.ok(standalone?.kind === "search");
    assert.equal("pendingSearch" in standalone, false);
    assert.equal(activityNoticeSchema.safeParse({ ...standalone, pendingSearch: false }).success, false);
    // At exact completion of h2, promotes to search-batch with 2 entries
    const doneText = lead + h1 + tail;
    for (const phase of ["streaming", "complete"] as const) {
      assert.deepEqual(parseActivityNotice(doneText, phase), {
        kind: "search-batch",
        raw: doneText,
        entries: [e1, e2],
      });
    }
  }

  // Growing 3rd header after 2 complete headers does not inflate count from 2 to 3 until complete
  const batchPrefix = `\n${mixedSearch}\n\n${sensitiveH2}`;
  const thirdTail = `\n\n${sensitiveOrig}`;
  for (let i = 1; i < thirdTail.length; i++) {
    const text = batchPrefix + thirdTail.slice(0, i);
    const streaming = parseActivityNotice(text, "streaming");
    assert.ok(streaming?.kind === "search-batch", `expected 2-entry search-batch at ${i}`);
    assert.equal(streaming.raw, text);
    assert.equal(streaming.trailingMarkdown, undefined);
    assert.deepEqual(streaming.entries, [
      { count: 5, originals: false },
      { count: 5, originals: false },
    ]);
    if (i > 2) {
      assert.equal(parseActivityNotice(text, "complete"), undefined, `complete must reject partial h3 at ${i}`);
    }
  }
  const doneThree = batchPrefix + thirdTail;
  assert.deepEqual(parseActivityNotice(doneThree, "complete"), {
    kind: "search-batch",
    raw: doneThree,
    entries: [
      { count: 5, originals: false },
      { count: 5, originals: false },
      { count: 3, originals: true },
    ],
  });

  // Sensitive search-batch keeps trailing prose folded char-by-char across LF and CRLF streaming (including bare \r before \n)
  for (const [eol, bodySep, body] of [
    ["\n", "\n", zhSentence],
    ["\n", "\n\n", zhSentence],
    ["\r\n", "\r\n", enSentence],
    ["\r\n", "\r\n\r\n", enSentence],
  ] as const) {
    const batchHead = `${eol}${mixedSearch}${eol.repeat(2)}${sensitiveH2}`;
    const bodyTail = bodySep + body;
    for (let i = 1; i <= bodyTail.length; i++) {
      const text = batchHead + bodyTail.slice(0, i);
      const parsed = parseActivityNotice(text, i === bodyTail.length ? "complete" : "streaming");
      assert.ok(parsed?.kind === "search-batch", `sensitive batch body frame ${i}`);
      assert.equal(parsed.raw + (parsed.trailingMarkdown ?? ""), text);
    }
    // Bare trailing \r is rejected in complete phase
    assert.equal(parseActivityNotice(`${batchHead}\r`, "complete"), undefined);
  }

  // Streaming trailing half-CRLF in body stays folded with lossless trailingMarkdown; complete, middle CR, double CR and diagnostics still fall back
  const sensitiveBatchHead = `\n${mixedSearch}\n\n${sensitiveH2}`;
  for (const halfBody of ["\n\n已完成。\r", "\r\n完成。\r\n\r"]) {
    const halfText = sensitiveBatchHead + halfBody;
    const streamingHalf = parseActivityNotice(halfText, "streaming");
    assert.ok(streamingHalf?.kind === "search-batch", `streaming half-CRLF should fold: ${JSON.stringify(halfBody)}`);
    assert.equal(streamingHalf.raw, sensitiveBatchHead);
    assert.equal(streamingHalf.trailingMarkdown, halfBody);
    assert.equal(streamingHalf.raw + streamingHalf.trailingMarkdown, halfText);

    const nextFrameText = `${halfText}\n`;
    for (const phase of ["streaming", "complete"] as const) {
      const completedLf = parseActivityNotice(nextFrameText, phase);
      assert.ok(completedLf?.kind === "search-batch", `${phase} after LF should fold`);
      assert.equal(completedLf.raw, sensitiveBatchHead);
      assert.equal(completedLf.trailingMarkdown, `${halfBody}\n`);
    }

    assert.equal(parseActivityNotice(halfText, "complete"), undefined, `complete must reject bare trailing CR: ${JSON.stringify(halfBody)}`);
  }
  for (const badCrBody of [
    "\n\n已完成。\r\r",
    "\r\n完成。\r\n\r\r",
    "\n\n已完成。\r下一行",
    "\n\n已完成。\r下一行\r",
    "\n\nError: failed.\r",
    "\r\n报错：异常\r",
  ]) {
    for (const phase of ["streaming", "complete"] as const) {
      assert.equal(parseActivityNotice(sensitiveBatchHead + badCrBody, phase), undefined, `${phase} must reject: ${JSON.stringify(badCrBody)}`);
    }
  }

  // Both the empty result and the optional foreign-session suffix are real prefixes.
  for (const partial of [
    `${mixedSearch}\n\n🔍 [ACP] No compressed blocks`,
    `${mixedSearch}\n\n🔍 [ACP] Found 5 block(s) for "spring" in`,
  ]) {
    assert.deepEqual(parseActivityNotice(partial, "streaming"), {
      kind: "search", raw: partial, count: 5, originals: false, query: "spring", pendingSearch: true,
    });
    assert.equal(parseActivityNotice(partial, "complete"), undefined);
  }
  // Non-strict or invalid streaming prefixes after a complete header fall back immediately
  for (const badPartial of [
    `${mixedSearch}\n\n🔍 [ACP] No matches found`,
    `${mixedSearch}\n\n🔍 [ACP] Found 0 block(s) for "spring"`,
    `${mixedSearch}\n\n🔍 [ACP] Found 01`,
    `${mixedSearch}\n\n🔍 [ACP] Found 9007199254740992`,
    `${mixedSearch}\n\n🔍 [ACP] Found 5 block(s) for "   "`,
    `${mixedSearch}\n\n🔍 [ACP] Found 5 block(s) for "spring" (session`,
    `${mixedSearch}\n\n🔍 [ACP] Found 5 block(s) for "spring": extra`,
    `${mixedSearch}\n\n🔍 [ACP] Found 0 summary block(s) for "spring" — but 0`,
    `${mixedSearch}\n\n🔍 [ACP] Found 0 summary block(s) for "spring" — but 9007199254740992`,
    `${mixedSearch}\n\n🔍 [ACP] Found 5 block(s) for "spring"\nnext`,
    `${mixedSearch}\n\n🔍 random note`,
    `${mixedSearch}\n  🔍 [ACP] Found 5`,
  ]) {
    assert.equal(parseActivityNotice(badPartial, "streaming"), undefined, `streaming should reject: ${badPartial}`);
    assert.equal(parseActivityNotice(badPartial, "complete"), undefined, `complete should reject: ${badPartial}`);
  }
});

test("rejects malformed, diagnostic, quoted, example, cross-session, embedded or unsafe search-batch inputs", () => {
  const sensitiveSearch = '🔍 [ACP] Found 5 block(s) for "fake_password_fixture":';
  const batch = `${mixedSearch}\n\n${originals}`;
  const sensitiveBatch = `${mixedSearch}\n\n${sensitiveSearch}`;

  for (const phase of ["streaming", "complete"] as const) {
    const hit = { count: 5, originals: false };
    const empty = { kind: "search-empty" };
    for (const [raw, entries] of [
      [`${mixedSearch}\n\n${searchEmpty}`, [hit, empty]],
      [`${searchEmpty}\n\n${mixedSearch}`, [empty, hit]],
      [`${searchEmpty}\n\n${searchEmpty}`, [empty, empty]],
    ] as const) {
      assert.deepEqual(parseActivityNotice(raw, phase), { kind: "search-batch", raw, entries });
    }
    for (const bad of [
      // Leading wrappers / quotes / examples / double separators / indentation
      `Example:\n${batch}`,
      `回执示例：\n${batch}`,
      `> ${batch}`,
      `    ${batch}`,
      `\`\`\`\n${batch}\n\`\`\``,
      `---\n---\n${batch}`,
      `--- ${batch}`,
      `前文说明\n\n${batch}`,
      // Mid-batch separator, bare CR, indentation, same-line concatenation
      `${mixedSearch}\n\n---\n\n${originals}`,
      `${mixedSearch}\r${originals}`,
      `${mixedSearch}\n  ${originals}`,
      `${mixedSearch}\n\t${originals}`,
      `${mixedSearch} ${originals}`,
      `${mixedSearch} \n${originals}`,
      `${batch} extra`,
      `${batch}\r${zhSentence}`,
      // Malformed / zero / invalid session headers in batch
      `${mixedSearch}\n\n🔍 [ACP] Found 0 block(s) for "spring":`,
      `${mixedSearch}\n\n🔍 [ACP] Found 0 summary block(s) for "spring" — but 0 folded original(s) match:`,
      `${mixedSearch}\n\n🔍 [ACP] Found 5 block(s) for "spring" in other sessions:`,
      `${mixedSearch}\n\n🔍 [ACP] Found 5 block(s) for "spring" across 2 sessions:`,
      `${mixedSearch}\n\n🔍 [ACP] Found 5 block(s) for "spring" (session other-1):`,
      `${mixedSearch}\n\n🔍 [ACP] No matches found for "spring".`,
      `${mixedSearch}\n\n🔍 [ACP] Found 5 block(s) for "   ":`,
      `${mixedSearch}\n\n🔍 [ACP] Found 9007199254740992 block(s) for "spring":`,
      `${mixedSearch}\n\n🔍 [ACP] Found ${"9".repeat(100_000)} block(s) for "spring":`,
      `${mixedSearch}\n\n${mixedSearch.replace('spring":', `spring" ${"x".repeat(100_000)}`)}`,
      // Other notices, embedded notices in body, errors, warnings, quotes, code fences, examples after batch
      `${batch}\n\n[acp-status]\nCOMPRESSED — 1 blocks | 1.0K original → 0.2K summary\n[/acp-status]`,
      `${batch}\n\n📦 [ACP] Compressed m00001–m00020 → 1 block(s), ~120 tokens saved.] folded at 2032-06-18 14:27:53`,
      `${batch}\n\n📤 [ACP] Block b17 content — 15 item(s)`,
      `${batch}\n\n${zhSentence}\n\n${mixedSearch}`,
      `${batch}\n\nError: upstream failed.`,
      `${batch}\n\nWarning: retry later.`,
      `${batch}\n\n[System Error] overloaded`,
      `${batch}\n\n⚠ 告警`,
      `${batch}\n\n❌ 搜索失败`,
      `${batch}\n\n报错：异常`,
      `${batch}\n\nRequest failed.`,
      `${batch}\n\n> ${zhSentence}`,
      `${batch}\n\n    ${zhSentence}`,
      `${batch}\n\n\`\`\`ts\nconst x = 1;\n\`\`\``,
      `${batch}\n\nExample: ${enSentence}`,
      `${batch}\n\n回执示例。`,
      `${sensitiveBatch}\n\nError: upstream failed.`,
      `${sensitiveBatch}\n\n> ${zhSentence}`,
      `${sensitiveBatch}\n\n回执示例。`,
      `${sensitiveBatch}\n\n\`\`\`ts\nconst x = 1;\n\`\`\``,
      // Ordinary non-sensitive batch rejects weak fragments
      `${batch}\nmore`,
      `${batch}\n\nmore`,
      `${batch}\nExtra trailing reply`,
    ]) {
      assert.equal(parseActivityNotice(bad, phase), undefined, `${phase}: ${bad.slice(0, 120)}`);
    }
  }

  // Long unclosed 2nd header is rejected on complete without backtracking
  assert.equal(parseActivityNotice(`${mixedSearch}\n\n${mixedSearch.replace('spring":', "x".repeat(100_000))}`, "complete"), undefined);

  // Ordinary non-sensitive single-newline partial inline code splits by phase (same as single search)
  const partialBatchBody = `${batch}\n已向 \`[garden]\``;
  assert.equal(parseActivityNotice(partialBatchBody, "complete"), undefined);
  const streamingPartial = parseActivityNotice(partialBatchBody, "streaming");
  assert.ok(streamingPartial?.kind === "search-batch");
  assert.equal(streamingPartial.raw, batch);
  assert.equal(streamingPartial.trailingMarkdown, "\n已向 `[garden]`");
});
