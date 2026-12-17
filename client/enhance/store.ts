import type { ComponentType } from "react";
import { useSyncExternalStore } from "react";
import type { PluginComposer, PluginComposerPillPopoverProps, PluginComposerSelector } from "@getpaseo/plugin/client";
import {
  DEFAULT_ENHANCE,
  type EnhanceInput,
  type EnhanceMode,
  type EnhanceQuestion,
  type EnhanceResult,
  type EnhanceSettings,
  type EnhanceTurn,
} from "../../shared/enhance";
import { newUuid } from "../../shared/uuid";
import type { ProjectState } from "../project-bots";

export const ENHANCE_PROMPT_MAX_CHARS = 16_000;
const MAX_TURNS = 12;
const MAX_TURNS_CHARS = 24_000;

export function isPromptEnhanceable(prompt: string): boolean {
  return !!prompt.trim() && prompt.length <= ENHANCE_PROMPT_MAX_CHARS;
}

export type EnhanceScopeReason =
  | "unreliable-mapping"
  | "unreliable-agent"
  | "project-disabled"
  | "no-project"
  | "remote-host";

export interface EnhanceScope {
  trusted: boolean;
  projectId?: string;
  workspaceId?: string;
  agentId?: string;
  projectName?: string;
  reason?: EnhanceScopeReason;
}

export interface EnhanceSession {
  targetKey: string;
  open: boolean;
  deepOpen: boolean;
  requestId: string | null;
  status: "idle" | "loading" | "clarification" | "preview" | "unchanged" | "error";
  mode: EnhanceMode;
  originalPrompt: string;
  turns: EnhanceTurn[];
  questions: EnhanceQuestion[];
  previewText: string;
  previewKind: "ready" | "draft" | null;
  reason: string | null;
  error: string | null;
  overwriteSeenText: string | null;
  /** Target instance token bound at session start; mismatches block accept & undo writes. */
  boundTarget: string | null;
  undo: { beforeText: string; afterText: string } | null;
}

export interface EnhanceRpcRunner {
  enhance(input: EnhanceInput): Promise<EnhanceResult>;
  cancel(input: { requestId: string }): Promise<{ ok: boolean }>;
}

export interface EnhanceAdapter {
  isValid?(): boolean;
  targetToken?(): string | null;
  readPrompt(): string;
  applyPrompt(nextText: string): Promise<void> | void;
  blockApplyReason?(): string | null;
}

export interface RegisteredAgentPill {
  hostId: string;
  agentId: string;
  workspaceId: string;
  isProjectBot: boolean;
  openPopover(Content: ComponentType<PluginComposerPillPopoverProps>): void;
}

const EMPTY_SESSION: EnhanceSession = Object.freeze({
  targetKey: "",
  open: false,
  deepOpen: false,
  requestId: null,
  status: "idle",
  mode: DEFAULT_ENHANCE.mode,
  originalPrompt: "",
  turns: [],
  questions: [],
  previewText: "",
  previewKind: null,
  reason: null,
  error: null,
  overwriteSeenText: null,
  boundTarget: null,
  undo: null,
});

export function restoreView(session: Pick<EnhanceSession, "previewText" | "questions">): "preview" | "clarification" | "idle" {
  if (session.previewText) return "preview";
  if (session.questions.length > 0) return "clarification";
  return "idle";
}

export function resolveEnhanceSettings(raw: Partial<EnhanceSettings> | null | undefined): EnhanceSettings {
  return { ...DEFAULT_ENHANCE, ...(raw ?? {}) };
}

function sanitizeTurns(turns: readonly EnhanceTurn[]): EnhanceTurn[] {
  return turns
    .map((t) => ({
      question: t.question.replace(/\0/g, "").trim().slice(0, 2_000),
      answer: t.answer.replace(/\0/g, "").trim().slice(0, 8_000),
    }))
    .filter((t) => t.question.length > 0 && t.answer.length > 0);
}

function withinTurnLimit(turns: readonly EnhanceTurn[]): boolean {
  return (
    turns.length <= MAX_TURNS &&
    turns.reduce((n, t) => n + t.question.length + t.answer.length, 0) <= MAX_TURNS_CHARS
  );
}

export function buildEnhanceInput(options: {
  requestId: string;
  mode: EnhanceMode;
  prompt: string;
  scope: EnhanceScope;
  turns: readonly EnhanceTurn[];
  settings: EnhanceSettings;
}): EnhanceInput {
  const prompt = options.prompt.replace(/\0/g, "");
  if (!prompt.trim()) throw new Error("Prompt is empty.");
  if (prompt.length > ENHANCE_PROMPT_MAX_CHARS) throw new Error("Prompt exceeds 16,000 characters.");
  const turns = sanitizeTurns(options.turns);
  if (!withinTurnLimit(turns)) throw new Error("turns_limit");

  const { trusted, agentId, workspaceId, projectId } = options.scope;
  return {
    requestId: options.requestId,
    mode: trusted ? options.mode : "quick",
    prompt,
    turns,
    ...(trusted && agentId ? { agentId } : {}),
    ...(trusted && workspaceId ? { workspaceId } : {}),
    ...(trusted && projectId ? { projectId } : {}),
    history: trusted ? options.settings.history : false,
    research: trusted ? options.settings.research : false,
  };
}

