import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

const origin = (value: string, protocols: string[], local = false) => {
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) && url.port !== "0"
      && /^https?:\/\/[^/]+\/?$/i.test(value)
      && (!local || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      && !url.username && !url.password && url.pathname === "/"
      && !url.search && !url.hash && !/[?#\\\s]/.test(value);
  } catch {
    return false;
  }
};

const budgets = z.string().trim().max(8192).refine((raw) => {
  if (!raw) return true;
  try {
    const values = JSON.parse(raw);
    return values && typeof values === "object" && !Array.isArray(values)
      && Object.entries(values).every(([id, value]) =>
        /^[a-zA-Z0-9][\w./:-]{0,159}$/.test(id)
        && typeof value === "number" && Number.isSafeInteger(value) && value > 0);
  } catch {
    return false;
  }
}, "Expected a JSON object mapping model IDs to positive token counts").default("");

export const settingsSchema = z.object({
  enabled: z.boolean().default(true),
  antigravity: z.boolean().default(true),
  codex: z.boolean().default(false),
  codexUpstream: z.enum(["configured", "chatgpt", "api"]).default("configured"),
  claude: z.boolean().default(false),
  mode: z.enum(["managed", "external"]).default("managed"),
  biliCheckUpdates: z.boolean().default(false),
  binary: z.string().trim().max(1024).regex(/^(?:bili|(?:\/|[A-Za-z]:[\\/])[^\0\r\n]+)$/).default("bili"),
  port: z.number().int().min(0).max(65535).refine((v) => v === 0 || v >= 1024).default(0),
  externalUrl: z.string().trim().refine((v) => origin(v, ["http:"], true),
    "Use a loopback HTTP origin").default("http://127.0.0.1:8787"),
  upstreamMode: z.enum(["auto", "direct", "manual"]).default("auto"),
  upstreamProxy: z.string().trim().refine((v) => !v || origin(v, ["https:", "http:"]),
    "Use an HTTP(S) proxy origin without credentials").default(""),
  target: z.string().trim().refine((v) => origin(v, ["https:"]),
    "Use a trusted HTTPS origin").default("https://daily-cloudcode-pa.googleapis.com"),
  failOpen: z.boolean().default(true),
  workspaces: z.string().trim().max(8192).default(""),
  modelWindows: budgets,
  modelMaxOutputs: budgets,
}).refine((s) => s.mode !== "managed" || s.upstreamMode !== "manual" || !!s.upstreamProxy,
  { path: ["upstreamProxy"], message: "Manual mode requires a proxy URL" });

export type Settings = z.infer<typeof settingsSchema>;
export const DEFAULT_SETTINGS = settingsSchema.parse({});
export const settingsDefinition = defineSettings({
  id: "proxy",
  scope: "host",
  version: 1,
  schema: settingsSchema,
});
