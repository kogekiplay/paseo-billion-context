// Synthetic standalone acp_status overview in bili 0.1.219's wire format.
export const sampleOverview: string = `[acp-status]
ACTIVE SURFACE: pack=example | host=billion-context 0.1.219 (a1b2c3d4)

CONTEXT BREAKDOWN
  1303.8K tool (100%) | 7 text (0%) | 386 summaries (0%)
  Top tools: exec (100%), text (0%)

COMPRESSED BLOCKS — 1 active (386 summary, 1.2K original)

  b7 (T2)  1.2K→386  16 msgs  "demo planetarium catalog (#8046)"

Tip: call again with scope:"uncompressed" for the compressible-ranges listing (view:"messages" drills into individual refs)

BILLED INPUT (upstream usage): 21457 tok · est-view total 1325700 tok · ratio 0.0×

CONTEXT ANALYSIS (this process's lifetime):
init: 09:37 — 5 msgs / 2.4KiB inbound ≈ 812 tok · largest: user/text ≈376 tok
injects: 0 in 3m · idle gates: mass 6× / growth 2× / cadence 1× / other 3×
compression: 5 commit(s), ~263K tok total

Nudge: idle — growth 19624 < floor 23000, ready: T1 728416

Compressible ranges (1, oldest first):
  m00027–m00028  2 msgs  728.4K [tool 100% | text 0%]

STORAGE — storage: sqlite (unified-only, json envelope off)

PCK SELF-STAMPING OFF BY DEFAULT (instance-level, #5079): bili no longer adds OpenAI's prompt_cache_key to requests on its own. If your upstream routes prefix cache by this key (relays such as workbuddy panel/hub, account pools), turn it back on: set "promptCache": {"routing": "auto"} in billion-context.json or use the web UI switch (or ACP_PROMPT_CACHE_ROUTING=auto) — otherwise traffic may route randomly and miss the prefix cache. Direct official-API users can ignore this.
[/acp-status]`;

const storageAndPck = sampleOverview.slice(sampleOverview.indexOf("STORAGE —"));
export const startedHeavy = "verdict: session started heavy: the first observed request already carried ~46K tok (32 msgs, 184.0KiB) — the context floor was high before any compression ran";
export const climbing = "verdict: usage climbing: new content ≈24K tok/h outpaces T1 compression ≈12K tok/h — the band drifts up until a distillation reset lands";
export const falling = "verdict: usage falling: T1 compression ≈19K tok/h exceeds new content ≈-562.75 tok/h";
export const plateau = "verdict: usage plateau: inflow ≈8210.25 tok/h balances T1 drain ≈8500 tok/h — the band is pinned where they meet, not stuck";
export const underHarvest = "verdict: 2/6 recent nudges under-harvested (worst 12% at 08:16) — the model folded less than the offered pending; nudges are advisory, the kernel never forces a range";
export const ready = "verdict: T2 distillation is mass-ready (summary pool 40K tok ≥ 30K) — a block-merge reset can fire and drop the band sharply";
export const waiting = "verdict: T2 distillation not ready: summary pool 26K tok < 30K threshold — it refills slowly (each T1 fold contributes only its ~1-3K summary)";

const nativeStart = "HOST-NATIVE COMPACTION — the client (codex) compacted this conversation natively at 2032-03-04T08:34:00.123Z";
export const completedNative = nativeStart + " and bili rebased onto it at 2032-03-04T08:35:01.987Z. Refs minted before that boundary no longer resolve — compress only the live refs listed above (DEAD REFS names which ones died).";
export const pendingNative = nativeStart + "; bili has NOT yet rebased onto the compacted view (the rebase lands on the next turn). Refs minted before this boundary stop resolving once it completes — compress only live refs.";

