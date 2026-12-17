import { createHash, randomUUID } from "node:crypto";
import { lstat, stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import type { PluginHookEvents, PluginServerContext } from "@getpaseo/plugin/server";
import { BOT_LABEL, BotSchema, SOUL_MAX_BYTES, type Bot, type BotSettingsValues } from "../shared/bot";
import { isBotWorkspace, isNotBotChat, matchesProjectWorkspace, ROUTINE_LABEL } from "../shared/chat";
import { ASKED_BY_LABEL } from "../shared/handoff";
import type { EnhanceInput } from "../shared/enhance";
import {
  PROJECT_OPT_IN, PROJECT_SOUL, TEAM_MANAGER_ENABLED, ProjectTemplateSchema,
  projectStateRpc, projectTemplateRpc, projectToggleRpc, projectOpenRpc,
  type ProjectAccess, type ProjectTemplate, type ProjectState,
} from "../shared/project-bots";
import { pluginDataPath } from "./bot-home";
import type { DaemonControl } from "./daemon-control";
import type { BotsHost } from "./host";
import type { PaseoApi } from "./paseo";

type Project = Awaited<ReturnType<PaseoApi["projects"]["list"]>>["projects"][number];
type Workspace = Awaited<ReturnType<PaseoApi["workspaces"]["list"]>>["entries"][number];
type Created = PluginHookEvents["workspace.create.after"]["workspace"];
type Scope = Pick<ProjectAccess, "serverId" | "projectId" | "identity">;

const unavailable = () => new Error("The project or workspace is unavailable or has changed. Reopen it from Projects.");
const disabled = () => new Error("Prompt Architect is disabled for this project.");
const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// Managed workspaces from this or another plugin are private data, not user projects.
function visibleDirectory(path: string | undefined | null) {
  if (!path || !isAbsolute(path)) return false;
  const root = resolve(path);
  const data = dirname(resolve(pluginDataPath()));
  return root !== data && !root.startsWith(data + sep);
}

function projectVisible(project: Project) {
  return !!project.projectId && visibleDirectory(project.projectRootPath);
}

async function hostId(api: PaseoApi) {
  const id = (await api.hosts.list()).self.serverId;
  if (!id) throw new Error("Cannot identify this Paseo host.");
  return id;
}

// A path alone can refer to an entirely different checkout after a delete/recreate.
// Never create a missing folder and never substitute the project root for a workspace.
async function directoryIdentity(path: string) {
  if (!isAbsolute(path)) throw unavailable();
  const info = await stat(path, { bigint: true }).catch(() => null);
  if (!info?.isDirectory()) throw unavailable();
  return digest(path, String(info.dev), String(info.ino), String(info.birthtimeNs));
}

async function scopeOf(serverId: string, project: Project): Promise<Scope> {
  return {
    serverId, projectId: project.projectId,
    identity: digest(project.projectKey ?? null, project.projectKind, await directoryIdentity(project.projectRootPath)),
  };
}

function sameScope(a: Scope, b: Scope) {
  return a.serverId === b.serverId && a.projectId === b.projectId && a.identity === b.identity;
}

async function currentProject(api: PaseoApi, serverId: string, projectId: string) {
  const matches = (await api.projects.list()).projects.filter((project) => project.projectId === projectId);
  if (matches.length !== 1 || !projectVisible(matches[0]!)) throw unavailable();
  const project = matches[0]!;
  return { project, scope: await scopeOf(serverId, project) };
}

async function currentWorkspace(api: PaseoApi, project: Project, workspaceId: string, snapshot?: Workspace) {
  const workspace = snapshot ?? await api.workspaces.ref(workspaceId).refresh();
  const path = workspace?.workspaceDirectory;
  if (!workspace || !path || !visibleDirectory(path) || !matchesProjectWorkspace(project, workspace, workspaceId, path)) throw unavailable();
  return { workspace, path, identity: digest(workspace.createdAt ?? null, await directoryIdentity(path)) };
}

async function allWorkspaces(api: PaseoApi) {
  const entries: Workspace[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await api.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    entries.push(...page.entries);
    if (!page.pageInfo?.hasMore) break;
    cursor = page.pageInfo.nextCursor ?? undefined;
    if (!cursor || seen.has(cursor)) throw new Error("Could not load the next page of workspaces.");
    seen.add(cursor);
  } while (cursor);
  return entries;
}

export async function templateFor(values: BotSettingsValues, api?: PaseoApi): Promise<ProjectTemplate> {
  if (values.projectTemplate) return values.projectTemplate;
  const available = (await api?.providers.snapshot().catch(() => null))?.entries.filter((entry) => entry.enabled && entry.status === "ready") ?? [];
  const provider = values.defaults?.provider || available.find((entry) => entry.provider === "codex")?.provider || available[0]?.provider || "codex";
  return { provider, soul: PROJECT_SOUL, model: null, thinkingOptionId: null, skillIds: [], mcpServerIds: [] };
}

function projectBot(template: ProjectTemplate, project: Project, workspace: Workspace, path: string, previous?: Bot): Bot {
  const now = new Date().toISOString();
  const label = [project.projectDisplayName, workspace.title || workspace.name].filter(Boolean).join(" · ");
  return BotSchema.parse({
    ...template,
    projectBinding: { projectId: project.projectId, workspaceId: workspace.id, enabled: true },
    id: previous?.id ?? "project-" + randomUUID(),
    name: label ? `Prompt Architect · ${label}` : "Prompt Architect",
    title: "需求架构师",
    avatar: { seed: "prompt-architect", style: "orbital" },
    cwd: path, chatWorkspace: "visible", memory: false, contactBots: "off",
    createdAt: previous?.createdAt ?? now, updatedAt: previous?.updatedAt ?? now,
  });
}

function accessFor(values: BotSettingsValues, scope: Scope) {
  const access = values.projectAccess?.find((entry) => sameScope(entry, scope));
  if (!access?.enabled) throw disabled();
  return access;
}

/** A composer can precede the first Project Bot chat. Verify the same scope as open(), without saving a bot. */
export async function enhanceSource(api: PaseoApi, values: BotSettingsValues, input: EnhanceInput, follow = true) {
  const { agentId, workspaceId, projectId } = input;
  if (!agentId && !workspaceId && !projectId) {
    if (input.mode !== "quick") throw new Error("Cannot verify the project. Choose Quick explicitly for text only.");
    const template = await templateFor(values, follow ? api : undefined);
    return { template: { ...template, soul: PROJECT_SOUL, skillIds: [] }, path: null };
  }
  const source = agentId ? await api.agents.ref(agentId).refresh() : null;
  const agent = source?.agent;
  const id = workspaceId ?? agent?.workspaceId;
  if (!id || (agentId && (!agent || agent.id !== agentId || agent.workspaceId !== id || agent.archivedAt ||
      agent.background || agent.internal || isNotBotChat(agent.labels) || agent.labels?.[ROUTINE_LABEL] || agent.labels?.[ASKED_BY_LABEL]))) throw unavailable();
  const current = await api.workspaces.ref(id).refresh();
  if (!current || (projectId && current.projectId !== projectId)) throw unavailable();
  const { project, scope } = await currentProject(api, await hostId(api), current.projectId);
  const access = accessFor(values, scope);
  const { path, identity } = await currentWorkspace(api, project, id, current);
  if (!(await lstat(path).catch(() => null))?.isDirectory()) throw unavailable();
  const placement = source?.project;
  if ((agent && agent.cwd !== path) || (placement && (placement.checkout.cwd !== path ||
      (placement.projectKey !== project.projectId && placement.projectKey !== project.projectKey)))) throw unavailable();
  const links = access.workspaces.filter((entry) => entry.workspaceId === id);
  const link = links.find((entry) => entry.identity === identity);
  const bot = link && values.bots.find((entry) => entry.id === link.botId);
  if (links.length && (!bot?.projectBinding?.enabled || bot.archived || bot.hostId !== null || bot.cwd !== path ||
      bot.projectBinding.workspaceId !== id || bot.projectBinding.projectId !== project.projectId)) throw unavailable();
  const label = agent?.labels?.[BOT_LABEL];
  if (label) {
    const owner = values.bots.find((item) => item.id === label);
    if (!owner || owner.archived || owner.hostId !== null || (owner.projectBinding
      ? label !== bot?.id || agent?.metadata?.[TEAM_MANAGER_ENABLED] !== false
      : !isBotWorkspace(current, owner))) throw unavailable();
  }
  return { template: await templateFor(values, follow ? api : undefined), path };
}

/** Recheck the authoritative settings and live host on the daemon, including agent resumes. */
export async function requireProjectBot(api: PaseoApi, values: BotSettingsValues, botId: string, workspaceId: string | null, cwd: string | null) {
  const saved = values.bots.find((bot) => bot.id === botId);
  const binding = saved?.projectBinding;
  if (!saved || !binding?.enabled || saved.archived || saved.hostId !== null || !cwd || saved.cwd !== cwd || binding.workspaceId !== workspaceId) throw unavailable();
  const { project, scope } = await currentProject(api, await hostId(api), binding.projectId);
  const access = accessFor(values, scope);
  const { path, identity } = await currentWorkspace(api, project, binding.workspaceId);
  if (path !== cwd || !access.workspaces.some((entry) => entry.workspaceId === workspaceId && entry.identity === identity && entry.botId === botId)) throw unavailable();
  return saved;
}

/** Cards must stay in the exact chat that obtained the tools mount. */
export async function requireProjectChat(host: BotsHost, botId: string, agentId: string) {
  const api = host.requirePaseo();
  const [values, snapshot] = await Promise.all([host.values(), api.agents.ref(agentId).refresh()]);
  const agent = snapshot?.agent;
  if (!values || !agent || agent.id !== agentId || agent.archivedAt || agent.labels?.[BOT_LABEL] !== botId ||
      agent.metadata?.[TEAM_MANAGER_ENABLED] !== false || isNotBotChat(agent.labels)) throw unavailable();
  return requireProjectBot(api, values, botId, agent.workspaceId ?? null, agent.cwd);
}

export class ProjectBots {
  constructor(private readonly host: BotsHost, private readonly daemon: Pick<DaemonControl, "writeBotSettings">) {}

  private async read() {
    const state = await this.host.settings.read();
    if (state.status !== "ready") throw new Error("Bot settings are unavailable. Existing settings were kept.");
    return state;
  }

  // Retries replay the specific operation on the latest document, including edits by other clients.
  private async update<T>(api: PaseoApi, apply: (values: BotSettingsValues, serverId: string) => Promise<[BotSettingsValues, T]>): Promise<T> {
    const serverId = await hostId(api);
    for (let attempt = 0; attempt < 5; attempt++) {
      const { revision, values } = await this.read();
      const [next, result] = await apply(values, serverId);
      if (next === values || await this.daemon.writeBotSettings(serverId, revision, next) === "saved") return result;
    }
    throw new Error("Bot settings changed repeatedly. Please retry.");
  }

  async state(api: PaseoApi): Promise<ProjectState> {
    const [{ values }, serverId, { projects }, entries] = await Promise.all([this.read(), hostId(api), api.projects.list(), allWorkspaces(api)]);
    const template = await templateFor(values, api);
    return {
      template,
      projects: await Promise.all(projects.filter(projectVisible).map(async (project) => {
        const { projectId } = project;
        const enabled = values.projectAccess?.find((entry) => entry.serverId === serverId && entry.projectId === projectId && entry.enabled);
        const scope = enabled && await scopeOf(serverId, project).catch(() => null);
        return {
          projectId, name: project.projectDisplayName || project.projectRootPath,
          enabled: !!enabled && !!scope && sameScope(enabled, scope),
          workspaces: entries.filter((item) => visibleDirectory(item.workspaceDirectory) && matchesProjectWorkspace(project, item, item.id, item.workspaceDirectory ?? ""))
            .map((item) => ({ workspaceId: item.id, name: item.title || item.name || item.workspaceDirectory!, directory: item.workspaceDirectory! })),
        };
      })),
    };
  }

  saveTemplate(api: PaseoApi, input: ProjectTemplate) {
    return this.update<{ ok: boolean }>(api, async (values) => {
      const template = ProjectTemplateSchema.parse(input);
      if (Buffer.byteLength(template.soul) > SOUL_MAX_BYTES) throw new Error("Prompt Architect instructions exceed 24 KB.");
      if (template.skillIds.some((id) => !values.library?.skills.some((skill) => skill.id === id)) ||
          template.mcpServerIds.some((id) => !values.library?.mcpServers.some((server) => server.id === id))) {
        throw new Error("A selected skill or MCP server is no longer in the library.");
      }
      if (JSON.stringify(values.projectTemplate) === JSON.stringify(template)) return [values, { ok: true }];
      const now = new Date().toISOString();
      const bots = values.bots.map((bot) => bot.projectBinding ? { ...bot, ...template, updatedAt: now } : bot);
      return [{ ...values, projectTemplate: template, bots }, { ok: true }];
    });
  }

  toggle(api: PaseoApi, projectId: string, enabled: boolean, created?: Created) {
    let expectedScope: Scope | undefined;
    let expectedWorkspace: string | undefined;
    return this.update<{ ok: boolean }>(api, async (values, serverId) => {
      const { project, scope } = await currentProject(api, serverId, projectId);
      // Never replay the original opt-in on a project or workspace replaced during a conflict.
      expectedScope ??= scope;
      if (!sameScope(scope, expectedScope)) throw unavailable();
      if (created) {
        const { path, identity } = await currentWorkspace(api, project, created.id);
        expectedWorkspace ??= identity;
        if (identity !== expectedWorkspace) throw unavailable();
        if (path !== created.cwd || created.projectId !== projectId || created.archivedAt || created.metadata[PROJECT_OPT_IN] !== true) throw unavailable();
      }
      const entries = values.projectAccess ?? [];
      const current = entries.find((entry) => sameScope(entry, scope));
      if ((current?.enabled ?? false) === enabled) return [values, { ok: true }];
      const projectAccess = entries.map((entry) => entry.serverId === serverId && entry.projectId === projectId
        ? { ...entry, enabled: enabled && sameScope(entry, scope) } : entry);
      if (!current) projectAccess.push({ ...scope, enabled, workspaces: [] });
      const managed = new Set(entries.filter((entry) => entry.serverId === serverId && entry.projectId === projectId)
        .flatMap((entry) => entry.workspaces.map((item) => item.botId)));
      const ids = new Set<string>();
      if (enabled && current) {
        await Promise.all(current.workspaces.map(async (link) => {
          const item = await currentWorkspace(api, project, link.workspaceId).catch(() => null);
          if (item?.identity === link.identity) ids.add(link.botId);
        }));
      }
      const bots = values.bots.map((bot) => {
        if (bot.projectBinding?.projectId !== projectId || !managed.has(bot.id)) return bot;
        return { ...bot, projectBinding: { ...bot.projectBinding, enabled: enabled && ids.has(bot.id) } };
      });
      return [{ ...values, projectAccess, bots, projectTemplate: await templateFor(values, api) }, { ok: true }];
    });
  }

  open(api: PaseoApi, projectId: string, workspaceId: string) {
    let expectedScope: Scope | undefined;
    let expectedWorkspace: string | undefined;
    return this.update<{ botId: string }>(api, async (values, serverId) => {
      const { project, scope } = await currentProject(api, serverId, projectId);
      const access = accessFor(values, scope);
      const { workspace, path, identity } = await currentWorkspace(api, project, workspaceId);
      expectedScope ??= scope;
      expectedWorkspace ??= identity;
      if (!sameScope(scope, expectedScope) || identity !== expectedWorkspace) throw unavailable();
      const link = access.workspaces.find((item) => item.workspaceId === workspaceId && item.identity === identity);
      const existing = link && values.bots.find((bot) => bot.id === link.botId);
      if (link && (!existing || existing.projectBinding?.projectId !== projectId || existing.projectBinding.workspaceId !== workspaceId ||
          existing.cwd !== path || existing.hostId !== null)) throw unavailable();
      const template = await templateFor(values, api);
      const next = projectBot(template, project, workspace, path, existing);
      const result = { botId: next.id };
      if (existing && JSON.stringify(next) === JSON.stringify(existing)) return [values, result];
      const bots = values.bots.map((bot) => {
        if (bot === existing) return { ...next, updatedAt: new Date().toISOString() };
        if (bot.projectBinding?.projectId !== projectId || bot.projectBinding.workspaceId !== workspaceId ||
            !access.workspaces.some((item) => item.botId === bot.id)) return bot;
        return { ...bot, projectBinding: { ...bot.projectBinding, enabled: false } };
      });
      if (!existing) bots.push(next);
      const projectAccess = values.projectAccess!.map((entry) => entry !== access || link ? entry :
        { ...entry, workspaces: [...entry.workspaces, { workspaceId, identity, botId: next.id }] });
      return [{ ...values, projectTemplate: template, projectAccess, bots }, result];
    });
  }
}

export function registerProjectBots(server: PluginServerContext, host: BotsHost, daemon: Pick<DaemonControl, "writeBotSettings">) {
  const service = new ProjectBots(host, daemon);
  server.handle(projectStateRpc, (_, { paseo }) => service.state(paseo));
  server.handle(projectTemplateRpc, ({ template }, { paseo }) => service.saveTemplate(paseo, template));
  server.handle(projectToggleRpc, ({ projectId, enabled }, { paseo }) => service.toggle(paseo, projectId, enabled));
  server.handle(projectOpenRpc, ({ projectId, workspaceId }, { paseo }) => service.open(paseo, projectId, workspaceId));
  server.addHook("workspace.create.after", async ({ workspace }, { paseo }) => {
    if (workspace.metadata?.[PROJECT_OPT_IN] !== true || workspace.archivedAt) return;
    await service.toggle(paseo, workspace.projectId, true, workspace);
  });
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const id = request.labels[BOT_LABEL];
    if (!id || request.purpose === "history") return;
    const values = await host.values();
    if (!values) throw unavailable();
    const saved = values.bots.find((bot) => bot.id === id);
    if (!saved?.projectBinding) {
      if (!saved && /^project-[a-f0-9-]{36}$/.test(id)) throw unavailable();
      return;
    }
    if (request.metadata[TEAM_MANAGER_ENABLED] !== false || request.background || isNotBotChat(request.labels) ||
        request.labels[ROUTINE_LABEL] || request.labels[ASKED_BY_LABEL]) throw unavailable();
    await requireProjectBot(paseo, values, id, request.workspaceId, request.cwd);
  });
}
