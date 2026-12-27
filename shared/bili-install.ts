import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const jobId = z.string().min(1).max(128);
const version = z.string().max(80).regex(/^\d+\.\d+\.\d+-\d+$/)
  .refine(value => !/(^|[.-])0\d/.test(value));
const input = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("check") }),
  z.strictObject({
    action: z.literal("install"),
    confirmed: z.literal(true),
    revision: z.string(),
    expectedVersion: version.optional(),
  }),
  z.strictObject({ action: z.literal("status"), jobId }),
]);
const output = z.strictObject({
  phase: z.enum(["ready", "installing", "installed", "error"]),
  current: version.nullable(),
  latest: version.nullable(),
  relation: z.enum(["unknown", "available", "current", "ahead"]),
  jobId: jobId.optional(),
  binary: z.string().optional(),
  error: z.enum([
    "network", "release", "integrity", "npm", "verify", "filesystem",
    "busy", "settings", "external", "outdated", "changed", "cancelled",
  ]).optional(),
});

export type BiliInstallInput = z.infer<typeof input>;
export type BiliInstallState = z.infer<typeof output>;
export const biliInstallRpc = defineRpc({ name: "bili.install", input, output });