export function resolveEnhanceScope(options: {
  isLocalHost?: boolean;
  workspaceId: string | null | undefined;
  agentId?: string | null;
  expectedProjectId?: string | null;
  background?: boolean;
  unreliableReason?: "unreliable-mapping" | "unreliable-agent";
  projectState: ProjectState | null | undefined;
}): EnhanceScope {
  if (options.isLocalHost === false) return { trusted: false, reason: "remote-host" };
  if (options.unreliableReason) return { trusted: false, reason: options.unreliableReason };
  if (options.background || !options.workspaceId || !options.projectState) {
    return { trusted: false, reason: "no-project" };
  }
  const project = options.projectState.projects.find((p) =>
    p.workspaces.some((ws) => ws.workspaceId === options.workspaceId),
  );
  if (!project) return { trusted: false, reason: "no-project" };
  if (options.expectedProjectId && options.expectedProjectId !== project.projectId) {
    return { trusted: false, reason: "unreliable-mapping" };
  }
  if (!project.enabled) {
    return { trusted: false, reason: "project-disabled", projectName: project.name };
  }
  return {
    trusted: true,
    projectId: project.projectId,
    workspaceId: options.workspaceId,
    ...(options.agentId ? { agentId: options.agentId } : {}),
    projectName: project.name,
  };
}

// ---------------------------------------------------------------- store & pill registry

interface OfficialTargetEntry {
  token: string | null;
  prev: PluginComposer | null;
  context: PluginComposer["context"] | null;
  prompt: string;
  attachmentsLen: number;
  provider: string | null;
  model: string | null;
  mode: string | null;
  thinking: string | null;
}

const sessions = new Map<string, EnhanceSession>();
const pills = new Map<string, RegisteredAgentPill>();
const officialTargets = new Map<string, OfficialTargetEntry>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

function snapshotTarget(token: string, cur: PluginComposer): OfficialTargetEntry {
  return {
    token,
    prev: cur,
    context: cur.context,
    prompt: cur.prompt,
    attachmentsLen: cur.attachments.length,
    provider: cur.agent.provider,
    model: cur.agent.model,
    mode: cur.agent.mode,
    thinking: cur.agent.thinking,
  };
}

function isSameTargetUpdate(entry: OfficialTargetEntry, next: PluginComposer): boolean {
  return (
    entry.context === next.context &&
    (entry.prompt !== next.prompt ||
      entry.attachmentsLen !== next.attachments.length ||
      entry.provider !== next.agent.provider ||
      entry.model !== next.agent.model ||
      entry.mode !== next.agent.mode ||
      entry.thinking !== next.agent.thinking)
  );
}

/**
 * Tracks a unique official composer per targetKey. Transitions to 0 or >1 composers, or
 * direct replacement by a different instance, mint a new token so stale previews/undo cannot write.
 */
export function syncOfficialTarget(
  targetKey: string,
  composers: readonly PluginComposer[],
): { composer: PluginComposer | null; token: string | null } {
  if (composers.length !== 1) {
    officialTargets.set(targetKey, {
      token: null,
      prev: null,
      context: null,
      prompt: "",
      attachmentsLen: 0,
      provider: null,
      model: null,
      mode: null,
      thinking: null,
    });
    return { composer: null, token: null };
  }
  const cur = composers[0]!;
  const entry = officialTargets.get(targetKey);
  if (!entry || !entry.token || !entry.prev) {
    const token = newUuid();
    officialTargets.set(targetKey, snapshotTarget(token, cur));
    return { composer: cur, token };
  }
  if (Object.is(cur, entry.prev)) {
    return { composer: cur, token: entry.token };
  }
  if (isSameTargetUpdate(entry, cur)) {
    officialTargets.set(targetKey, snapshotTarget(entry.token, cur));
    return { composer: cur, token: entry.token };
  }
  const token = newUuid();
  officialTargets.set(targetKey, snapshotTarget(token, cur));
  return { composer: cur, token };
}

export const enhanceStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  get(targetKey: string): EnhanceSession {
    return sessions.get(targetKey) ?? EMPTY_SESSION;
  },
  update(targetKey: string, mutate: (current: EnhanceSession) => EnhanceSession): EnhanceSession {
    const current = sessions.get(targetKey) ?? { ...EMPTY_SESSION, targetKey, turns: [], questions: [] };
    const next = mutate(current);
    sessions.set(targetKey, next);
    emit();
    return next;
  },
  delete(targetKey: string): void {
    if (sessions.delete(targetKey)) emit();
  },
};

