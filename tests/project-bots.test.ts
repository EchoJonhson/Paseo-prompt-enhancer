import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginDataPath } from "../server/bot-home";
import { turnEnded, turnStarted } from "../server/activity";
import { DaemonControl } from "../server/daemon-control";
import { BotsHost } from "../server/host";
import type { PaseoApi } from "../server/paseo";
import { ProjectBots, registerProjectBots, requireProjectBot, requireProjectChat } from "../server/project-bots";
import { systemPrompt } from "../server/prompt";
import { exportBot, exportTeam } from "../server/share";
import { startChat } from "../server/chats";
import { BOT_TOOLS } from "../server/tools";
import { answerMcp, type ToolCaller } from "../server/tools/mcp";
import { BOT_LABEL, botSettings, buildAgentConfig, EMPTY_LIBRARY, presetFromBot, type BotSettingsValues } from "../shared/bot";
import { mergeBotEdit } from "../shared/bot-edits";
import { applyChanges, botDetails, setupOverview } from "../shared/changes";
import { isBotWorkspace, matchesProjectWorkspace, startBotChat, type StartChatInput } from "../shared/chat";
import { PROJECT_OPT_IN, TEAM_MANAGER_ENABLED, projectOpenRpc, projectStateRpc, projectTemplateRpc, projectToggleRpc } from "../shared/project-bots";
import { makeBot, NOW } from "./helpers";

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "project-bots-"));
  homes.push(home);
  const projects = ["one", "two"].map((projectId) => ({
    projectId, projectKey: "key-" + projectId, projectRootPath: join(home, projectId),
    projectDisplayName: "Same name", projectKind: "git",
  }));
  const entries = [0, 0, 1].map((i, index) => {
    const { projectKey, ...project } = projects[i]!;
    const directory = join(project.projectRootPath, "work-" + index);
    return {
      ...project, id: "ws-" + index, name: "Main", createdAt: NOW, background: false,
      project: { projectKey, checkout: { cwd: directory } },
      workspaceDirectory: directory as string | undefined,
    };
  });
  await Promise.all(entries.map((entry) => mkdir(entry.workspaceDirectory!, { recursive: true })));
  const ordinary = makeBot({ name: "Prompt Architect", cwd: entries[0]!.workspaceDirectory! });
  let values: BotSettingsValues = { bots: [ordinary], history: [{ botId: ordinary.id, at: NOW, snapshot: ordinary }] };
  let version = 0;
  const read = vi.fn(async () => ({ status: "ready" as const, revision: String(version), values }));
  const host = new BotsHost({ read, subscribe: () => () => {} });
  const writeBotSettings = vi.fn(async (_server: string, revision: string, next: BotSettingsValues): Promise<"conflict" | "saved"> => {
    if (revision !== String(version)) return "conflict";
    values = botSettings.schema.parse(JSON.parse(JSON.stringify(next)));
    version++;
    return "saved";
  });
  const daemon = { writeBotSettings };
  const service = new ProjectBots(host, daemon);
  const create = vi.fn(async (_input: unknown) => ({ id: "chat" }));
  const open = vi.fn();
  const server = { serverId: "local" };
  const ref = vi.fn((id: string) => ({
    refresh: async () => entries.find((item) => item.id === id) ?? null,
    agents: { create }, setTitle: vi.fn(), archive: vi.fn(),
  }));
  const agent = { id: "chat", cwd: entries[0]!.workspaceDirectory!, workspaceId: "ws-0", labels: { [BOT_LABEL]: "" }, metadata: { [TEAM_MANAGER_ENABLED]: false } };
  const api = {
    hosts: { list: async () => ({ self: server }) },
    projects: { list: async () => ({ projects }) },
    providers: { snapshot: async () => ({ entries: [{ enabled: true, status: "ready", provider: "codex", models: [{ id: "first" }, { id: "default", isDefault: true }] }] }) },
    workspaces: {
      list: async ({ page }: { page: { cursor?: string } }) => page.cursor
        ? { entries: entries.slice(1), pageInfo: { hasMore: false } }
        : { entries: entries.slice(0, 1), pageInfo: { hasMore: true, nextCursor: "more" } },
      ref, create: open, open,
    },
    agents: { ref: () => ({ refresh: async () => ({ agent }) }) },
  } as unknown as PaseoApi;
  host.attach(api);
  async function firstBot() {
    await service.toggle(api, "one", true);
    const { botId } = await service.open(api, "one", "ws-0");
    agent.labels[BOT_LABEL] = botId;
    return values.bots.find((bot) => bot.id === botId)!;
  }
  return {
    host, daemon, service, api, server, projects, entries, ordinary, agent, create, open, ref, firstBot, writeBotSettings,
    get values() { return values; },
    concurrentEdit() { values = { ...values, bots: [...values.bots, makeBot({ id: "concurrent" })] }; version++; },
  };
}

