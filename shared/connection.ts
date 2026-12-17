import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const model = z.string().trim().max(256).refine((value) => !/[\0\r\n]/.test(value) && !/^sk-/i.test(value));
const api = z.object({
  type: z.literal("api"),
  protocol: z.enum(["responses", "chat", "messages"]),
  baseUrl: z.string().trim().min(1).max(2048),
  model: model.default(""),
  auth: z.enum(["bearer", "x-api-key"]),
  credential: z.enum(["session", "env"]),
}).strict();
export type ApiConnection = z.infer<typeof api>;
export const ConnectionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("follow") }).strict(),
  z.object({
    type: z.literal("cli"), provider: z.enum(["codex", "claude"]),
    model: model.optional(), effort: z.string().trim().min(1).max(32).optional(),
  }).strict(),
  api,
]);
export type Connection = z.infer<typeof ConnectionSchema>;

export function endpointUrl(c: ApiConnection, models = false): string {
  const base = c.baseUrl.trim();
  const invalid = "Use a valid HTTPS or loopback HTTP API URL without credentials, query or fragment.";
  let url: URL;
  try { url = new URL(base); } catch { throw new Error(invalid); }
  if (!/^https?:\/\/[^/]/i.test(base) || /[\\\s?#]|%2f|%5c/i.test(base) || url.username || url.password ||
      (url.protocol !== "https:" && !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(base))) throw new Error(invalid);
  const path = url.pathname.replace(/\/+$/, "") || "/v1";
  const prefix = path.replace(/(?:\/(?:responses|chat\/completions|messages|models))+$/, "");
  return url.origin + prefix + "/" + (models ? "models" : c.protocol === "chat" ? "chat/completions" : c.protocol);
}

export const connectionRpc = defineRpc({
  name: "bots.enhance.connection",
  input: z.object({
    action: z.enum(["get", "inspect", "save", "test", "models", "clear"]),
    connection: ConnectionSchema.optional(),
    apiKey: z.string().trim().max(8192).regex(/^[!-~]*$/).optional(),
  }).strict(),
  output: z.object({
    connection: ConnectionSchema, configured: z.boolean(), source: z.string().optional(),
    endpoint: z.string().optional(), model: z.string().optional(), models: z.array(z.string()).optional(),
    latencyMs: z.number().int().nonnegative().optional(),
  }).strict(),
});
