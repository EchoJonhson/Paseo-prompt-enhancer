import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import type { Bot } from "../shared/bot";
import { PROJECT_OPT_IN, projectStateRpc, type ProjectTemplate } from "../shared/project-bots";
import type { BotSettingsState } from "./useBotSettings";

export const ENABLE_PROJECT_METADATA_KEY = PROJECT_OPT_IN;
export const PROJECT_CHAT_METADATA = { "paseo-team-manager.enabled": false } as const;
export const PROJECT_STATE_QUERY_KEY = ["paseo-prompt-enhancer", "project-state"] as const;

export interface ProjectWorkspaceSummary {
  workspaceId: string;
  name: string;
  directory: string;
}

export interface ProjectSummary {
  projectId: string;
  name: string;
  enabled: boolean;
  workspaces: ProjectWorkspaceSummary[];
}

export interface ProjectState {
  template: ProjectTemplate;
  projects: ProjectSummary[];
}

export type ProjectBinding = NonNullable<Bot["projectBinding"]>;

export function isProjectBot<T extends Pick<Bot, "projectBinding">>(
  bot: T | null | undefined,
): bot is T & { projectBinding: ProjectBinding } {
  return !!bot?.projectBinding;
}

export function isEnabledProjectBot(bot: Pick<Bot, "projectBinding" | "archived"> | null | undefined): boolean {
  return !!bot?.projectBinding && bot.projectBinding.enabled === true && !bot.archived;
}

export function isDisabledProjectBot(bot: Pick<Bot, "projectBinding" | "archived"> | null | undefined): boolean {
  return !!bot?.projectBinding && (bot.projectBinding.enabled !== true || !!bot.archived);
}

export function regularBotsOnly<T extends Pick<Bot, "projectBinding">>(bots: readonly T[]): T[] {
  return bots.filter((bot) => !isProjectBot(bot));
}

export function enabledProjectBotsOnly<T extends Pick<Bot, "projectBinding" | "archived">>(bots: readonly T[]): T[] {
  return bots.filter((bot) => isEnabledProjectBot(bot));
}

export function isProjectBotChatAllowed(
  bot: Pick<Bot, "projectBinding" | "archived" | "hostId" | "cwd"> | null | undefined,
  isLocalHost: boolean,
): { ok: true; workspaceId: string; cwd: string } | { ok: false; reason: "disabled" | "remote" | "missing-workspace" } {
  if (!bot?.projectBinding || !bot.projectBinding.enabled || bot.archived) {
    return { ok: false, reason: "disabled" };
  }
  if (!isLocalHost || bot.hostId !== null) {
    return { ok: false, reason: "remote" };
  }
  if (!bot.projectBinding.workspaceId || !bot.cwd) {
    return { ok: false, reason: "missing-workspace" };
  }
  return { ok: true, workspaceId: bot.projectBinding.workspaceId, cwd: bot.cwd };
}

export function useProjectState(enabled = true) {
  const getState = useRpc(projectStateRpc);
  return useQuery({
    queryKey: PROJECT_STATE_QUERY_KEY,
    enabled,
    staleTime: 15_000,
    queryFn: () => getState({}),
  });
}

function findEnabledProjectBot(state: BotSettingsState, botId: string): Bot | null {
  if (state.status !== "ready") return null;
  const bot = state.values.bots.find((entry) => entry.id === botId);
  return bot && isEnabledProjectBot(bot) ? bot : null;
}

/**
 * Reloads host settings until a freshly opened/reused project bot appears as enabled.
 * Keeps callers from navigating before the standard Bot record is reflected in settings.
 */
export async function reloadSettingsUntilBot(
  latest: { current: BotSettingsState },
  botId: string,
  options: { attempts?: number; delayMs?: number } = {},
): Promise<Bot | null> {
  const attempts = Math.max(1, options.attempts ?? 8);
  const delayMs = options.delayMs ?? 50;
  for (let attempt = 0; attempt < attempts; attempt++) {
    await latest.current.reload();
    await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 0 : delayMs));
    const found = findEnabledProjectBot(latest.current, botId);
    if (found) return found;
  }
  return findEnabledProjectBot(latest.current, botId);
}