describe("Prompt Architect settings", () => {
  it("does not offer managed plugin data as a user project or workspace", async () => {
    const f = await fixture();
    const data = dirname(pluginDataPath());
    for (const id of ["paseo-bot", "paseo-bots", "paseo-prompt-enhancer"]) {
      f.projects.push({ ...f.projects[0]!, projectId: id, projectRootPath: join(data, id, "shared", "Bots") });
    }
    const privatePath = join(data, "paseo-bots", "home", "bot-1");
    f.entries[0]!.workspaceDirectory = privatePath;
    f.entries[0]!.project.checkout.cwd = privatePath;
    const state = await f.service.state(f.api);
    expect(state.projects.map((p) => p.projectId)).toEqual(["one", "two"]);
    expect(state.projects[0]!.workspaces.map((w) => w.workspaceId)).toEqual(["ws-1"]);
  });

  it("reads all pages, defaults off, and never starts an agent or creates a workspace on open", async () => {
    const f = await fixture();
    const state = projectStateRpc.output.parse(await f.service.state(f.api));
    expect(state.projects.map((p) => [p.enabled, p.workspaces.length])).toEqual([[false, 2], [false, 1]]);
    expect(state.template).toMatchObject({ provider: "codex", model: null, thinkingOptionId: null, skillIds: [], mcpServerIds: [] });
    expect(state.template.soul).toContain("Spec Kit");
    expect(state.template.soul).toContain("show_card");
    await expect(f.service.open(f.api, "one", "ws-0")).rejects.toThrow(/disabled/);
    await expect(f.service.toggle(f.api, "missing", true)).rejects.toThrow();
    expect(f.writeBotSettings).not.toHaveBeenCalled();
    await f.service.toggle(f.api, "one", true);
    await f.service.toggle(f.api, "one", true);
    expect(f.values.bots).toEqual([f.ordinary]);
    expect(f.writeBotSettings).toHaveBeenCalledTimes(1);
    const [a, b] = await Promise.all([f.service.open(f.api, "one", "ws-0"), f.service.open(f.api, "one", "ws-0")]);
    expect(a).toEqual(b);
    expect(f.values.bots).toHaveLength(2);
    const before = f.writeBotSettings.mock.calls.length;
    expect(await new ProjectBots(f.host, f.daemon).open(f.api, "one", "ws-0")).toEqual(a);
    expect(f.writeBotSettings).toHaveBeenCalledTimes(before);
    expect(f.values.bots[1]).toMatchObject({
      projectBinding: { projectId: "one", workspaceId: "ws-0", enabled: true }, cwd: f.entries[0]!.workspaceDirectory,
      hostId: null, modeId: null, memory: false, contactBots: "off", routines: [], apps: [], alwaysAllow: [],
    });
    expect(f.create).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
  });

  it("saves one template, retries conflicts, retains old bots, history and disabled records", async () => {
    const f = await fixture();
    const a = await f.firstBot();
    const b = await f.service.open(f.api, "one", "ws-1");
    await f.service.toggle(f.api, "two", true);
    const c = await f.service.open(f.api, "two", "ws-2");
    expect(new Set([a.id, b.botId, c.botId]).size).toBe(3);
    await f.service.toggle(f.api, "one", false);
    await f.service.toggle(f.api, "one", false);
    expect(f.values.bots.slice(1).map((bot) => bot.projectBinding?.enabled)).toEqual([false, false, true]);
    await expect(requireProjectBot(f.api, f.values, a.id, "ws-0", a.cwd)).rejects.toThrow();
    f.writeBotSettings.mockImplementationOnce(async () => { f.concurrentEdit(); return "conflict"; });
    const template = { ...f.values.projectTemplate!, soul: "只整理目标", model: "specific", thinkingOptionId: "high" };
    await f.service.saveTemplate(f.api, template);
    expect(f.values.bots[0]).toEqual(f.ordinary);
    expect(f.values.history).toEqual([{ botId: f.ordinary.id, at: NOW, snapshot: f.ordinary }]);
    expect(f.values.bots.at(-1)?.id).toBe("concurrent");
    for (const bot of f.values.bots.filter((item) => item.projectBinding)) expect(bot).toMatchObject(template);
    await f.service.toggle(f.api, "one", true);
    expect((await f.service.open(f.api, "one", "ws-0")).botId).toBe(a.id);
    const current = (await f.host.bot(a.id))!;
    const prompt = await systemPrompt({ bot: current, local: true }, EMPTY_LIBRARY, f.api, f.values);
    expect(prompt.systemPrompt).toContain("只整理目标");
    expect(prompt.systemPrompt).toContain("只读");
    expect(prompt.systemPrompt).not.toMatch(/MEMORY.md|ask_bot|search_chats|propose_routine|start and message/);
    await expect(systemPrompt({ bot: current, local: false }, EMPTY_LIBRARY, f.api, f.values)).rejects.toThrow();
    await expect(systemPrompt({ bot: a, local: true }, EMPTY_LIBRARY, f.api, f.values)).rejects.toThrow(/template changed/);
  });

  it("rejects invalid or oversized templates without overwriting existing settings", async () => {
    const f = await fixture();
    const template = (await f.service.state(f.api)).template;
    expect(projectTemplateRpc.input.safeParse({ template: { ...template, modeId: "full-access" } }).success).toBe(false);
    expect(projectTemplateRpc.input.safeParse({ template: { ...template, provider: "  " } }).success).toBe(false);
    await expect(f.service.saveTemplate(f.api, { ...template, soul: "文".repeat(8001) })).rejects.toThrow(/24 KB/);
    await expect(f.service.saveTemplate(f.api, { ...template, skillIds: ["missing"] })).rejects.toThrow(/library/);
    expect(f.writeBotSettings).not.toHaveBeenCalled();
    f.writeBotSettings.mockResolvedValue("conflict");
    await expect(f.service.saveTemplate(f.api, template)).rejects.toThrow(/changed repeatedly/);
    expect(f.values.projectTemplate).toBeUndefined();
  });

  it("keeps template references in sync with library deletions and rejects detaching a managed bot", async () => {
    const f = await fixture();
    const bot = await f.firstBot();
    const enabled = { enabled: true, createdAt: NOW, updatedAt: NOW, description: "" };
    const config = { type: "http" as const, url: "https://example.invalid/mcp", headers: {} };
    f.values.library = {
      skills: [{ ...enabled, id: "spec", source: "" }],
      mcpServers: [{ ...enabled, id: "docs", name: "docs", config, tools: [], checkedAt: NOW, checkError: null }],
    };
    const template = { ...f.values.projectTemplate!, skillIds: ["spec"], mcpServerIds: ["docs"] };
    await f.service.saveTemplate(f.api, template);
    const current = (await f.host.bot(bot.id))!;
    const prompt = await systemPrompt({ bot: current, local: true }, f.values.library!, f.api, f.values);
    expect(prompt.systemPrompt).toContain("spec/SKILL.md");
    expect(buildAgentConfig(current, f.values.library!, "model", "").mcpServers).toEqual({ docs: config });
    const updated = botSettings.schema.parse({ ...f.values, library: EMPTY_LIBRARY });
    expect(updated.projectTemplate).toMatchObject({ skillIds: [], mcpServerIds: [] });
    expect(updated.bots[1]).toMatchObject({ skillIds: [], mcpServerIds: [] });
    expect(botSettings.schema.safeParse({ ...f.values, bots: [f.ordinary, { ...current, projectBinding: undefined }] }).success).toBe(false);
    expect(botSettings.schema.safeParse({ ...f.values, bots: [f.ordinary, { ...current, hostId: "remote" }] }).success).toBe(false);
    const copy = { ...f.values.projectAccess![0]!, serverId: "different" };
    expect(botSettings.schema.safeParse({ ...f.values, projectAccess: [...f.values.projectAccess!, copy] }).success).toBe(false);
  });

  it("uses a host-checked revisioned settings RPC", async () => {
    const invokePluginRpc = vi.fn(async (_id: string, _name: string, input: { values: unknown }) => ({ status: "saved", revision: "2", values: input.values }));
    const client = { listHosts: async () => ({ self: { serverId: "local" } }), invokePluginRpc, close: vi.fn() };
    const daemon = new DaemonControl(async () => client as never);
    const values = botSettings.schema.parse({ bots: [makeBot()] });
    await expect(daemon.writeBotSettings("remote", "1", values)).rejects.toThrow();
    expect(invokePluginRpc).not.toHaveBeenCalled();
    expect(await daemon.writeBotSettings("local", "1", values)).toBe("saved");
    expect(invokePluginRpc).toHaveBeenCalledWith("paseo-prompt-enhancer", "settings.bots.write", { revision: "1", values });
    await daemon.stop();
  });
});

