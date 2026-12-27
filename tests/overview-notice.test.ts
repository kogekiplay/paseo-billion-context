import assert from "node:assert/strict";
import test from "node:test";
import { overviewNoticeSchema, parseOverviewNotice, type OverviewNotice } from "../client/overview-notice.ts";
import { staleCause } from "./fixtures/failure.ts";
import { historyOverview } from "./fixtures/history-diagnostics.ts";
import {
  climbing, completedNative, dead, falling, heavyOverview, largeOverview, pendingNative, plateau, ready,
  sampleOverview, startedHeavy, uncovered, underHarvest, waiting,
} from "./fixtures/overview.ts";

const title = "📊 [ACP] acp_status result:";
const sample = sampleOverview;

test("parses the 0.1.219 overview and preserves the entire input including Markdown and CRLF", () => {
  for (const raw of [sample, `\n---  \n \n${title}\n${sample}\n`.replaceAll("\n", "\r\n"), "---\n" + sample]) {
    const expected: OverviewNotice = {
      raw, surface: "pack=example | host=billion-context 0.1.219 (a1b2c3d4)",
      tool: { tokens: "1303.8K", percent: 100 },
      text: { tokens: "7", percent: 0 },
      summaries: { tokens: "386", percent: 0 },
      top: [{ name: "exec", percent: 100 }, { name: "text", percent: 0 }],
      blocks: {
        total: 1, original: "1.2K", summary: "386",
        rows: [{ id: "b7", tier: "T2", original: "1.2K", summary: "386", count: 16, topic: "demo planetarium catalog (#8046)" }],
      },
      billed: { input: 21457, estimated: 1325700, ratio: "0.0×", bounded: false },
      analysis: { commits: 5, tokens: "263K", injects: 0, duration: "3m" },
      nudge: "idle",
      ranges: {
        total: 1, rows: [{ range: "m00027–m00028", count: 2, tokens: "728.4K", toolPercent: 100, textPercent: 0 }],
      },
      storage: "sqlite", pckOff: true,
    };
    assert.deepEqual(parseOverviewNotice(raw), expected);
    assert.deepEqual(overviewNoticeSchema.parse(expected), expected);
  }
});

const empty = `[acp-status]
CONTEXT BREAKDOWN
  0 tool (0%) | 0 text (0%) | 0 summaries (0%)

COMPRESSED BLOCKS
  No compressed blocks.
[/acp-status]`;

const pathsNotice = (requests: number | string, paths: number | string, top: string) =>
  `UNRECOGNIZED PATHS (instance-level): ${requests} request(s) to ${paths} path(s) matched no known protocol `
  + "(/chat/completions, /llm_raw_chat, /v1/messages, /responses, …) since instance start — "
  + `they were relayed byte-for-byte and CANNOT be compressed (${top}). `
  + "If you expected compression here, that endpoint's path is not in bili's protocol table. "
  + "Exact per-path counts: the unrecognizedPaths field of GET /__bili/stats.";
const withPaths = (overview: string, notice: string) => overview.replace("\n[/acp-status]", `\n\n${notice}\n[/acp-status]`);
const tenPaths = Array.from({ length: 10 }, (_, index) => `/demo/${index}×2`).join(", ");

const unknownRefs = `FOLD BASE GENERATION MISMATCH — last compress failure: ${staleCause}. The refs that failed do not exist in this session's current ref space; the Compressible-ranges list above was re-derived from the current view — compress only ranges it lists. If refs keep failing, start a fresh conversation.`;

test("keeps the last unknown-ref warning independent of PCK, path counts and other diagnostics", () => {
  const traffic = pathsNotice(8, 2, "/demo/catalog×6, /bili/https://<host>/demo/index×2");
  for (const base of [sample, heavyOverview, largeOverview]) {
    const status = withPaths(base.replace("STORAGE —", unknownRefs + "\n\nSTORAGE —"), traffic);
    for (const raw of [status, (`---\n\n${title}\n${status}\n`).replaceAll("\n", "\r\n")]) {
      const parsed = parseOverviewNotice(raw);
      assert.deepEqual(parsed, {
        ...parseOverviewNotice(base), raw, unknownRefs: true, pckOff: true, unrecognizedPaths: { requests: 8, paths: 2 },
      });
      assert.deepEqual(overviewNoticeSchema.parse(parsed), parsed);
      assert.doesNotMatch(JSON.stringify({ ...parsed, raw: undefined }), /demo\/|<host>|stale-ref/);
    }
  }
});

test("only accepts the exact stale-ref status paragraph once and in wire order", () => {
  const valid = sample.replace("STORAGE —", unknownRefs + "\n\nSTORAGE —");
  const parsed = parseOverviewNotice(valid);
  assert.equal(parsed?.unknownRefs, true);
  assert.equal(parsed?.deadRefs, undefined);
  assert.equal(overviewNoticeSchema.safeParse({ ...parsed, unknownRefs: "/demo/catalog" }).success, false);
  for (const raw of [
    valid.replace(staleCause, "stale-ref"), valid.replace(staleCause, "substrate-destruction"),
    valid.replace("another generation", "a model switch"), valid.replace("current view", "last compression check"),
    valid.replace(unknownRefs, unknownRefs.slice(0, -1)), valid.replace(unknownRefs, unknownRefs + "\nWarning"),
    valid.replace(unknownRefs, unknownRefs + "\n\n" + unknownRefs),
    valid.replace(unknownRefs, "COMPRESS CIRCUIT BREAKER: ARMED\n\n" + unknownRefs),
    sample.replace("PCK SELF", unknownRefs + "\n\nPCK SELF"), sample.replace("Nudge:", unknownRefs + "\n\nNudge:"),
    valid.replace("prompt_cache_key", "other_key"), withPaths(valid, pathsNotice(4, 1, "/demo×2")),
    withPaths(valid, pathsNotice(2, 1, "/demo?path×2")), "comment\n" + valid, valid + "\nreply",
  ]) assert.equal(parseOverviewNotice(raw), undefined);
});

const restores = "RETRIEVAL QUALITY — whole-block restores: 8 total";
const quality = restores + ", 1 had a cheaper precise path available (13%)";

test("keeps retrieval quality independent of other diagnostics and preserves the original overview", () => {
  for (const [line, retrievalQuality] of [
    [restores, { total: 8 }],
    [quality, { total: 8, precise: 1, percent: 13 }],
    [quality.replace("8 total", "201 total").replace("13%", "0%"), { total: 201, precise: 1, percent: 0 }],
    [quality.replace("8 total", "1 total").replace("13%", "100%"), { total: 1, precise: 1, percent: 100 }],
    // Upstream divides first, so (29 / 200) * 100 lands just below 14.5.
    [quality.replace("8 total, 1", "200 total, 29").replace("13%", "14%"), { total: 200, precise: 29, percent: 14 }],
    [restores.replace("8 total", "9007199254740991 total"), { total: Number.MAX_SAFE_INTEGER }],
  ] as const) {
    const raw = empty.replace("[/acp-status]", `\n${line}\n[/acp-status]`);
    const expected = { ...parseOverviewNotice(empty), raw, retrievalQuality };
    assert.deepEqual(parseOverviewNotice(raw), expected);
    assert.deepEqual(overviewNoticeSchema.parse(expected), expected);
  }

  const base = withPaths(largeOverview.replace("STORAGE —", `${pendingNative}\n\n${unknownRefs}\n\nSTORAGE —`),
    pathsNotice(1, 1, "/demo×1"));
  const status = base.replace("STORAGE —", `${quality}\n\nSTORAGE —`);
  const raw = `---\n\n${title}\n${status}\n`.replaceAll("\n", "\r\n");
  assert.deepEqual(parseOverviewNotice(raw), {
    ...parseOverviewNotice(base), raw, retrievalQuality: { total: 8, precise: 1, percent: 13 },
  });
});

test("rejects altered, truncated, repeated or misplaced retrieval quality sections", () => {
  for (const line of [
    restores.slice(0, -1), quality.slice(0, -1), quality.split(" (")[0], quality.replace("available", "used"),
    restores + " (13%)", quality + " EXTRA", quality + "\nUNKNOWN", "UNKNOWN\n\n" + quality,
    quality + "\n\n" + restores, quality + "\n\n" + unknownRefs, quality + "\n\n" + dead,
    quality.replace("8 total, 1", "201 total, 202").replace("13%", "100%"),
    ...["0", "-1", "08", "8.0", "9007199254740992"].map(value => restores.replace("8 total", value + " total")),
    ...["0", "-1", "01", "1.0", "9007199254740992"].map(value => quality.replace("1 had", value + " had")),
    ...["0", "12", "013", "13.0", "101"].map(value => quality.replace("13%", value + "%")),
  ]) assert.equal(parseOverviewNotice(sample.replace("STORAGE —", `${line}\n\nSTORAGE —`)), undefined, line);
  assert.equal(parseOverviewNotice(sample.replace("PCK SELF", `${quality}\n\nPCK SELF`)), undefined);
});