export function useEnhanceSession(targetKey: string): EnhanceSession {
  return useSyncExternalStore(
    enhanceStore.subscribe,
    () => enhanceStore.get(targetKey),
    () => enhanceStore.get(targetKey),
  );
}

export function registerAgentPill(pill: RegisteredAgentPill): () => void {
  const key = `${pill.hostId}\0${pill.agentId}`;
  pills.set(key, pill);
  emit();
  return () => {
    if (pills.get(key) === pill) {
      pills.delete(key);
      emit();
    }
  };
}

/** Strict Object.is match; never guesses on 0 or >1 matches. */
export function matchAgentPill(
  hostId: string,
  composer: PluginComposer,
  resolveComposers: ((selector: PluginComposerSelector) => readonly PluginComposer[]) | undefined,
): RegisteredAgentPill | null {
  if (composer.context !== "agent" || !resolveComposers) return null;
  const matches: RegisteredAgentPill[] = [];
  for (const pill of pills.values()) {
    if (pill.hostId !== hostId) continue;
    try {
      const resolved = resolveComposers({ agentId: pill.agentId });
      if (resolved.length === 1 && Object.is(resolved[0], composer)) matches.push(pill);
    } catch {
      continue;
    }
  }
  return matches.length === 1 ? matches[0]! : null;
}

export function resetEnhanceStoreForTests(): void {
  sessions.clear();
  pills.clear();
  officialTargets.clear();
  emit();
}

// ---------------------------------------------------------------- actions

function cancelActive(targetKey: string, runner?: EnhanceRpcRunner): void {
  const rid = enhanceStore.get(targetKey).requestId;
  if (rid && runner) void runner.cancel({ requestId: rid }).catch(() => {});
}

export async function runEnhance(options: {
  targetKey: string;
  scope: EnhanceScope;
  settings: EnhanceSettings;
  runner: EnhanceRpcRunner;
  mode?: EnhanceMode;
  addedTurns?: EnhanceTurn[];
  deepOpen?: boolean;
  initialPrompt?: string;
  boundTarget?: string | null;
}): Promise<boolean> {
  const { targetKey, scope, settings, runner } = options;
  const existing = enhanceStore.get(targetKey);
  const originalPrompt = options.initialPrompt ?? existing.originalPrompt;
  const extra = options.addedTurns ? sanitizeTurns(options.addedTurns) : [];
  if (options.addedTurns && extra.length === 0) return false;
  const nextTurns = [...(options.initialPrompt !== undefined ? [] : existing.turns), ...extra];

  if (!withinTurnLimit(nextTurns)) {
    enhanceStore.update(targetKey, (cur) => ({
      ...cur,
      status: cur.previewText ? "preview" : "error",
      error: "turns_limit",
    }));
    return false;
  }

  cancelActive(targetKey, runner);
  const requestId = newUuid();
  let input: EnhanceInput;
  try {
    input = buildEnhanceInput({
      requestId,
      mode: scope.trusted ? (options.mode ?? existing.mode) : "quick",
      prompt: originalPrompt,
      scope,
      turns: nextTurns,
      settings,
    });
  } catch (error) {
    enhanceStore.update(targetKey, (cur) => ({
      ...cur,
      open: true,
      requestId: null,
      status: "error",
      error: error instanceof Error ? error.message : String(error),
    }));
    return false;
  }

  enhanceStore.update(targetKey, (cur) => ({
    ...cur,
    targetKey,
    open: true,
    deepOpen: options.deepOpen ?? (input.mode === "deep" ? true : cur.deepOpen),
    requestId,
    status: "loading",
    mode: input.mode,
    originalPrompt,
    turns: nextTurns,
    ...(options.initialPrompt !== undefined
      ? { questions: [], previewText: "", previewKind: null, reason: null, boundTarget: options.boundTarget ?? null }
      : {}),
    error: null,
    overwriteSeenText: null,
  }));

  try {
    const result = await runner.enhance(input);
    if (enhanceStore.get(targetKey).requestId !== requestId) return false;

    enhanceStore.update(targetKey, (cur) => {
      if (result.type === "ready" || result.type === "draft") {
        return {
          ...cur,
          open: true,
          deepOpen: false,
          requestId: null,
          status: "preview",
          previewText: result.prompt,
          previewKind: result.type,
          questions: [],
          reason: null,
          error: null,
          overwriteSeenText: null,
        };
      }
      if (result.type === "clarification") {
        return { ...cur, open: true, requestId: null, status: "clarification", questions: result.questions, reason: null, error: null };
      }
      if (result.type === "deep" && scope.trusted) {
        return { ...cur, open: true, deepOpen: true, mode: "deep", requestId: null, status: "idle", questions: [], reason: result.reason, error: null };
      }
      if (result.type === "unchanged" || result.type === "deep") {
        return { ...cur, open: true, deepOpen: false, requestId: null, status: "unchanged", reason: result.reason, error: null };
      }
      return cur;
    });
    return true;
  } catch (error) {
    if (enhanceStore.get(targetKey).requestId !== requestId) return false;
    enhanceStore.update(targetKey, (cur) => ({
      ...cur,
      requestId: null,
      status: "error",
      error: error instanceof Error && error.message ? error.message : String(error),
    }));
    return false;
  }
}