describe("project boundaries", () => {
  it("lists, opens, revalidates and starts a Paseo 0.21.5 directory workspace with its project ID as the placement key", async () => {
    const f = await fixture();
    const project = f.projects[0]!;
    const root = project.projectRootPath;
    const projectId = "prj_115723fbf23be456";
    const workspaceId = "wks_4fa1a45d5de4be63";
    Object.assign(project, { projectId, projectKey: `host:${f.server.serverId}:${root}`, projectKind: "non_git" });
    const workspace = Object.assign(f.entries[0]!, {
      id: workspaceId, projectId, projectKind: "non_git", workspaceKind: "directory", workspaceDirectory: root,
      project: { projectKey: projectId, checkout: { cwd: root, isGit: false } },
    });
    expect((await f.service.state(f.api)).projects[0]!.workspaces).toEqual([{ workspaceId, name: "Main", directory: root }]);
    await f.service.toggle(f.api, projectId, true);
    const { botId } = await f.service.open(f.api, projectId, workspaceId);
    const bot = await requireProjectBot(f.api, f.values, botId, workspaceId, root);
    const input = {
      bot, projectWorkspaceId: workspaceId, placement: { path: root, projectRoot: null },
      library: EMPTY_LIBRARY, prompt: "Hi", systemPrompt: "Instructions",
    };
    expect(await startBotChat(f.api, input)).toBe("chat");
    workspace.project.projectKey = project.projectKey;
    expect(await f.service.open(f.api, projectId, workspaceId)).toEqual({ botId });
    workspace.project.projectKey = f.projects[1]!.projectId;
    expect((await f.service.state(f.api)).projects[0]!.workspaces).toEqual([]);
    await expect(f.service.open(f.api, projectId, workspaceId)).rejects.toThrow();
    await expect(requireProjectBot(f.api, f.values, botId, workspaceId, root)).rejects.toThrow();
    await expect(startBotChat(f.api, input)).rejects.toThrow();
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.open).not.toHaveBeenCalled();
  });

  it("requires every supplied placement key, project, workspace and path to agree", () => {
    const root = "/tmp/example/A";
    const projectId = "prj_115723fbf23be456";
    const projectKey = "host:srv_example:/private/tmp/example/A";
    const project = { projectId, projectKey, projectRootPath: root };
    const workspace = {
      id: "wks_4fa1a45d5de4be63", projectId, projectRootPath: root, workspaceDirectory: root, workspaceKind: "directory",
      project: { projectKey: projectId, checkout: { cwd: root } },
    };
    for (const key of [projectId, projectKey]) {
      expect(matchesProjectWorkspace(project, { ...workspace, projectKey: key }, workspace.id, root)).toBe(true);
    }
    const other = "prj_8ded4b506af3a284";
    for (const patch of [
      { projectId: other }, { id: "wks_other" }, { projectRootPath: "/tmp/example/B" }, { workspaceDirectory: "/tmp/example/B" },
      { projectKey: other }, { projectKey, project: { ...workspace.project, projectKey: other } },
      { project: { ...workspace.project, projectKey: "host:srv_other:/private/tmp/example/A" } },
      { project: { projectKey: projectId, checkout: { cwd: "/tmp/example/B" } } },
    ]) expect(matchesProjectWorkspace(project, { ...workspace, ...patch }, workspace.id, root)).toBe(false);
  });

  it("does not inherit opt-in across hosts, project keys, or a replaced project directory", async () => {
    const f = await fixture();
    const first = await f.firstBot();
    await expect(f.service.open(f.api, "one", "ws-2")).rejects.toThrow();
    f.server.serverId = "elsewhere";
    expect((await f.service.state(f.api)).projects[0]!.enabled).toBe(false);
    await expect(f.service.open(f.api, "one", "ws-0")).rejects.toThrow();
    f.server.serverId = "local";
    f.projects[0]!.projectKey = "replacement";
    await expect(f.service.open(f.api, "one", "ws-0")).rejects.toThrow();
    f.projects[0]!.projectKey = "key-one";
    const root = f.projects[0]!.projectRootPath;
    await rename(root, root + "-old");
    await mkdir(f.entries[0]!.workspaceDirectory!, { recursive: true });
    await expect(f.service.open(f.api, "one", "ws-0")).rejects.toThrow();
    await f.service.toggle(f.api, "one", true);
    expect((await f.service.open(f.api, "one", "ws-0")).botId).not.toBe(first.id);
    expect((await f.host.bot(first.id))?.projectBinding?.enabled).toBe(false);
  });

  it("preserves independent bindings for identical project and workspace IDs on two hosts", async () => {
    const f = await fixture();
    const local = await f.firstBot();
    f.server.serverId = "second";
    await f.service.toggle(f.api, "one", true);
    const second = await f.service.open(f.api, "one", "ws-0");
    expect(second.botId).not.toBe(local.id);
    await expect(requireProjectBot(f.api, f.values, local.id, "ws-0", local.cwd)).rejects.toThrow();
    await f.service.toggle(f.api, "one", false);
    f.server.serverId = "local";
    expect((await f.host.bot(local.id))!.projectBinding?.enabled).toBe(true);
    expect((await f.service.open(f.api, "one", "ws-0")).botId).toBe(local.id);
    expect((await f.host.bot(second.botId))!.projectBinding?.enabled).toBe(false);
  });

  it("never replays an opt-in or an open on a replacement after a revision conflict", async () => {
    const f = await fixture();
    f.writeBotSettings.mockImplementationOnce(async () => {
      f.projects[0]!.projectKey = "new";
      return "conflict";
    });
    await expect(f.service.toggle(f.api, "one", true)).rejects.toThrow(/changed/);
    expect(f.values.projectAccess).toBeUndefined();
    f.projects[0]!.projectKey = "key-one";
    await f.service.toggle(f.api, "one", true);
    f.writeBotSettings.mockImplementationOnce(async () => {
      f.entries[0]!.createdAt = "2026-12-03T00:00:00Z";
      return "conflict";
    });
    await expect(f.service.open(f.api, "one", "ws-0")).rejects.toThrow(/changed/);
    expect(f.values.bots).toEqual([f.ordinary]);
  });

  it("refuses missing directories and separates a recreated workspace from its old bot", async () => {
    const f = await fixture();
    const first = await f.firstBot();
    const workspace = f.entries[0]!;
    workspace.workspaceDirectory = undefined;
    await expect(f.service.open(f.api, "one", workspace.id)).rejects.toThrow();
    workspace.workspaceDirectory = first.cwd!;
    workspace.createdAt = new Date().toISOString();
    await expect(requireProjectBot(f.api, f.values, first.id, workspace.id, first.cwd)).rejects.toThrow();
    expect((await f.service.open(f.api, "one", workspace.id)).botId).not.toBe(first.id);
    await f.service.toggle(f.api, "one", false);
    await f.service.toggle(f.api, "one", true);
    expect((await f.host.bot(first.id))?.projectBinding?.enabled).toBe(false);
  });

  it("registers four RPCs, opts in only from true creation metadata and rechecks agent opens", async () => {
    const f = await fixture();
    const hooks = new Map<string, (event: unknown, ctx: { paseo: PaseoApi }) => Promise<void>>();
    const handle = vi.fn();
    registerProjectBots({ handle, addHook: (name: string, hook: never) => hooks.set(name, hook) } as never, f.host, f.daemon);
    for (const contract of [projectOpenRpc, projectStateRpc, projectTemplateRpc, projectToggleRpc]) expect(handle).toHaveBeenCalledWith(contract, expect.any(Function));
    const ctx = { paseo: f.api };
    const created = hooks.get("workspace.create.after")!;
    const workspace = { id: "ws-0", projectId: "one", cwd: f.entries[0]!.workspaceDirectory };
    expect(PROJECT_OPT_IN).toBe("paseo-prompt-enhancer.enableProject");
    await created({ workspace: { ...workspace, metadata: { "paseo-bots.enableProject": true } } }, ctx);
    await created({ workspace: { ...workspace, metadata: { [PROJECT_OPT_IN]: "true" } } }, ctx);
    expect(f.writeBotSettings).not.toHaveBeenCalled();
    await created({ workspace: { ...workspace, metadata: { [PROJECT_OPT_IN]: true } } }, ctx);
    expect(f.values.bots).toHaveLength(1);
    const { botId } = await f.service.open(f.api, "one", "ws-0");
    const request = { ...f.agent, labels: { [BOT_LABEL]: botId }, purpose: "interactive" };
    const open = hooks.get("agent.open.before")!;
    await open({ request }, ctx);
    await expect(open({ request: { ...request, workspaceId: "ws-2" } }, ctx)).rejects.toThrow();
    await expect(open({ request: { ...request, metadata: {} } }, ctx)).rejects.toThrow();
    await f.service.toggle(f.api, "one", false);
    await expect(open({ request }, ctx)).rejects.toThrow();
    await open({ request: { ...request, purpose: "history" } }, ctx);
  });

  it("starts only in the exact existing workspace with the provider default and no explicit permission mode", async () => {
    const f = await fixture();
    const bot = await f.firstBot();
    const input: StartChatInput = {
      bot, projectWorkspaceId: "ws-0", placement: { path: bot.cwd!, projectRoot: null },
      library: EMPTY_LIBRARY, prompt: "Hi", systemPrompt: "Instructions",
      labels: { [BOT_LABEL]: "other" }, metadata: { [TEAM_MANAGER_ENABLED]: true },
    };
    for (const patch of [
      { bot: f.ordinary }, { bot: { ...bot, hostId: "remote" } }, { projectWorkspaceId: undefined }, { projectWorkspaceId: "ws-1" },
      { bot: { ...bot, projectBinding: { ...bot.projectBinding!, enabled: false } } },
      { placement: { path: f.projects[0]!.projectRootPath, projectRoot: null } },
    ]) await expect(startBotChat(f.api, { ...input, ...patch })).rejects.toThrow();
    f.entries[0]!.background = true;
    await expect(startBotChat(f.api, input)).rejects.toThrow();
    f.entries[0]!.background = false;
    f.entries[0]!.workspaceDirectory = undefined;
    await expect(startBotChat(f.api, input)).rejects.toThrow();
    f.entries[0]!.workspaceDirectory = bot.cwd!;
    f.entries[0]!.projectId = "two";
    await expect(startBotChat(f.api, input)).rejects.toThrow();
    f.entries[0]!.projectId = "one";
    Object.assign(f.entries[0]!, { project: { projectKey: "key-one", checkout: { cwd: "wrong" } } });
    await expect(startBotChat(f.api, input)).rejects.toThrow();
    Object.assign(f.entries[0]!, { project: undefined });
    expect(f.create).not.toHaveBeenCalled();
    expect(await startBotChat(f.api, input)).toBe("chat");
    expect(f.create).toHaveBeenCalledWith({
      labels: { [BOT_LABEL]: bot.id }, metadata: { [TEAM_MANAGER_ENABLED]: false },
      config: { provider: "codex/default", systemPrompt: "Instructions" }, prompt: "Hi",
    });
    expect(f.open).not.toHaveBeenCalled();
    expect(isBotWorkspace(f.entries[0]!, bot)).toBe(false);
    expect(await f.host.botIdForAgent({ ...f.agent, workspaceId: "ws-1" })).toBeNull();
  });

  it("skips memory, daily logs and routine completion for project chat turns", async () => {
    const f = await fixture();
    await f.firstBot();
    const journal = { begin: vi.fn(), end: vi.fn() };
    const scheduler = { finished: vi.fn() };
    await turnStarted(f.host, journal as never, { agent: f.agent });
    await expect(turnEnded(f.host, journal as never, scheduler, {
      agent: { ...f.agent, title: null }, outcome: { kind: "completed" },
    })).resolves.toBeNull();
    expect(journal.begin).not.toHaveBeenCalled();
    expect(journal.end).not.toHaveBeenCalled();
    expect(scheduler.finished).not.toHaveBeenCalled();
  });

  it("keeps only this chat's card tool and blocks ordinary bot actions", async () => {
    const f = await fixture();
    const bot = await f.firstBot();
    const caller = { bot, host: f.host, agentId: "chat", relay: {} } as ToolCaller;
    const list = await answerMcp({ id: 1, method: "tools/list" }, BOT_TOOLS, caller);
    expect(list?.result).toMatchObject({ tools: [{ name: "show_card" }] });
    const regular = { ...caller, bot: f.ordinary, agentId: "regular-chat" };
    const available = await answerMcp({ id: 1, method: "tools/call", params: { name: "list_bots" } }, BOT_TOOLS, regular);
    expect(JSON.stringify(available)).not.toContain(bot.id);
    const handoff = await answerMcp({ id: 1, method: "tools/call", params: { name: "ask_bot", arguments: { bot: bot.id, message: "Hi" } } }, BOT_TOOLS, regular);
    expect(handoff?.result).toMatchObject({ isError: true });
    for (const name of ["list_bots", "ask_bot", "search_chats", "propose_changes", "propose_skill", "run_routine"]) {
      expect((await answerMcp({ id: 1, method: "tools/call", params: { name } }, BOT_TOOLS, caller))?.error?.code).toBe(-32602);
    }
    const pluginServer = { type: "http" as const, url: "http://localhost", headers: {} };
    const config = buildAgentConfig({ ...bot, modeId: "full-access", alwaysAllow: ["bots/ask_bot"] }, EMPTY_LIBRARY, "model", "", { tools: pluginServer, apps: pluginServer });
    expect(config).not.toHaveProperty("modeId");
    expect(config.mcpServers).toEqual({ bots: pluginServer });
    expect(config.toolPolicy?.preapproved.map((grant) => grant.tool)).toEqual(["show_card"]);
    expect(await requireProjectChat(f.host, bot.id, "chat")).toEqual(bot);
    f.agent.workspaceId = "ws-2";
    await expect(requireProjectChat(f.host, bot.id, "chat")).rejects.toThrow();
    expect(setupOverview(f.values, [], [])).not.toContain(bot.id);
    expect(() => botDetails(f.values, bot.id)).toThrow();
    expect(() => applyChanges(f.values, [{ type: "delete_bot", bot: bot.id }], { provider: "codex", now: NOW })).toThrow();
    expect(mergeBotEdit(bot, { base: bot, patch: { name: "Changed" } })).toBe(bot);
    expect(() => presetFromBot(bot)).toThrow();
    await expect(startChat(f.host, caller.relay, bot, { labels: {}, title: "", prompt: "" })).rejects.toThrow();
    await expect(exportBot({ bot, includeMemory: true }, EMPTY_LIBRARY)).rejects.toThrow();
    await expect(exportTeam({ bots: [bot], groups: [], includeMemory: false }, EMPTY_LIBRARY)).rejects.toThrow();
  });
});