test("requires paired precise counts and correctly rounded percentages in the retrieval quality schema", () => {
  const base = parseOverviewNotice(empty);
  for (const retrievalQuality of [
    {}, { total: 0 }, { total: 1.5 }, { total: Number.MAX_SAFE_INTEGER + 1 }, { total: 1, extra: true },
    { total: 8, precise: 1 }, { total: 8, percent: 13 }, { total: 8, precise: 0, percent: 0 },
    { total: 8, precise: 1.5, percent: 19 }, { total: 8, precise: 1, percent: 12 },
    { total: 201, precise: 202, percent: 100 }, { total: 8, precise: 1, percent: 12.5 },
  ]) assert.equal(overviewNoticeSchema.safeParse({ ...base, retrievalQuality }).success, false, JSON.stringify(retrievalQuality));
});

const archive = historyOverview.slice(historyOverview.indexOf("PRE-COMPACTION ARCHIVE"), historyOverview.indexOf("\n\nCOMPRESSION CONFLICTS"));
const conflicts = historyOverview.slice(historyOverview.indexOf("COMPRESSION CONFLICTS"), historyOverview.indexOf("\n\nPCK SELF"));
const [ledger, fix] = conflicts.split("\n\n");
const [header, bulk, single, advice] = ledger.split("\n");
const historicalAdvice = "All events above are UNCONFIRMED signals older than 7 days (historical stock): history changes were observed but their cause was never identified, and no second compressor is confirmed. If the affected sessions are gone, clear this ledger — Web UI conflict banner / session page, or POST /__bili/conflicts/clear?session=<id>.";
const afterStorage = (section: string) => sample.replace("PCK SELF", `${section}\n\nPCK SELF`);

const signedIdle = "Nudge: idle — growth -289274.6242928495 < floor 22500, ready: T1 115945, blocked: T1 (cadence)";
const withNudge = (line: string) => sample.replace(/^Nudge: .+$/m, line);

test("validates signed metered growth in idle, ACTIVE and absorbed-debt reports", () => {
  for (const line of [
    signedIdle, signedIdle.replace("-289274.6242928495", "-630366.454274732"),
    "Nudge: idle — max compressible 100 < threshold 1000; growth -0.125 < floor 200.25",
    "Nudge: idle — max compressible 200, growth 123.456, ready: T1 200, blocked: T1 (cadence)",
    "Nudge: idle — growth 75.5 + absorbed 600.25 held (single abort, #5293) < floor 350",
    "Nudge: idle — growth -25.5 + absorbed 310.75 across 3 aborts < floor 350",
    "Nudge: ACTIVE — T1 effective 35000 >= 30000, growth 24500.125, usage 61%",
    "Nudge: ACTIVE — T1 effective 81000 >= 30000, growth -0.000001, usage 55%",
  ]) {
    for (const nl of ["\n", "\r\n"]) {
      const raw = (title + "\n" + withNudge(line) + "\n").replaceAll("\n", nl);
      assert.deepEqual(parseOverviewNotice(raw), {
        ...parseOverviewNotice(sample), raw, nudge: line.startsWith("Nudge: idle") ? "idle" : "active",
      }, line);
    }
  }
});

test("rejects invalid decimals, impossible gates, altered cadence and partial active templates", () => {
  for (const value of [
    "", "-0", "-.5", "+1", "1.", "-01.1", "3.00", "1.20", "-1e3", "1,5", "1.2.3", "Infinity", "NaN",
    "9007199254740992", "-0.12345678901234567891", "0." + "3".repeat(100_000),
  ]) {
    assert.equal(parseOverviewNotice(withNudge(signedIdle.replace("-289274.6242928495", value))), undefined);
    assert.equal(parseOverviewNotice(withNudge(`Nudge: ACTIVE — T1 effective 500 >= 100, growth ${value}, usage 70%`)), undefined);
  }
  for (const line of [
    signedIdle.replace("T1 (cadence)", "T2 (cadence)"), signedIdle.replace("115945", "115945.5"),
    signedIdle.replace("115945", "115945, T1 5"), signedIdle.replace("-289274.6242928495", "22500"),
    signedIdle.replace("22500", "-22500"), signedIdle + " extra", signedIdle + "\nPRESSURE NOTE: incomplete",
    "Nudge: idle — growth 1 + absorbed 5 across 1 aborts < floor 99",
    "Nudge: ACTIVE — T2 distill ready: 3 tier-2 blocks >= tier3Trigger 3 (3000 tokens), usage 82%",
  ]) assert.equal(parseOverviewNotice(withNudge(line)), undefined, line);
});

const lowMass = "PRESSURE NOTE: billed input sits at 67% of the 120000-token window while max compressible mass is only "
  + "~500 tokens — little left to fold. Repeated small folds rewrite the prefix (forfeiting cache hits) while reclaiming "
  + "almost nothing; continue the task instead of folding again unless pressure climbs further.";

test("distinguishes complete pressure and escalation decisions and the separate low-mass note", () => {
  const ordinary = "Nudge: idle — max compressible 500 < threshold 2000; growth -123.5 < floor 500";
  const high = "Nudge: ACTIVE — EMERGENCY T1: max effective pending 50000, usage 102%";
  const escalation = "Nudge: ACTIVE — ESCALATION T2 distill: usage 71% in the escalation band (>= 70%), 6 tier-1 blocks "
    + "(31000 tokens) >= half of T1 threshold 25000 (T1 effective 0, T3 0) [escalation band]";
  for (const [line, pressure] of [
    [high, "emergency"], [ordinary + "\n" + lowMass, "lowMass"], [escalation, "escalation"],
    ["Nudge: ACTIVE — OVER-LIMIT T3 distill: max pending 10000 (T1 effective 5, T2 20, T3 10000), usage 86%", "overLimit"],
    [ordinary + "; in escalation band (usage >= 70%) but T2 120 / T3 480 pending < half of T1 threshold 1000 — no distill target to name", "escalation"],
    ["Nudge: idle — OVER-LIMIT: usage 80% but no tier has effective compressible content (T1 effective 0, T2 0, T3 0) — nudge suppressed to avoid offering ranges below minCompressRange", "overLimit"],
  ]) assert.equal(parseOverviewNotice(withNudge(line))?.pressure, pressure, line);
  for (const line of [
    high + "\n" + lowMass, high + " ERROR", ordinary + "\n" + lowMass.slice(0, -1),
    ordinary + "\n" + lowMass.replace("67%", "59%"), ordinary + "\n\n" + lowMass, escalation.replace("T3 0", "T2 0"),
    escalation.replace(" [escalation band]", ""), escalation.replace("target", "advice") + " more",
  ]) assert.equal(parseOverviewNotice(withNudge(line)), undefined);
});

const adviceRouting = "If this destination is your relay/account pool, its prefix-cache affinity for the listed sessions may degrade until restart.";
const routingLine = (origin: string, model = "", confirmations = 1, sessions: string[] = []) =>
  `CACHE ROUTING KEY BLOCKED (instance-level): upstream ${origin}${model ? ` (model ${model})` : ""} rejects OpenAI's `
  + `prompt_cache_key body field — confirmed ${confirmations}× by A/B retry since process start (request with the key → 400, `
  + "identical request without it → accepted); bili withholds the key there until restart."
  + (sessions.length ? ` Affected session(s): ${sessions.join(", ")}.` : "");
const route = routingLine("https://private-relay.invalid:8443", "private-vendor/lab-1:abc", 3, ["private-session-1", "private-session-2"]);
const manyRoutes = [
  route, routingLine("http://127.0.0.1:9013"), routingLine("https://[::1]:9443", "test-model"),
  routingLine("private-relay.invalid"), routingLine("https://private-relay.invalid:8443", "another-test", 10,
    Array.from({ length: 8 }, (_, i) => "private-session-" + i)),
];
const moreDestinations = "…59 more destination(s): GET /__bili/status field pckSuppressions.";

test("keeps only the destination count for 1–5 complete routing rows, with optional overflow before PCK", () => {
  for (const destinations of [1, 2, 3, 4, 5, 6, 64]) {
    const lines = manyRoutes.slice(0, destinations);
    if (destinations > 5) lines.push(moreDestinations.replace("59", String(destinations - 5)));
    const routing = [...lines, adviceRouting].join("\n");
    const status = afterStorage(routing).replace(/^Nudge:.+$/m, signedIdle);
    for (const nl of ["\n", "\r\n"]) {
      for (const pckOff of [false, true]) {
        const base = pckOff ? status : status.replace(/\n\nPCK SELF.+/, "");
        const raw = ("\n---\n\n" + title + "\n" + base + "\n").replaceAll("\n", nl);
        const parsed = overviewNoticeSchema.parse(parseOverviewNotice(raw));
        assert.deepEqual(parsed, { ...parseOverviewNotice(sample), raw, pckOff, cacheRoutingBlocked: { destinations } });
        assert.doesNotMatch(JSON.stringify({ ...parsed, raw: undefined }), /private-|127\.0\.0\.1|test-model|another-test|8443|::1/);
      }
    }
  }
  const combined = historyOverview.replace("PCK SELF", `${route}\n${adviceRouting}\n\nPCK SELF`);
  assert.deepEqual(parseOverviewNotice(combined)?.cacheRoutingBlocked, { destinations: 1 });
});