export async function startEnhance(options: {
  targetKey: string;
  prompt: string;
  scope: EnhanceScope;
  settings: EnhanceSettings;
  runner: EnhanceRpcRunner;
  boundTarget?: string | null;
}): Promise<void> {
  if (!options.scope.trusted) {
    cancelActive(options.targetKey, options.runner);
    enhanceStore.update(options.targetKey, (cur) => ({
      ...EMPTY_SESSION,
      targetKey: options.targetKey,
      open: true,
      mode: "quick",
      originalPrompt: options.prompt,
      boundTarget: options.boundTarget ?? null,
      undo: cur.undo,
    }));
    return;
  }
  await runEnhance({
    ...options,
    mode: options.settings.mode,
    deepOpen: options.settings.mode === "deep",
    initialPrompt: options.prompt,
  });
}

export function patchEnhance(targetKey: string, patch: Partial<EnhanceSession>): void {
  enhanceStore.update(targetKey, (cur) => ({ ...cur, ...patch }));
}

export function cancelEnhance(targetKey: string, runner: EnhanceRpcRunner): void {
  cancelActive(targetKey, runner);
  enhanceStore.update(targetKey, (cur) => ({
    ...cur,
    requestId: null,
    status: restoreView(cur),
    error: null,
  }));
}

export function closeEnhance(targetKey: string, runner?: EnhanceRpcRunner): void {
  cancelActive(targetKey, runner);
  patchEnhance(targetKey, { open: false, deepOpen: false, requestId: null, overwriteSeenText: null, error: null });
}

export function disposeEnhance(targetKey: string, runner?: EnhanceRpcRunner): void {
  cancelActive(targetKey, runner);
  officialTargets.delete(targetKey);
  enhanceStore.delete(targetKey);
}

function isTargetMatched(session: EnhanceSession, adapter: EnhanceAdapter): boolean {
  if (adapter.isValid && !adapter.isValid()) return false;
  if (session.boundTarget !== null && adapter.targetToken && adapter.targetToken() !== session.boundTarget) {
    return false;
  }
  return true;
}

export type AcceptOutcome =
  | { status: "applied" }
  | { status: "needs-confirm" }
  | { status: "invalid" }
  | { status: "blocked"; reason: string };

export async function acceptEnhance(
  targetKey: string,
  adapter: EnhanceAdapter,
  forceOverwrite = false,
): Promise<AcceptOutcome> {
  const session = enhanceStore.get(targetKey);
  if (!session.previewText.trim()) return { status: "blocked", reason: "empty" };
  if (!isTargetMatched(session, adapter)) return { status: "invalid" };
  const blocked = adapter.blockApplyReason?.();
  if (blocked) return { status: "blocked", reason: blocked };

  const currentPrompt = adapter.readPrompt();
  if (currentPrompt !== session.originalPrompt) {
    if (!forceOverwrite || session.overwriteSeenText !== currentPrompt) {
      patchEnhance(targetKey, { overwriteSeenText: currentPrompt });
      return { status: "needs-confirm" };
    }
  }

  const nextText = session.previewText;
  await adapter.applyPrompt(nextText);
  patchEnhance(targetKey, {
    open: false,
    deepOpen: false,
    requestId: null,
    overwriteSeenText: null,
    undo: { beforeText: currentPrompt, afterText: nextText },
  });
  return { status: "applied" };
}

export type UndoOutcome = "restored" | "diverged" | "invalid" | "none" | "blocked";

export async function undoEnhance(targetKey: string, adapter: EnhanceAdapter): Promise<UndoOutcome> {
  const session = enhanceStore.get(targetKey);
  if (!session.undo) return "none";
  if (!isTargetMatched(session, adapter)) return "invalid";
  if (adapter.blockApplyReason?.()) return "blocked";
  if (adapter.readPrompt() !== session.undo.afterText) {
    patchEnhance(targetKey, { undo: null });
    return "diverged";
  }
  await adapter.applyPrompt(session.undo.beforeText);
  patchEnhance(targetKey, { undo: null });
  return "restored";
}
