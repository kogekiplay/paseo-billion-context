import { largeOverview } from "./overview.ts";

// Synthetic diagnostics. The archive covers more blocks than these two events.
const ids = Array.from({ length: 697 }, (_, index) => `b${101 + index * 3}`);
const archive = `PRE-COMPACTION ARCHIVE — 741 block(s): content left the session history (client native compaction or an unannounced history rewrite) and decompress is unavailable.
  741: covered substrate destroyed by unannounced client history rewrite (#2695)
  per-block ids + reasons: acp_status({ archiveDetail: true })`;

const conflicts = `COMPRESSION CONFLICTS — 2 event(s) in this session (2 active · 0 historical; active = within 7 days). Diagnostic evidence that something outside bili touched this conversation — how strong that evidence is is tiered below:
  [2032-02-29 21:32:10Z] orphan-reap — reaped ${ids.length} zombie fold block(s) [${ids.join(", ")}]: covered substrate majority-absent for 3 consecutive passes (#2695)
  [2032-03-01 21:32:11Z] orphan-reap — reaped 1 zombie fold block(s) [b2309]: covered substrate majority-absent for 3 consecutive passes (#2695)
Every event above is an UNCONFIRMED signal: history changes were observed (rewrites without a recognized compaction marker, summarized blocks leaving the client history) and/or name-only [suspected] plugin matches, but nothing here identifies WHO rewrote the conversation — the cause is not confirmed. Do not drop a read-only tool or viewer on the strength of these records; verify the named plugins and the client's auto-compaction settings before acting.

Fix (codex): BILI_CODEX_COMPACT=intercept by default: bili intercepts codex compaction in every form — explicit (/compact, /responses/compact, compaction_trigger) and the inline auto-compact that transits as an ordinary turn detected by its SUMMARIZATION_PROMPT template (#3008) — if you set pass, remove the override; a compaction bili merely observed (pass/gate) is rebased post-hoc (#2372)
docs/configuration.md → "Detecting other compression plugins (#1206)"`;

const paths = "UNRECOGNIZED PATHS (instance-level): 5 request(s) to 2 path(s) matched no known protocol (/chat/completions, /llm_raw_chat, /v1/messages, /responses, …) since instance start — they were relayed byte-for-byte and CANNOT be compressed (/demo/stars×4, /demo/moons×1). If you expected compression here, that endpoint's path is not in bili's protocol table. Exact per-path counts: the unrecognizedPaths field of GET /__bili/stats.";

export const historyOverview = largeOverview
  .replace("PCK SELF", `${archive}\n\n${conflicts}\n\nPCK SELF`)
  .replace("\n[/acp-status]", `\n\n${paths}\n[/acp-status]`);