test("refuses routing fragments, forged counts, duplicate pairs, malformed destinations and out-of-order sections", () => {
  const full = route + "\n" + adviceRouting;
  for (let end = 1; end < full.length; end++) assert.equal(parseOverviewNotice(afterStorage(full.slice(0, end))), undefined);
  for (const rows of [
    [route, route], [...manyRoutes, routingLine("https://six.invalid")],
    [route, moreDestinations], [...manyRoutes, moreDestinations.replace("59", "60")],
    [...manyRoutes, moreDestinations.replace("59", "0")], [...manyRoutes, moreDestinations.slice(0, -1)],
    [route.replace("3×", "1×")], [route.replace("3×", "03×")], [route.replace("3×", "9007199254740992×")],
    [route.replace("session-2", "session-1")], [route.replace("→ 400", "→ 401")],
    [route.replace("8443", "99999")], [route.replace("8443", "8443/login")],
    [routingLine("https://user@private-relay.invalid")], [routingLine("https://")],
    [routingLine("https://relay.invalid", "m", 9, Array.from({ length: 9 }, (_, i) => "s" + i))],
    [route + "."], [route + " Error: upstream"], [route + "\nextra prose"], [route, adviceRouting, ""], [adviceRouting],
  ]) assert.equal(parseOverviewNotice(afterStorage([...rows, adviceRouting].join("\n"))), undefined, rows[0].slice(0, 45));
  for (const raw of [
    withPaths(sample, full), withPaths(empty, full), afterStorage(full + "\n\n" + full),
    afterStorage(full + "\n\n" + archive), afterStorage(full + "\n\nUNKNOWN ALERT"),
    sample.replace("STORAGE —", full + "\n\nSTORAGE —"), afterStorage(full.replace("prefix-cache", "unknown")),
  ]) assert.equal(parseOverviewNotice(raw), undefined);
  for (const cacheRoutingBlocked of [{ destinations: 0 }, { destinations: 65 }, { destinations: 1, origin: "private" }]) {
    assert.equal(overviewNoticeSchema.safeParse({ ...parseOverviewNotice(sample), cacheRoutingBlocked }).success, false);
  }
});

const retiredHeader = "RETIRED BLOCKS — 2 out of the resident view (930 summary kept off the wire)";
const retiredAdvice = "  acp_restore({ blockId }) puts a block back into the view; decompress/search_context work on retired blocks as usual.";
const retired = [
  retiredHeader, '  b2 (T1)  300 summary  4 msgs  "private-retired-2"',
  '  b8 (T3)  630 summary  10 msgs  "(no topic)"', retiredAdvice,
].join("\n");
const protectedMass = "PROTECTED MASS — ~7.5K tok in this context are outside every compress offer right now: "
  + "hard ~5.5K tok (2 msg(s), protection-bound — no numeric ref to cite) + zone ~2K tok (1 msg(s), held by the "
  + "protected recent window; they leave the zone as the context moves on).";
const carriers = ' Top carriers: tool:exec "private-carrier text" (~3K tok), assistant (~2.5K tok), user "测试" (~2K tok).';
const storeReport = "STORE (CCR) — 8 item(s) · 2.4MiB stored · 1024.0KiB saved on wire · retrieved 5/6 (83%) "
  + "· delivered 3 · dropped 1 · range-restored 2";
const blockSpans = "BLOCK SPANS — b2=m00001–m00004 · b7=m00005, m00009–m00010, m00013, m00015, m00017 …+2 more ⚡ext · b8=m00018–m00025";
const keepalive = "CACHE KEEPALIVE: armed tier=5m(assumed) cadence=4min · pings=3 · last-hit 1m ago";
const rewriteReason = "covered substrate destroyed by unannounced client history rewrite (#2695)";
const nativeReason = "content replaced by client native compaction summary";
const archiveHeader = archive.split("\n")[0];
const archiveDetail = [archiveHeader.replace("741", "2"), "  b1 — " + nativeReason, "  b3 — " + rewriteReason].join("\n");
const withBlockData = (base: string, details: string) => base.replace("Tip: call again", details + "\n\nTip: call again");
const withMass = (base: string, section: string) => base.replace("BILLED INPUT", section + "\n\nBILLED INPUT");
const beforeStorage = (base: string, section: string) => base.replace("STORAGE —", section + "\n\nSTORAGE —");

test("retains full reports with optional sections in generator order while limiting details to counters", () => {
  const before = [storeReport, quality, blockSpans].join("\n\n");
  const after = [archiveDetail, route + "\n" + adviceRouting].join("\n\n");
  const full = beforeStorage(withBlockData(withMass(afterStorage(after), protectedMass + carriers), retired), before)
    .replace("CONTEXT ANALYSIS", keepalive + "\n\nCONTEXT ANALYSIS").replace(/^Nudge:.+$/m, signedIdle);
  for (const nl of ["\n", "\r\n"]) {
    const raw = (title + "\n" + full).replaceAll("\n", nl);
    const parsed = overviewNoticeSchema.parse(parseOverviewNotice(raw));
    assert.deepEqual(parsed, {
      ...parseOverviewNotice(sample), raw, retired: { total: 2, summary: "930" },
      protectedMass: { total: "~7.5K", hard: 2, zone: 1 }, keepalive: { pings: 3, lastHitMinutes: 1 },
      store: { items: 8, hits: 5, calls: 6, delivered: 3, dropped: 1, rangeRestores: 2 },
      retrievalQuality: { total: 8, precise: 1, percent: 13 }, blockSpans: 3, archive: { total: 2 },
      cacheRoutingBlocked: { destinations: 1 },
    });
    assert.doesNotMatch(JSON.stringify({ ...parsed, raw: undefined }), /private-|\b(?:b1|b2|b3|b8)\b|m00005|测试/);
  }
  for (const raw of [
    full.replace(retired, retired + "\n\n" + retired), full.replace(quality, quality + "\n\n" + storeReport),
    full.replace(blockSpans, blockSpans + "\n\n" + quality), full.replace("b1 —", "b2 —"),
    full.replace(retired, retired + "\n  unknown"), full.replace("CACHE KEEPALIVE:", "CACHE KEEPALIVE: system failed"),
    full.replace("STORAGE —", "UPSTREAM CIRCUIT OPEN — unknown\n\nSTORAGE —"),
    full.replace("STORAGE —", "COMPRESS CIRCUIT BREAKER: ARMED\n\nSTORAGE —"),
    full.replace("STORAGE —", "OUTPUT BUDGET CLAMP — refused\n\nSTORAGE —"),
  ]) assert.equal(parseOverviewNotice(raw), undefined);
});

test("checks short-token rounding, protection counts, carrier bounds and the mass ledger's position", () => {
  assert.deepEqual(parseOverviewNotice(withMass(sample, protectedMass))?.protectedMass, { total: "~7.5K", hard: 2, zone: 1 });
  const quoted = carriers.replace("assistant (", 'assistant "two" (').replace("private-carrier text", "one");
  assert.deepEqual(parseOverviewNotice(withMass(sample, protectedMass + quoted))?.protectedMass, { total: "~7.5K", hard: 2, zone: 1 });
  const emptyHard = protectedMass.replace("~7.5K", "~5K").replace("~5.5K", "0").replace("2 msg", "0 msg").replace("~2K", "~5K");
  const quote = "a".repeat(48);
  const single = emptyHard + ` Top carriers: tool:files.read "${quote}…" (~5K tok).`;
  assert.deepEqual(parseOverviewNotice(withMass(sample, single))?.protectedMass, { total: "~5K", hard: 0, zone: 1 });
  for (const value of [
    single.replace(quote, quote + "b"), single.replace("tool:files.read", "unknown"), single.replace("~5K tok).", "0 tok)."),
    single.replace("0 tok", "1 tok"), single.replace("1 msg", "2 msg"), single.slice(0, -1),
    protectedMass.replace("~7.5K", "~7.0K"), protectedMass.replace("~5.5K", "~4K"), emptyHard.replaceAll("~5K", "~4.9K"),
    protectedMass + carriers.replace("~3K", "300"), protectedMass + carriers + " WARNING", protectedMass + "\n\n" + protectedMass,
    protectedMass + carriers.replace("~2K tok).", "~2K tok), user (1 tok)."),
  ]) assert.equal(parseOverviewNotice(withMass(sample, value)), undefined, value);
  assert.equal(parseOverviewNotice(beforeStorage(sample, protectedMass)), undefined);
});

test("validates retired block order, disjoint IDs, shared display limits and footer", () => {
  const limited = retired.replace("2 out", "3 out").replace("930 summary", "1.5K summary")
    .replace(retiredAdvice, "  ... and 1 more retired blocks not shown\n" + retiredAdvice);
  assert.deepEqual(parseOverviewNotice(withBlockData(sample, limited))?.retired, { total: 3, summary: "1.5K" });
  for (const value of [
    retired.replace("b8", "b7"), retired.replace("b8", "b2"), retired.replace("b8", "b1"), retired.replace("b8", "b08"),
    retired.replace("T3", "T4"), retired.replace("930", "940"), retired.replace("10 msgs", "0 msgs"),
    retired.replace("2 out", "3 out"), retired.slice(0, -1), limited.replace("1 more", "2 more"),
    limited.replace("1.5K", "800"), retired.replace(retiredAdvice, "  Additional text\n" + retiredAdvice),
  ]) assert.equal(parseOverviewNotice(withBlockData(sample, value)), undefined, value);
  assert.equal(parseOverviewNotice(withMass(sample, retired)), undefined);
});