export const heavyOverview = `[acp-status]
ACTIVE SURFACE: pack=example | host=billion-context 0.1.219 (a1b2c3d4)

CONTEXT BREAKDOWN
  45.0K tool (75%) | 15.0K text (25%) | 0 summaries (0%)
  Top tools: exec (75%), text (25%)

COMPRESSED BLOCKS
  No compressed blocks.

Tip: call again with scope:"uncompressed" for the compressible-ranges listing (view:"messages" drills into individual refs)

BILLED INPUT (upstream usage): 54500 tok · est-view total 60000 tok · ratio 0.9×

CONTEXT ANALYSIS (this process's lifetime):
init: 08:10 — 32 msgs / 184.0KiB inbound ≈ 46K tok · largest: assistant/tool exec ≈20K tok
injects: 0 in 28m · idle gates: mass 1× / growth 2× / cadence 0× / other 0×
${startedHeavy}

Nudge: idle — growth 14000 < floor 23000, ready: T1 50000

Compressible ranges (3, oldest first):
  m00401–m00408  8 msgs  20.0K [tool 100% | text 0%]
  m00412–m00420  9 msgs  19.0K [tool 89% | text 11%] · 1 user msg
  m00424–m00428  5 msgs  11.0K [tool 60% | text 40%]

${completedNative}

${storageAndPck}`;

export const uncovered = 'UNCOVERED HISTORY — 51 msg(s) across 9 run(s), ~8.5K tok, sit outside every active block and are absent from the Compressible-ranges list above (older than the protected recent window): '
  + "m03582–m03419 (10 msgs, ~1.5K tok), m03600–m03600 (1 msgs, 375 tok), m03607–m03611 (5 msgs, ~1K tok), m03616–m03619 (4 msgs, 620 tok), m03640–m03651 (12 msgs, ~2.1K tok), +4 more run(s)"
  + '. They keep going upstream raw (runs may sit below the fold-size gate — named for visibility, not as fold suggestions); inspect their rows with scope:"uncompressed".';
export const dead = "DEAD REFS — 7 ref(s) no longer back any visible or folded message (the client history no longer carries them — host-native compaction or a bulk rewrite). Ranges citing them can NEVER compress; target only the live refs listed above: m03002, m03011–m03013, m03018, m03025–m03026";
const blockRows = Array.from({ length: 30 }, (_, i) =>
  `  b${68 - i} (T${i % 3 === 0 ? 2 : 1})  8.0K→800  20 msgs  "constellation ${i + 1}"`).join("\n");

export const largeOverview = `[acp-status]
CONTEXT BREAKDOWN
  123.0K tool (63%) | 18.0K text (9%) | 54.4K summaries (28%)
  Top tools: exec (63%), text (9%)

COMPRESSED BLOCKS — 68 active (54.4K summary, 544.0K original)
  Tier usage: T1: 38.4K (48 blocks) | T2: 16.0K (20 blocks)

${blockRows}
  ... and 38 more blocks not shown (scope:"compressed", limit:68 for full list)

BILLED INPUT (upstream usage): 185040 tok · est-view total 195400 tok · ratio 0.9×

CONTEXT ANALYSIS (this process's lifetime):
init: 08:10 — 32 msgs / 184.0KiB inbound ≈ 46K tok
injects: 9 in 2.3h
harvest: 4/6 nudges ≥50% of offered (range 12%–100%), 2 under-harvested
compression: 72 commit(s), ~600K tok total
${startedHeavy}

Nudge: ACTIVE — T1 effective 120000 >= 65000, growth 51000, usage 72%

Compressible ranges (4, oldest first):
  m04000–m04193  230 msgs  85.0K [tool 91% | text 9%] · 3 user msgs
  m04220–m04236  18 msgs  15.0K [tool 78% | text 22%] · 1 user msg
  m04301–m04321  21 msgs  12.0K [tool 90% | text 10%] · 2 user msgs
  m04350–m04365  16 msgs  8.0K [tool 81% | text 19%] · 1 user msg

${uncovered}

${dead}

${storageAndPck}`;
