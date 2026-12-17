import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const Mode = z.enum(["quick", "smart", "deep"]);
export type EnhanceMode = z.infer<typeof Mode>;
export const EnhanceSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  mode: Mode.default("smart"),
  history: z.boolean().default(true),
  research: z.boolean().default(true),
}).strict();
export type EnhanceSettings = z.infer<typeof EnhanceSettingsSchema>;
export const DEFAULT_ENHANCE = EnhanceSettingsSchema.parse({});

const text = (limit: number) => z.string().max(limit).refine((value) => !!value.trim() && !value.includes("\0"));
const Id = text(512);
const RequestId = z.uuid();
const Question = z.object({
  title: text(500),
  multiple: z.boolean(),
  options: z.array(text(300)).max(4),
}).strict();
export type EnhanceQuestion = z.infer<typeof Question>;
export const EnhanceResultSchema = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["ready", "draft"]), prompt: text(24_000) }).strict(),
  z.object({ type: z.literal("clarification"), questions: z.array(Question).min(1).max(3) }).strict(),
  z.object({ type: z.enum(["deep", "unchanged"]), reason: text(600) }).strict(),
]);
export type EnhanceResult = z.infer<typeof EnhanceResultSchema>;

export const enhanceRpc = defineRpc({
  name: "bots.enhance",
  input: z.object({
    requestId: RequestId,
    mode: Mode,
    prompt: text(16_000),
    agentId: Id.optional(),
    workspaceId: Id.optional(),
    projectId: Id.optional(),
    turns: z.array(z.object({ question: text(2000), answer: text(8000) }).strict()).max(12),
    history: z.boolean().optional(),
    research: z.boolean().optional(),
  }).strict().refine(({ turns }) => turns.reduce((n, turn) => n + turn.question.length + turn.answer.length, 0) <= 24_000,
    "Discussion exceeds 24,000 characters."),
  output: EnhanceResultSchema,
});
export type EnhanceInput = z.infer<typeof enhanceRpc.input>;
export type EnhanceTurn = EnhanceInput["turns"][number];

export const cancelEnhanceRpc = defineRpc({
  name: "bots.enhance.cancel",
  input: z.object({ requestId: RequestId }).strict(),
  output: z.object({ ok: z.boolean() }).strict(),
});