test("checks byte units, rounded hit rates and named store counters independently of block spans", () => {
  const noCalls = "STORE (CCR) — 1 item(s) · 1023B stored · 0B saved on wire · retrieved 0/0";
  assert.deepEqual(parseOverviewNotice(beforeStorage(sample, noCalls))?.store, { items: 1, hits: 0, calls: 0 });
  assert.deepEqual(parseOverviewNotice(beforeStorage(sample, noCalls.replace("0/0", "0/5 (0%)")))?.store,
    { items: 1, hits: 0, calls: 5 });
  for (const value of [
    noCalls.replace("1 item", "0 item"), noCalls.replace("1023B", "1024B"), noCalls + " (0%)", noCalls + " · dropped 1",
    storeReport.replace("2.4MiB", "2.4MB"), storeReport.replace("1024.0KiB", "1024.1KiB"),
    storeReport.replace("5/6 (83%)", "7/6 (117%)"), storeReport.replace("83%", "84%"), storeReport.replace(" (83%)", ""),
    storeReport.replace("dropped 1", "dropped 3"), storeReport.replace("delivered 3", "delivered 0"),
    storeReport.replace("range-restored 2", "range-restored 9007199254740992"), storeReport + "\n\n" + noCalls,
  ]) assert.equal(parseOverviewNotice(beforeStorage(sample, value)), undefined, value);
});

test("verifies both BLOCK SPANS omission rules and membership of active or retired blocks", () => {
  const active = withBlockData(sample, retired);
  assert.equal(parseOverviewNotice(beforeStorage(active, blockSpans))?.blockSpans, 3);
  const ids = largeOverview.matchAll(/^  (b\d+) \(T/mg);
  const rows = Array.from(ids, (m, i) => m[1] + "=m" + String(i + 1).padStart(5, "0")).slice(0, 12);
  const clipped = "BLOCK SPANS — " + rows.join(" · ") + " (+56 more)";
  assert.equal(parseOverviewNotice(beforeStorage(largeOverview, clipped))?.blockSpans, 68);
  const omitted = beforeStorage(largeOverview, "BLOCK SPANS — b900000=m00001");
  assert.equal(parseOverviewNotice(omitted)?.blockSpans, 1);
  assert.equal(parseOverviewNotice(omitted.replace("PCK SELF", archiveDetail.replace("b1 —", "b900000 —") + "\n\nPCK SELF")), undefined);
  for (const value of [
    blockSpans.replace("b2=", "b7="), blockSpans.replace("b2=", "b1="), blockSpans.replace("b8=", "b08="),
    blockSpans.replace("m00004", "m00005"), blockSpans.replace("m00004", "m00001"), blockSpans.replace("m00018", "m00000"),
    blockSpans.replace("m00009", "m00006"), blockSpans.replace("m00009", "m00011"), blockSpans.replace("m00017 ", "m00017, m00019 "),
    blockSpans.replace(", m00017", ""), blockSpans.replace("…+2", "…+0"), blockSpans + " (+1 more)", blockSpans.replace("⚡ext", "⚡extra"),
  ]) assert.equal(parseOverviewNotice(beforeStorage(active, value)), undefined, value);
  for (const value of [clipped.replace("56 more", "57 more"), clipped.replace(rows[0] + " · ", ""), clipped + " extra"]) {
    assert.equal(parseOverviewNotice(beforeStorage(largeOverview, value)), undefined);
  }
});

test("validates both archive reasons and up to fifty detail rows without exposing individual IDs", () => {
  const list = Array.from({ length: 50 }, (_, i) => `  b${100 + i} — ${i % 2 ? nativeReason : rewriteReason}`);
  const details = [archiveHeader, ...list, "  (+691 more; showing first 50 of 741)"].join("\n");
  const grouped = archive.replace("  741: ", `  400: ${nativeReason}\n  341: `);
  for (const section of [details, grouped, archive.replace(rewriteReason, nativeReason)]) {
    assert.deepEqual(parseOverviewNotice(afterStorage(section))?.archive, { total: 741 });
  }
  for (const section of [
    details.replace("691 more", "692 more"), details.replace("first 50", "first 49"), details.replace("b100", "b101"),
    details.replace("b100", "b7"), details.replace(list[0] + "\n", ""), details.replace("b101", "b0101"),
    details.replace(nativeReason, "some other reason"), grouped.replace("400:", "399:"), grouped.replace(nativeReason, rewriteReason),
    grouped.replace("400:", "341:").replace("341: " + rewriteReason, "400: " + rewriteReason),
    archiveDetail + "\n  per-block ids + reasons: acp_status({ archiveDetail: true })",
  ]) assert.equal(parseOverviewNotice(afterStorage(section)), undefined);
});

test("supports exact keepalive and skipped fork lines, discarding parent identifiers", () => {
  const fork = "FORK ADOPTION SKIPPED — this session forked from private-parent with 2 parent block(s) (~5K tokens) "
    + "NOT inherited because forkAdoption is disabled; the parent's already-folded history replays raw and will re-fold "
    + 'from scratch. Set "forkAdoption": true (or BILI_FORK_ADOPTION=1) and restart bili — the recorded lineage link lets the startup sweep inherit those blocks.';
  const withParent = withMass(heavyOverview, fork);
  const parsed = parseOverviewNotice(withParent);
  assert.equal(parsed?.forkSkipped, 2);
  assert.doesNotMatch(JSON.stringify({ ...parsed, raw: undefined }), /private-parent/);
  assert.equal(parseOverviewNotice(withMass(sample, fork)), undefined);
  assert.equal(parseOverviewNotice(withMass(heavyOverview, fork.slice(0, -1))), undefined);
  const timed = "CACHE KEEPALIVE: armed tier=interval:45000ms cadence=45s · pings=0";
  const timedStatus = sample.replace("CONTEXT ANALYSIS", timed + "\n\nCONTEXT ANALYSIS");
  assert.deepEqual(parseOverviewNotice(timedStatus)?.keepalive, { pings: 0 });
  assert.equal(parseOverviewNotice(timedStatus.replace("45s", "45min")), undefined);
  assert.equal(parseOverviewNotice(timedStatus.replace("45000ms", "0ms")), undefined);
  assert.equal(parseOverviewNotice(timedStatus.replace(timed, timed + " · last-hit 0m ago")), undefined);
  assert.equal(parseOverviewNotice(timedStatus.replace(timed, keepalive.replace("4min", "6min"))), undefined);
});

test("checks the optional tunnel ledger after routing notices and never stores hostnames outside raw", () => {
  const tunnels = "UNDECRYPTED TRAFFIC (instance-level): 5 CONNECT tunnel(s) to host(s) outside the MITM whitelist were "
    + "blind-relayed since instance start — that traffic was never decrypted, so it never entered any session and CANNOT "
    + 'be compressed (private-a.invalid×3, private-b.invalid×2). To compress such a client: add its model domain to "mitm".domains '
    + "in billion-context.json, restart bili, and make the client trust bili's root CA. Exact per-host counts: the blindTunnels field of GET /__bili/stats.";
  const base = afterStorage(route + "\n" + adviceRouting);
  const raw = withPaths(withPaths(base, tunnels), pathsNotice(1, 1, "/private-path×1"));
  const parsed = overviewNoticeSchema.parse(parseOverviewNotice(raw));
  assert.equal(parsed.undecryptedTunnels, 5);
  assert.equal(parsed.raw, raw);
  assert.doesNotMatch(JSON.stringify({ ...parsed, raw: undefined }), /private-/);
  for (const section of [
    tunnels.replace("5 CONNECT", "4 CONNECT"), tunnels.replace("private-b", "private-a"),
    tunnels.replace("×3", "×1").replace("×2", "×4"), tunnels.slice(0, -1), tunnels + "\n\n" + tunnels,
    tunnels.replace("private-b.invalid", "private-b.invalid/login"), tunnels + " warning",
  ]) assert.equal(parseOverviewNotice(withPaths(base, section)), undefined);
  assert.equal(parseOverviewNotice(afterStorage(tunnels)), undefined);
});

test("keeps full raw history diagnostics and only exposes independent counts alongside existing fields", () => {
  for (const raw of [historyOverview, `---\n\n${title}\n${historyOverview}\n`.replaceAll("\n", "\r\n")]) {
    const parsed = parseOverviewNotice(raw);
    assert.deepEqual(parsed, {
      ...parseOverviewNotice(largeOverview), raw,
      archive: { total: 741 }, conflicts: { total: 2, active: 2, historical: 0, reaped: 698 },
      unrecognizedPaths: { requests: 5, paths: 2 },
    });
    assert.deepEqual(overviewNoticeSchema.parse(parsed), parsed);
    assert.doesNotMatch(JSON.stringify({ ...parsed, raw: undefined }), /b101|b2309|orphan-reap|demo\/stars/);
  }
});

test("allows either history diagnostic alone and matches advice to the active count", () => {
  const raw = afterStorage(archive.replaceAll("741", "1"));
  assert.deepEqual(parseOverviewNotice(raw), { ...parseOverviewNotice(sample), raw, archive: { total: 1 } });
  const one = conflicts.replace(bulk + "\n", "").replace("2 event", "1 event").replace("2 active", "1 active");
  const historical = one.replace("1 active · 0 historical", "0 active · 1 historical").replace(advice, historicalAdvice);
  const mixed = conflicts.replace("2 active · 0 historical", "1 active · 1 historical").replace("2032-02-29", "2030-01-01");
  for (const [section, expected] of [
    [one, { total: 1, active: 1, historical: 0, reaped: 1 }],
    [historical, { total: 1, active: 0, historical: 1, reaped: 1 }],
    [mixed, { total: 2, active: 1, historical: 1, reaped: 698 }],
  ] as const) {
    const raw = afterStorage(section).replace(/\n\nPCK SELF.+/, "");
    assert.deepEqual(parseOverviewNotice(raw), { ...parseOverviewNotice(sample), raw, pckOff: false, conflicts: expected });
  }
});

test("accepts ten fully listed events spanning exactly seven days and refuses hidden or extra rows", () => {
  const heading = header.replace("2 event", "10 event").replace("2 active", "10 active");
  const rows = Array.from({ length: 10 }, (_, index) =>
    single.replace("b2309", `b${300 + index}`).replace("03-01", index === 9 ? "03-08" : "03-01"));
  const complete = [heading, ...rows, advice, "", fix].join("\n");
  assert.deepEqual(parseOverviewNotice(afterStorage(complete))?.conflicts,
    { total: 10, active: 10, historical: 0, reaped: 10 });
  const eleven = complete.replace("10 event", "11 event").replace("10 active", "11 active");
  for (const section of [
    complete.replace(advice, advice + "\nWARNING"),
    eleven.replace(advice, single.replace("03-01", "03-08") + "\n" + advice),
    eleven.replace(advice, "  … 1 earlier event(s); full list: the conflicts field of GET /__bili/stats\n" + advice),
  ]) assert.equal(parseOverviewNotice(afterStorage(section)), undefined);
});

test("rejects unsupported archive reasons, inconsistent detail lists, and misplaced or repeated history sections", () => {
  for (const section of [
    archive.slice(0, -1), archive.replace("741:", "740:"), archive.replace("741:", "b741 —"),
    archive.replace("unannounced client history rewrite", "native compaction"), archive.replace("#2695", "#9999"),
    archive.replace("  per-block", "  1: unknown\n  per-block"), archive.replace("true", "false"),
    ...["0", "01", "-1", "1.5", "9007199254740992"].map(value => archive.replaceAll("741", value)),
    archive + "\n\n" + archive, conflicts + "\n\n" + conflicts, conflicts + "\n\n" + archive,
    archive + "\n\nCRITICAL ADVISORY\n\n" + conflicts, conflicts + "\n\nRESOLVER WEDGE SUSPECTED",
    archive + "\n\n" + quality, fix, ledger, conflicts + "\n\n" + fix,
  ]) assert.equal(parseOverviewNotice(afterStorage(section)), undefined, section.slice(0, 90));
  for (const section of [archive, conflicts]) {
    assert.equal(parseOverviewNotice(sample.replace("STORAGE —", section + "\n\nSTORAGE —")), undefined);
    assert.equal(parseOverviewNotice(withPaths(empty, section)), undefined);
    assert.equal(parseOverviewNotice(withPaths(sample, section)), undefined);
    assert.equal(parseOverviewNotice(withPaths(historyOverview, section)), undefined);
  }
});

test("rejects inconsistent or truncated event lists, invalid times and malformed or reused block IDs", () => {
  for (const section of [
    conflicts.replace("2 event", "3 event"), conflicts.replace("2 active", "1 active"),
    conflicts.replace("0 historical", "1 historical"), conflicts.replace("0 historical", "00 historical"),
    conflicts.replace("7 days", "8 days"), conflicts.replace("2 event", "02 event"),
    conflicts.replace("2032-02-29", "2031-02-29"), conflicts.replace("2032-03-01", "2032-04-31"),
    conflicts.replace("21:32:10Z", "24:32:10Z"), conflicts.replace("21:32:10Z", "21:60:10Z"),
    conflicts.replace("21:32:10Z", "21:32:60Z"), conflicts.replace("21:32:10Z", "21:32:10.123Z"),
    conflicts.replace("2032-03-01", "2032-03-07"), conflicts.replace(bulk + "\n" + single, single + "\n" + bulk),
    conflicts.replace("697 zombie", "696 zombie"), conflicts.replace("1 zombie", "01 zombie"),
    conflicts.replace("b101, b104", "b101, b101"), conflicts.replace("b101, b104", "b101,b104"),
    ...["", "b0", "b01", "b-2", "b1.5", "b101", "b7", "b1, b2", "b" + "1".repeat(100_000)]
      .map(id => conflicts.replace("b2309", id)),
    conflicts.replace(single, bulk), conflicts.replace(single + "\n", ""),
    conflicts.replace(single, single + "\n  … 1 earlier event(s); full list: the conflicts field of GET /__bili/stats"),
  ]) assert.equal(parseOverviewNotice(afterStorage(section)), undefined);
});

test("leaves unfamiliar conflict warnings and altered advice, fixes or docs visible", () => {
  for (const section of [
    conflicts.replace("Diagnostic evidence", "Two compressors"), conflicts.replace("orphan-reap", "third-party-plugin"),
    conflicts.replace("orphan-reap", "native-compaction"), conflicts.replace("3 consecutive", "4 consecutive"),
    conflicts.replace("majority-absent", "missing"), conflicts.replace("#2695", "#1234"),
    conflicts.replace(advice, historicalAdvice), conflicts.replace("2 active · 0 historical", "0 active · 2 historical"),
    conflicts.replace("UNCONFIRMED", "CONFIRMED"), conflicts.replace(advice, advice + "\nURGENT"),
    conflicts.replace(advice, advice.slice(0, -1)), conflicts.replace("\n\nFix", "\nFix"),
    conflicts.replace("Fix (codex)", "Fix (other)"), conflicts.replace("=intercept", "=pass"),
    conflicts.replace("docs/configuration.md", "docs/other.md"), conflicts.slice(0, -1),
    conflicts.replace(fix, fix.split("\n")[0]), conflicts + "\n⚠ degraded",
  ]) assert.equal(parseOverviewNotice(afterStorage(section)), undefined);
});

test("requires positive safe totals, matching event counts and no extra diagnostic data in the schema", () => {
  const base = parseOverviewNotice(sample);
  for (const archive of [{ total: 0 }, { total: 1.5 }, { total: 2 ** 53 }, { total: 1, ids: ["b1"] }]) {
    assert.equal(overviewNoticeSchema.safeParse({ ...base, archive }).success, false);
  }
  const valid = { total: 2, active: 1, historical: 1, reaped: 3 };
  for (const delta of [
    { total: 0, active: 0, historical: 0 }, { total: 11, active: 10, reaped: 11 }, { total: 1 },
    { active: -1, historical: 3 }, { active: 1.5, historical: 0.5 }, { reaped: 1 }, { reaped: 2 ** 53 }, { ids: ["b1"] },
  ]) assert.equal(overviewNoticeSchema.safeParse({ ...base, conflicts: { ...valid, ...delta } }).success, false);
});

const estimateLowNote = "NOTE: the token figures in the report above are local estimates and run well below what upstream actually bills (tokenizer-dependent; CJK-heavy content is the usual cause). Judge context pressure from BILLED INPUT; use the breakdown only to locate what to compress.";
const billedLine = "BILLED INPUT (upstream usage): 90000 tok · est-view total 60000 tok · ratio 1.5×";
const heavyWithBilling = (section: string) => title + "\n" + heavyOverview.replace(/^BILLED INPUT .+$/m, section);

test("keeps the exact low-estimate note with measured or bounded billing and the full native overview", () => {
  const base = parseOverviewNotice(heavyOverview);
  assert.ok(base?.nativeCompaction);
  for (const [line, billed] of [
    [billedLine, { input: 90000, estimated: 60000, ratio: "1.5×", bounded: false }],
    ["BILLED INPUT (upstream usage): 98765 tok, measured 2m ago · est-view total 60000 tok · ratio 1.6×",
      { input: 98765, estimated: 60000, ratio: "1.6×", bounded: false, ageMinutes: 2 }],
    ["BILLED INPUT (overflow arm (bounded)): 121000 tok, measured 8m ago · est-view total 60000 tok · ratio 2.0×",
      { input: 121000, estimated: 60000, ratio: "2.0×", bounded: true, ageMinutes: 8 }],
  ] as const) {
    assert.deepEqual(parseOverviewNotice(heavyWithBilling(line))?.billed, billed);
    for (const newline of ["\n", "\r\n"]) {
      const raw = (heavyWithBilling(line + "\n" + estimateLowNote) + "\n").replaceAll("\n", newline);
      const parsed = parseOverviewNotice(raw);
      assert.ok(parsed);
      assert.deepEqual(parsed, { ...base, raw, billed: { ...billed, estimateLow: true } });
      assert.deepEqual(overviewNoticeSchema.parse(parsed), parsed);
    }
  }
});

test("requires a single verbatim estimate note immediately after the billed line in the same paragraph", () => {
  const noted = billedLine + "\n" + estimateLowNote;
  for (const section of [
    estimateLowNote, noted.slice(0, -1), noted.replace("well below", "above"), noted + " ",
    noted.replace("\n", " "), noted.replace("\n", "\n "), noted.replace("\n", "\n\n"),
    estimateLowNote + "\n" + billedLine, noted + "\n" + estimateLowNote, noted + "\n\n" + estimateLowNote,
    billedLine + "\nNOTE: something else", noted + "\nError: retry", noted + "\n\nExtra prose",
  ]) assert.equal(parseOverviewNotice(heavyWithBilling(section)), undefined, section);
  const raw = heavyWithBilling(noted);
  for (const invalid of [
    "intro\n" + raw, raw + "\nreply", raw.slice(0, -1), raw.slice(0, raw.indexOf("Judge context")),
    heavyWithBilling(billedLine).replace("Nudge: idle", estimateLowNote + "\n\nNudge: idle"),
  ]) assert.equal(parseOverviewNotice(invalid), undefined);
});

test("checks the unrounded billing threshold and exact displayed ratio only when the estimate note is present", () => {
  for (const line of [
    billedLine.replace("90000", "89999"), // Still displays 1.5×.
    billedLine.replace("90000", "120000"), billedLine.replace("1.5×", "01.5×"),
    billedLine.replace("60000", "0"), billedLine.split(" · ")[0],
    billedLine.replace(" tok ·", " tok, measured 1m ago ·"),
  ]) assert.equal(parseOverviewNotice(heavyWithBilling(line + "\n" + estimateLowNote)), undefined, line);
  assert.equal(parseOverviewNotice(heavyWithBilling(billedLine.replace("90000", "120000")))?.billed?.ratio, "1.5×");
  const base = parseOverviewNotice(heavyWithBilling(billedLine));
  assert.ok(base?.billed);
  const billed = { ...base.billed, estimateLow: true };
  for (const delta of [
    { input: 89999 }, { estimated: 0 }, { estimated: undefined }, { ratio: undefined }, { ratio: "1.6×" },
    { estimateLow: false }, { estimateLow: estimateLowNote },
  ]) assert.equal(overviewNoticeSchema.safeParse({ ...base, billed: { ...billed, ...delta } }).success, false);
});

test("keeps zero-block heavy starts and distinguishes completed, undated and pending native rebases", () => {
  const at = "2032-03-04T08:34:00.123Z";
  const rebasedAt = "2032-03-04T08:35:01.987Z";
  for (const [line, boundary] of [
    [completedNative, { lane: "codex", at, pendingRebase: false, rebasedAt }],
    [completedNative.replace(rebasedAt, "?").replace("codex", "unknown lane"), { lane: "unknown lane", at, pendingRebase: false }],
    [pendingNative, { lane: "codex", at, pendingRebase: true }],
  ] as const) {
    const raw = ("---\n\n" + title + "\n" + heavyOverview.replace(completedNative, line)).replaceAll("\n", "\r\n");
    const parsed = parseOverviewNotice(raw);
    assert.ok(parsed);
    assert.equal(parsed.raw, raw);
    assert.deepEqual(parsed.nativeCompaction, boundary);
    assert.deepEqual(parsed.analysis, {
      injects: 0, duration: "28m", startedHeavy: { tokens: "46K", messages: 32, size: "184.0KiB" },
    });
    assert.equal(parsed.blocks.total, 0);
    assert.equal(parsed.ranges?.total, 3);
    assert.equal(parsed.billed?.input, 54500);
    assert.equal(parsed.storage, "sqlite");
    assert.equal(parsed.pckOff, true);
    assert.deepEqual(overviewNoticeSchema.parse(parsed), parsed);
  }
  const justBoundary = parseOverviewNotice(empty.replace("[/acp-status]", `\n${pendingNative}\n[/acp-status]`));
  assert.equal(justBoundary?.nativeCompaction?.pendingRebase, true);
  assert.equal(justBoundary?.analysis, undefined);
});

test("consumes all four verdict groups in order, retaining signed hourly rates and the falling template's reversed fields", () => {
  for (const [line, usage] of [
    [climbing, { trend: "climbing", inflow: "24K", drain: "12K" }],
    [falling, { trend: "falling", inflow: "-562.75", drain: "19K" }],
    [plateau, { trend: "plateau", inflow: "8210.25", drain: "8500" }],
  ] as const) {
    const raw = largeOverview.replace(startedHeavy, [startedHeavy, line, underHarvest, ready].join("\n"));
    assert.deepEqual(parseOverviewNotice(raw)?.analysis, {
      injects: 9, duration: "2.3h", commits: 72, tokens: "600K",
      startedHeavy: { tokens: "46K", messages: 32, size: "184.0KiB" },
      usage, underHarvest: { under: 2, total: 6, worstPercent: 12, at: "08:16" },
      distillation: { ready: true, pool: "40K", threshold: "30K" },
    });
  }
  assert.deepEqual(parseOverviewNotice(largeOverview.replace(startedHeavy, waiting))?.analysis?.distillation,
    { ready: false, pool: "26K", threshold: "30K" });
  // Rounded K labels can be equal even if the pool is just below the threshold.
  assert.equal(parseOverviewNotice(largeOverview.replace(startedHeavy, waiting.replace("26K", "30K")))?.analysis?.distillation?.ready, false);
  assert.equal(parseOverviewNotice(largeOverview.replace(startedHeavy, climbing.replace("24K", "13K")))?.analysis?.usage?.trend, "climbing");
  assert.equal(parseOverviewNotice(heavyOverview.replaceAll("184.0KiB", "1.2MiB"))?.analysis?.startedHeavy?.size, "1.2MiB");
});

test("keeps positional message counts, limited block lists and non-actionable history separate from offers", () => {
  const parsed = parseOverviewNotice(largeOverview);
  assert.ok(parsed);
  assert.equal(parsed.blocks.total, 68);
  assert.equal(parsed.blocks.rows.length, 30);
  assert.deepEqual(new Set(parsed.blocks.rows.map(row => row.tier)), new Set(["T1", "T2"]));
  assert.deepEqual(parsed.ranges?.rows.map(({ range, count, users }) => [range, count, users]), [
    ["m04000–m04193", 230, 3], ["m04220–m04236", 18, 1], ["m04301–m04321", 21, 2], ["m04350–m04365", 16, 1],
  ]);
  assert.deepEqual(parsed.uncoveredHistory, {
    messages: 51, runs: 9, tokens: "~8.5K",
    rows: [
      { refs: "m03582–m03419", count: 10, tokens: "~1.5K" },
      { refs: "m03600–m03600", count: 1, tokens: "375" },
      { refs: "m03607–m03611", count: 5, tokens: "~1K" },
      { refs: "m03616–m03619", count: 4, tokens: "620" },
      { refs: "m03640–m03651", count: 12, tokens: "~2.1K" },
    ],
  });
  assert.deepEqual(parsed.deadRefs, { total: 7, spans: ["m03002", "m03011–m03013", "m03018", "m03025–m03026"], more: 0 });
  const separate = ["m01200", "m01204", "m01209", "m01220", "m01288", "m01295", "m01301"];
  assert.deepEqual(parseOverviewNotice(largeOverview.replace(/m03002.+/, separate.join(", ")))?.deadRefs,
    { total: 7, spans: separate, more: 0 });
  assert.equal(parsed.pckOff, true);
  assert.equal(parsed.storage, "sqlite");
  assert.deepEqual(overviewNoticeSchema.parse(parsed), parsed);
});

test("supports a single uncovered run, a capped dead span list and the full diagnostic order", () => {
  const one = uncovered.replace("51 msg(s) across 9 run(s), ~8.5K", "1 msg(s) across 1 run(s), 375")
    .replace(/m03582.+more run\(s\)/, "m03600–m03600 (1 msgs, 375 tok)");
  const spans = Array.from({ length: 8 }, (_, i) => `m${100000 + i * 2}`);
  const capped = dead.replace("7 ref(s)", "12 ref(s)").replace(/m03002.+$/, spans.join(", ") + " (+2 more)");
  const raw = withPaths(largeOverview.replace(uncovered, one).replace(dead, `${capped}\n\n${pendingNative}`), pathsNotice(1, 1, "/demo×1"));
  const parsed = parseOverviewNotice(raw);
  assert.deepEqual(parsed?.deadRefs, { total: 12, spans, more: 2 });
  assert.equal(parsed?.uncoveredHistory?.runs, 1);
  assert.equal(parsed?.nativeCompaction?.pendingRebase, true);
  assert.equal(parsed?.unrecognizedPaths?.paths, 1);
  for (const invalid of [
    raw.replace("12 ref(s)", "9 ref(s)"), raw.replace(" (+2 more)", ""), raw.replace(" (+2 more)", " (+0 more)"),
    raw.replace("m100014", "m100013"), raw.replace("m100014", "m100014, m100016"),
    raw.replace("m100014", "m100014–m100014"), raw.replace("m100014", "m100014–m100013"),
    raw.replace("m03600–m03600", "m03600–m03601"), raw.replace("1 msg(s) across", "2 msg(s) across"),
  ]) assert.equal(parseOverviewNotice(invalid), undefined);
});

test("leaves altered, conflicting or truncated verdict and native compaction warnings untouched", () => {
  for (const line of [
    "verdict: unrecognized advice", startedHeavy + " WARNING", startedHeavy.slice(0, -1),
    startedHeavy.replace("~46K", "~46.0K"), startedHeavy.replace("~46K", "~-5"),
    startedHeavy.replace("32 msgs", "0 msgs"), startedHeavy.replace("32 msgs", "9007199254740992 msgs"),
    startedHeavy.replace("184.0KiB", "184.0MB"), startedHeavy.replace("184.0KiB", "warning"),
    [startedHeavy, startedHeavy].join("\n"), [climbing, startedHeavy].join("\n"), [climbing, falling].join("\n"),
    [waiting, ready].join("\n"), [ready, "verdict: urgent"].join("\n"),
    climbing.replace("24K", "Infinity"), falling.replace("19K", "-12"), plateau.replace("8210.25", "8.1K"),
    climbing.replace("24K", "11K"), falling.replace("-562.75", "30K"), plateau.replace("8210.25", "1000"),
    underHarvest.replace("2/6", "7/6"), underHarvest.replace("08:16", "24:10"), underHarvest.replace("12%", "51%"),
    ready.replace("40K", "0"), waiting.replace("~1-3K", "???"), waiting.slice(0, -1),
    ready.replace("40K", "29K"), waiting.replace("26K", "40K"),
  ]) assert.equal(parseOverviewNotice(heavyOverview.replace(startedHeavy, line)), undefined, line);
  for (const line of [
    completedNative.slice(0, -1), pendingNative.slice(0, -1), completedNative + "\nWARNING",
    pendingNative.replace("NOT yet", "already"), completedNative.replace("live refs", "all refs"),
    completedNative.replace("2032-03-04", "2032-02-31"), completedNative.replace("08:35", "08:30"),
    completedNative.replace("08:35", "24:35"), pendingNative.replace(".123Z", "Z"), pendingNative.replace(".123Z", ".123+00:00"),
    completedNative.replace("codex", "example) WARNING ("), pendingNative.replace("codex", "a".repeat(100_000)),
    pendingNative + "\n\n" + completedNative, completedNative + "\n\nPRESSURE NOTE: unknown",
  ]) assert.equal(parseOverviewNotice(heavyOverview.replace(completedNative, line)), undefined, line.slice(0, 150));
  assert.equal(parseOverviewNotice(heavyOverview.replace(completedNative + "\n\n", "").replace("PCK SELF", completedNative + "\n\nPCK SELF")), undefined);
});

test("passes through ambiguous history, dead refs, listings and rich-text copies", () => {
  for (const raw of [
    largeOverview.replace("38 more blocks", "37 more blocks"), largeOverview.replace("48 blocks", "49 blocks"),
    largeOverview.replace("230 msgs", "0 msgs"), largeOverview.replace("230 msgs", "9007199254740992 msgs"),
    largeOverview.replace("3 user msgs", "231 user msgs"), largeOverview.replace("91%", "92%"),
    largeOverview.replace("m04000", "m00000"), largeOverview.replace("m04000", "m004000"),
    largeOverview.replace("m04000–m04193", "m04193–m04000"), largeOverview.replace("m03582", "m00000"),
    largeOverview.replace("~8.5K", "~8.51K"), largeOverview.replace("~1.5K", "1.5K"),
    largeOverview.replace("51 msg(s)", "35 msg(s)"), largeOverview.replace("9 run(s)", "8 run(s)"),
    largeOverview.replace(", +4 more run(s)", ""), largeOverview.replace("5 msgs, ~1K", "0 msgs, ~1K"),
    largeOverview.replace("7 ref(s)", "6 ref(s)"), largeOverview.replace("m03011–m03013", "m03013–m03011"),
    largeOverview.replace("m03002", "m03011"), largeOverview.replace("m03002", "m03010"),
    largeOverview.replace("m03025–m03026", "m03999–m04000"),
    largeOverview.replace("m03002", "m03002, m03002"), largeOverview.replace("m03002", "m00000"),
    largeOverview.replace("m03026", "m03026 (+1 more)"), largeOverview.replace(dead, dead.slice(0, -3)),
    largeOverview.replace(uncovered, uncovered.slice(0, -1)), largeOverview.replace(uncovered, uncovered + "\n\n" + uncovered),
    largeOverview.replace(dead, dead + "\n\n" + dead), largeOverview.replace(dead, dead + " URGENT"),
    largeOverview.replace(uncovered + "\n\n" + dead, dead + "\n\n" + uncovered),
    largeOverview.replace(dead, pendingNative + "\n\n" + dead), largeOverview.replace(dead, "UNKNOWN WARNING\n\n" + dead),
    largeOverview.replace("#5079", "[#5079](https://example.invalid/5079)"), largeOverview.replaceAll("|", "\\|"),
    largeOverview + "\n\nPlease explain.", largeOverview.slice(0, -1),
  ]) assert.equal(parseOverviewNotice(raw), undefined);
});

test("keeps instance totals and raw text without copying the listed paths into overview details", () => {
  for (const [base, requests, paths, top] of [
    [empty, 3, 1, "/bili/http://<host>:1234/demo/api/foo×3"],
    [sample, 5, 3, "/bili/https://<private-host>/a%20b×3, /demo/v1:send×1, /×1"],
    [sample, 20, 10, tenPaths],
    [empty, 23, 12, tenPaths],
    [empty, 24, 12, tenPaths],
  ] as const) {
    const raw = withPaths(base, pathsNotice(requests, paths, top)).replaceAll("\n", "\r\n") + "\r\n";
    const parsed = parseOverviewNotice(raw);
    assert.deepEqual(parsed, { ...parseOverviewNotice(base), raw, unrecognizedPaths: { requests, paths } });
    assert.deepEqual(overviewNoticeSchema.parse(parsed), parsed);
  }
});

test("rejects incomplete, repeated, misplaced and unknown instance diagnostics", () => {
  const valid = pathsNotice(1, 1, "/demo×1");
  for (const notice of [
    valid.slice(0, -1), valid + " Warning", valid.replace("no known", "unknown"),
    valid.replace("byte-for-byte", "without inspection"), valid.replace("…", "..."),
    valid.replace("instance-level", "session-level"), valid.replace("/__bili/stats", "/other"),
    valid + "\n\n" + valid, valid + "\n\nURGENT", "UNKNOWN\n\n" + valid,
    valid.replace("/demo", "/demo\nwarning"), valid.replace("/demo", "/demo warning"),
  ]) assert.equal(parseOverviewNotice(withPaths(sample, notice)), undefined, notice);
  assert.equal(parseOverviewNotice(sample.replace("PCK SELF", valid + "\n\nPCK SELF")), undefined);
});

test("requires unique paths, descending positive counts and feasible top-ten totals", () => {
  for (const [requests, paths, top] of [
    [0, 1, "/a×1"], [1, 0, ""], [1, 2, "/a×1, /b×1"], [2, 1, "/a×1"],
    [2, 2, "/a×2"], [2, 2, "/a×1, /a×1"], [3, 2, "/a×1, /b×2"],
    [1, 1, "a×1"], [1, 1, "/a×01"], [1, 1, "/a×0"], [1, 1, "/a×1×1"],
    [1, 1, "/a×1, "], [1, 1, "/a?query×1"], [1, 1, "/a×1\t"], [1, 1, "/a×1, /b×1"],
    ["01", 1, "/a×1"], [1, "01", "/a×1"], [1, "1.0", "/a×1"], [1, 1, "/a×1.0"],
    [9007199254740992, 1, "/a×9007199254740992"], [1, 1, "/a×" + "1".repeat(100_000)],
    [19, 10, tenPaths], [21, 10, tenPaths], [21, 12, tenPaths], [25, 12, tenPaths],
    [22, 11, tenPaths + ", /more×2"], [22, 11, tenPaths.slice(0, tenPaths.lastIndexOf(", "))],
  ] as const) assert.equal(parseOverviewNotice(withPaths(empty, pathsNotice(requests, paths, top))), undefined, top.slice(0, 120));
  for (const unrecognizedPaths of [{ requests: 0, paths: 1 }, { requests: 1, paths: 2 }, { requests: 2, paths: -1 }]) {
    assert.equal(overviewNoticeSchema.safeParse({ ...parseOverviewNotice(empty), unrecognizedPaths }).success, false);
  }
});

test("accepts zero blocks without inventing billing, analysis, ranges or other absent fields", () => {
  assert.deepEqual(parseOverviewNotice(empty), {
    raw: empty,
    tool: { tokens: "0", percent: 0 }, text: { tokens: "0", percent: 0 }, summaries: { tokens: "0", percent: 0 },
    top: [], blocks: { total: 0, summary: "0", original: "0", rows: [] }, pckOff: false,
  });
  const raw = empty.replace("[/acp-status]", `
Compressible ranges: none offered right now — context growth has not reached the compression-nudge threshold, so nothing is worth folding yet. Continue the task; the live table appears once growth arms the nudge.

STORAGE — storage: full (unified-first reads, dual-write)
[/acp-status]`);
  const result = parseOverviewNotice(raw);
  assert.deepEqual(result?.ranges, { total: 0, rows: [] });
  assert.equal(result?.storage, "full");
  assert.equal(result?.billed, undefined);
});

const multiple = `[acp-status]
ACTIVE SURFACE: pack=example v3

CONTEXT BREAKDOWN
  1.0K tool (33%) | 1.0K text (33%) | 1.0K summaries (33%)
  Top tools: text (33%), mcp__test__list-items (17%), files.read (17%)

COMPRESSED BLOCKS — 3 active (1.0K summary, 9.0K original)
  Tier usage: T1: 600 (2 blocks) | T2: 400 (1 blocks)

  b3 (T2)  4.0K→400  9 msgs  "first "topic""
  b1 (T1)  3.0K→300  5 msgs  "(no topic)"
  ... and 1 more blocks not shown (scope:"compressed", limit:3 for full list)

BILLED INPUT (overflow arm (bounded)): 3500 tok, measured 12m ago

CONTEXT ANALYSIS (this process's lifetime):
injects: 2 in 1.2h
harvest: 1/2 nudges ≥50% of offered (range 25%–100%), 1 under-harvested

Nudge: ACTIVE — T1 effective 2000 >= 1000, growth 1800, usage 65% [first-sight mass]

Compressible ranges (2, oldest first):
  m00010–m00011  2 msgs  999 [tool 50% | text 50%] · 1 user msg
  m100000–m100002  3 msgs  1.0K [tool 33% | text 67%] · 2 user msgs
[/acp-status]`;

test("keeps totals for limited multi-tier lists, handles bounded billing and counts ordinary ranges", () => {
  const result = parseOverviewNotice(multiple);
  assert.ok(result);
  assert.deepEqual(result.blocks, {
    total: 3, original: "9.0K", summary: "1.0K",
    rows: [
      { id: "b3", tier: "T2", original: "4.0K", summary: "400", count: 9, topic: 'first "topic"' },
      { id: "b1", tier: "T1", original: "3.0K", summary: "300", count: 5, topic: "(no topic)" },
    ],
  });
  assert.equal(result.top.length, 3);
  assert.deepEqual(result.billed, { input: 3500, bounded: true, ageMinutes: 12 });
  assert.deepEqual(result.analysis, { injects: 2, duration: "1.2h" });
  assert.equal(result.nudge, "active");
  assert.deepEqual(result.ranges, {
    total: 2,
    rows: [
      { range: "m00010–m00011", count: 2, tokens: "999", toolPercent: 50, textPercent: 50, users: 1 },
      { range: "m100000–m100002", count: 3, tokens: "1.0K", toolPercent: 33, textPercent: 67, users: 2 },
    ],
  });
});

test("requires one complete standalone overview and the original line layout", () => {
  for (const raw of [
    "", "comment\n" + sample, sample + "\nreply", sample + "\n" + sample, "> " + sample,
    "\x60\x60\x60\n" + sample + "\n\x60\x60\x60", sample.replace(/^/gm, "    "), "---\n---\n" + sample,
    title + "\nextra\n" + sample, sample.slice(1), sample.slice(0, -1),
    sample.replace("  1303.8K", "1303.8K"), sample.replace("\n\n  b7", "\n  b7"),
    sample.replace("  16 msgs", " 16 msgs"), sample.replace("COMPRESSED BLOCKS", "RETIRED BLOCKS"),
    sample.replace(/  b7 .+\n/, ""), empty.replace("  No compressed blocks.\n", ""),
    "[acp-status]\nUNCOMPRESSED — 20 | 1 msgs\nSorted by time\n\n  m00001 (20) text\n[/acp-status]",
    "[acp-status]\nCOMPRESSED — 1 blocks | 1.2K original → 386 summary\n[/acp-status]",
  ]) assert.equal(parseOverviewNotice(raw), undefined, raw);
});

test("retains formatRanges protection and explicit caution in the card data", () => {
  const protectedOnly = sample.replace("[tool 100% | text 0%]", "[PROTECTED: exec — not compressible]");
  const dangerous = sample.replace("text 0%]", "text 0%]  ⚠️ NOT recommended unless you are certain.");
  const mixed = sample.replace("[tool 100% | text 0%]", "[720.1K compressible | 8.3K protected: exec] · 1 user msg");
  const row = { range: "m00027–m00028", count: 2, tokens: "728.4K" };
  for (const [raw, expected] of [
    [protectedOnly, { ...row, protectedTokens: "728.4K" }],
    [dangerous, { ...row, toolPercent: 100, textPercent: 0, dangerous: true }],
    [mixed, { ...row, users: 1, compressibleTokens: "720.1K", protectedTokens: "8.3K" }],
  ] as const) {
    const parsed = overviewNoticeSchema.parse(parseOverviewNotice(raw));
    assert.deepEqual(parsed.ranges, { total: 1, rows: [expected] });
    assert.equal(parsed.raw, raw);
  }
  for (const raw of [
    protectedOnly.replace("exec —", "exec, exec —"), protectedOnly.replace("not compressible", "compressible"),
    protectedOnly.replace("compressible]", "compressible] · 1 user msg"), dangerous.replace("certain.", "certain"),
    dangerous.replace("NOT ", ""), mixed.replace("8.3K", "9.0K"), mixed.replace("1 user msg", "2 user msgs"),
  ]) assert.equal(parseOverviewNotice(raw), undefined);
});

test("passes through warnings, inconsistent protected ranges, unknown advice and extra sections", () => {
  for (const raw of [
    sample.replace("Tip: call again", "Tip: urgent"), sample.replace("prompt_cache_key", "other_key"),
    sample.replace("prefix cache.", "prefix cache. Urgent!"),
    sample.replace("BILLED INPUT", "DEAD REFS — missing refs\n\nBILLED INPUT"),
    sample.replace("compression:", "verdict: investigate this\ncompression:"),
    sample.replace("injects: 0", "injects: 0 WARNING"),
    sample.replace("ready: T1 728416", "ready: T1 728416 WARNING"),
    sample.replace("growth 19624", "EMERGENCY: growth 19624"),
    sample.replace("[tool 100% | text 0%]", "[1.0K compressible | 1.0K protected: exec]"),
    sample.replace("envelope off)", "envelope off)\n  ⚠ degraded — example"),
    sample.replace("[/acp-status]", "\nCRITICAL UPDATE READY\n[/acp-status]"),
  ]) assert.equal(parseOverviewNotice(raw), undefined, raw);
});

test("rejects malformed counts, percentages, numbers and incomplete display limits", () => {
  for (const raw of [
    sample.replace("100%", "101%"), sample.replace("exec (100%", "exec (105%"),
    sample.replace("1303.8K", "~1K"), sample.replace("1.2K→", "NaN→"),
    sample.replace("21457", "9007199254740992"), sample.replace("0.0×", "0.0x"),
    sample.replace("16 msgs", "0 msgs"), sample.replace("T2", "T9"), sample.replace("1 active", "2 active"),
    sample.replace("728.4K", "9".repeat(100_000)), sample.replace("m00027", "m00029"),
    multiple.replace("b3", "b1"), multiple.replace("2 blocks", "3 blocks"), multiple.replace("1 more", "2 more"),
    multiple.replace("limit:3", "limit:2"), multiple.replace(/  \.\.\. and .+\n/, ""),
    multiple.replace("ranges (2", "ranges (1"), multiple.replace("tool 50%", "tool 40%"),
    multiple.replace("2 user msgs", "4 user msgs"), multiple.replace("1 user msg", "1 user msgs"),
  ]) assert.equal(parseOverviewNotice(raw), undefined, raw.slice(0, 120));
});

test("accepts ordinary idle and distillation nudges with no range table, with or without billing", () => {
  for (const [line, nudge] of [
    ["idle — max compressible 0 < threshold 45000; growth 20 < floor 22500", "idle"],
    ["idle — growth 15 < floor 350, ready: T1 500, T2 2 blocks (count), blocked: T1 (cadence)", "idle"],
    ["ACTIVE — T2 distill ready: 5 tier-1 blocks >= tier2Trigger 5 (789 tokens), usage 60%", "active"],
    ["ACTIVE — T3 condense ready: 3 tier-2 blocks (1500 tokens) >= 750 (1.5x) and > T2 30 and > T1 effective 20, usage 60%", "active"],
  ]) {
    const raw = sample.replace(/Nudge: [\s\S]+?\n\nSTORAGE/, `Nudge: ${line}\n\nSTORAGE`);
    assert.equal(parseOverviewNotice(raw)?.nudge, nudge);
    const unbilled = parseOverviewNotice(raw.replace(/BILLED INPUT .+\n\n/, ""));
    assert.ok(unbilled);
    assert.equal(unbilled.billed, undefined);
    assert.equal(unbilled.ranges, undefined);
    assert.equal(unbilled.nudge, nudge);
  }
});

test("rejects broken surface metadata, partial sections and long malformed block rows", () => {
  for (const raw of [
    multiple.replace("pack=example v3", "pack=example | "),
    multiple.replace("pack=example v3", "pack=example | host=test | warning"),
    multiple.replace(/  Tier usage:.+\n/, ""), multiple.replace("m00010–m00011", "m00010–m00010"),
    sample.replace("1.2K→386", "7→".repeat(100_000)),
    sample.replace("text (0%)", "text (00%)"),
    sample.replace(/injects:.+\n/, ""), sample.replace("0.0×", ""),
    sample.replace(/PCK SELF-STAMPING.+\n/, "PCK SELF-STAMPING OFF BY DEFAULT\n"),
  ]) assert.equal(parseOverviewNotice(raw), undefined, raw.slice(0, 120));
});
