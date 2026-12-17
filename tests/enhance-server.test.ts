import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerEnhance } from "../server/enhance";
import { enhanceArgs } from "../server/enhance/cli";
import { librarySkillPath, sha256 } from "../server/library";
import type { PaseoApi } from "../server/paseo";
import { ProjectBots } from "../server/project-bots";
import { BOT_LABEL, botSettings, type BotSettingsValues } from "../shared/bot";
import { cancelEnhanceRpc, DEFAULT_ENHANCE, enhanceRpc, type EnhanceInput, type EnhanceResult } from "../shared/enhance";
import { TEAM_MANAGER_ENABLED } from "../shared/project-bots";
import { fakeHost, makeBot, NOW } from "./helpers";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

const ready = { type: "ready", prompt: "A clear request" };
const quick: EnhanceInput = { requestId: randomUUID(), prompt: "private request", mode: "quick", turns: [] };
const smart: EnhanceInput = { ...quick, mode: "smart", projectId: "p", workspaceId: "w", agentId: "a" };
let home: string;
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  if (home) await rm(home, { force: true, recursive: true });
});

async function fixture() {
  home = await mkdtemp(join(tmpdir(), "enhance-"));
  vi.stubEnv("PASEO_HOME", home);
  vi.stubEnv("CODEX_HOME", home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", home);
  for (const key of ["OPENAI_BASE_URL", "OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_MODEL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY"]) vi.stubEnv(key, undefined);
  const cwd = join(home, "checkout");
  await mkdir(cwd);
  const project = { projectId: "p", projectRootPath: cwd, projectKey: "key", projectKind: "git" };
  const workspace = { ...project, id: "w", workspaceDirectory: cwd, background: false };
  const server = { serverId: "host" };
  const agent = { id: "a", workspaceId: "w", cwd, labels: {} as Record<string, string>, metadata: {}, background: false };
  const refetch = vi.fn(async () => ({ entries: [
    { item: { type: "user_message", text: "visible text" } },
    { item: { type: "reasoning", text: "hidden" } },
    { item: { type: "tool_call", text: "tool output" } },
    { item: { type: "assistant_message", text: "password=secret-answer" } },
  ] }));
  const provider = { provider: "codex", status: "ready", enabled: true, models: [{ id: "gpt-default", isDefault: true }] };
  const api = {
    hosts: { list: vi.fn(async () => ({ self: server })) },
    projects: { list: vi.fn(async () => ({ projects: [project] })) },
    workspaces: { ref: vi.fn(() => ({ refresh: async () => workspace })) },
    agents: { ref: vi.fn(() => ({ refresh: async () => ({ agent }), timeline: { refetch } })) },
    providers: { snapshot: async () => ({ entries: [provider] }) },
  };
  const paseo = api as unknown as PaseoApi;
  const host = fakeHost([]);
  const values = (await host.values())!;
  const service = new ProjectBots(host, { writeBotSettings: async (_id, _rev, next: BotSettingsValues) => {
    Object.assign(values, next);
    return "saved";
  } });
  await service.toggle(paseo, "p", true);
  api.projects.list.mockClear();
  const template = values.projectTemplate!;
  Object.assign(template, { soul: "private architect template", thinkingOptionId: "high" });
  const handlers = new Map();
  const stop = registerEnhance({ handle: (rpc: { name: string }, fn: unknown) => handlers.set(rpc.name, fn) } as never, host);
  const run = (input: EnhanceInput): Promise<EnhanceResult> => handlers.get(enhanceRpc.name)(enhanceRpc.input.parse(input), { paseo });
  const cancel = (requestId: string) => handlers.get(cancelEnhanceRpc.name)({ requestId }, { paseo });
  const stdin = vi.fn<(value: string) => void>();
  let output: string | null = JSON.stringify(ready);
  vi.mocked(execFile).mockImplementation((_file, _args, _options, callback) => {
    if (output !== null) callback?.(null, output, "");
    return { stdin: { on: vi.fn(), end: stdin } } as never;
  });
  const search = vi.fn(async (_url: string, _options: { signal: AbortSignal }) =>
    Response.json({ objects: [{ package: { name: "react", version: "1.2.3" } }] }));
  vi.stubGlobal("fetch", search);
  return { run, cancel, stop, service, paseo, cwd, server, workspace, agent, refetch, api, values, template, provider, search,
    output(raw: string | null) { output = raw; }, stdin, body: () => stdin.mock.calls.at(-1)![0] };
}

describe("enhancement contracts", () => {
  it("keeps previous settings valid and bounds strict input and output", () => {
    expect(botSettings.schema.parse({}).enhance).toBeUndefined();
    expect(botSettings.schema.parse({ enhance: {} }).enhance).toEqual(DEFAULT_ENHANCE);
    for (const patch of [{ requestId: "abc" }, { prompt: " " }, { prompt: "x".repeat(16001) }, { cwd: "/" },
      { turns: Array(4).fill({ question: "q", answer: "a".repeat(6000) }) }]) {
      expect(enhanceRpc.input.safeParse({ ...quick, ...patch }).success).toBe(false);
    }
    for (const result of [{ ...ready, send: true }, { type: "draft", prompt: "" }, { type: "clarification", questions: [] },
      { type: "unchanged", reason: "x".repeat(601) }]) expect(enhanceRpc.output.safeParse(result).success).toBe(false);
  });

  it("rejects unknown providers, flags as models, and unrecognized effort", () => {
    expect(() => enhanceArgs("third-party", "model", null)).toThrow();
    expect(() => enhanceArgs("claude", "--foo", null)).toThrow();
    expect(() => enhanceArgs("codex", "model", "other")).toThrow();
    const args = enhanceArgs("claude", "sonnet", "high");
    expect(args).toEqual(expect.arrayContaining(["--restricted", "--safe-mode", "--strict-mcp-config", "--no-session-persistence", "--effort", "high"]));
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--permission-prompts") + 1]).toBe("none");
    expect(args[args.indexOf("--system-prompt-snapshot") + 1]).toBe("off");
    expect(args).not.toContain("--fallback-model");
  });
});

describe("isolated optimization", () => {
  it("runs explicit unbound quick via stdin only, without private context or any project lookups", async () => {
    const f = await fixture();
    await writeFile(join(home, "config.toml"), 'model = "configured-model"');
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "other-provider");
    vi.stubEnv("CODEX_THREAD_ID", "other-chat");
    vi.stubEnv("PASEO_PASSWORD", "daemon-secret");
    await expect(f.run({ ...quick, history: true, research: true })).resolves.toEqual(ready);
    expect(f.body()).toContain(quick.prompt);
    expect(f.body()).not.toContain(f.template.soul);
    const [file, args, options] = vi.mocked(execFile).mock.calls[0]!;
    expect(file).toBe("codex");
    expect(args).toEqual(expect.arrayContaining(["--ephemeral", "--ignore-user-config", "--ignore-rules", "--strict-config",
      "read-only", "shell_tool", "configured-model", 'web_search="disabled"', 'approval_policy="never"', "project_doc_max_bytes=0", "-"]));
    expect(JSON.stringify(args)).not.toContain(quick.prompt);
    expect(options).toMatchObject({ cwd: tmpdir(), killSignal: "SIGKILL", env: { CODEX_HOME: home } });
    for (const key of ["ANTHROPIC_AUTH_TOKEN", "CODEX_THREAD_ID", "PASEO_PASSWORD", "PASEO_HOME"]) {
      expect(options).not.toHaveProperty("env." + key);
    }
    await expect(f.run({ ...quick, mode: "deep" })).rejects.toThrow(/Quick/);
    for (const call of [f.api.agents.ref, f.api.projects.list, f.api.workspaces.ref, f.search]) expect(call).not.toHaveBeenCalled();
  });

  it("fails closed on missing access and inconsistent host, workspace, project, chat or agent directory", async () => {
    const f = await fixture();
    await expect(f.run({ ...smart, workspaceId: "other" })).rejects.toThrow();
    await expect(f.run({ ...smart, projectId: "other" })).rejects.toThrow();
    await expect(f.run({ ...smart, agentId: "other" })).rejects.toThrow();
    f.agent.cwd = home;
    await expect(f.run(smart)).rejects.toThrow();
    f.agent.cwd = f.cwd;
    f.agent.background = true;
    await expect(f.run(smart)).rejects.toThrow();
    f.agent.background = false;
    f.workspace.background = true;
    await expect(f.run(smart)).rejects.toThrow();
    f.workspace.background = false;
    f.server.serverId = "remote";
    await expect(f.run(smart)).rejects.toThrow();
    f.server.serverId = "host";
    f.values.projectAccess![0]!.enabled = false;
    await expect(f.run({ ...smart, mode: "quick" })).rejects.toThrow(/disabled/);
    f.values.enhance = { ...DEFAULT_ENHANCE, enabled: false };
    await expect(f.run(quick)).rejects.toThrow(/disabled/);
    expect(execFile).not.toHaveBeenCalled();
  });

  it("works before opening a chat, then verifies the labeled Project Bot and its saved directory identity", async () => {
    const f = await fixture();
    await f.run({ ...smart, agentId: undefined });
    expect(f.values.bots).toHaveLength(0);
    const { botId } = await f.service.open(f.paseo, "p", "w");
    f.agent.labels[BOT_LABEL] = botId;
    await expect(f.run(smart)).rejects.toThrow();
    f.agent.metadata = { [TEAM_MANAGER_ENABLED]: false };
    await f.run(smart);
    f.values.projectAccess![0].workspaces[0].identity = "replaced";
    await expect(f.run(smart)).rejects.toThrow();
    expect(execFile).toHaveBeenCalledTimes(2);
  });

  it("checks ownership for an ordinary visible bot and never uses its own instructions", async () => {
    const f = await fixture();
    const bot = makeBot({ cwd: f.cwd, chatWorkspace: "visible", soul: "another bot's instructions" });
    f.values.bots.push(bot);
    f.agent.labels[BOT_LABEL] = bot.id;
    await expect(f.run(smart)).rejects.toThrow();
    Object.assign(f.workspace, { title: bot.name });
    await f.run(smart);
    expect(f.body()).not.toContain(bot.soul);
    expect(f.body()).toContain(f.template.soul);
    expect(f.refetch).not.toHaveBeenCalled();
  });

  it("limits docs, skips links and changed skills, only uses matching visible messages and public search constants", async () => {
    const f = await fixture();
    await writeFile(join(f.cwd, "README.md"), "project excerpt\napi_key=never-share\n" + "z".repeat(2500) + "after-budget");
    await writeFile(join(home, "private"), "outside");
    await symlink(join(home, "private"), join(f.cwd, "AGENTS.md"));
    for (const id of ["reviewed", "changed"]) {
      f.template.skillIds.push(id);
      f.values.library = { ...f.values.library!, skills: [...f.values.library!.skills, {
        id, description: "", source: "", enabled: true, reviewedSha: sha256("reviewed skill"), createdAt: NOW, updatedAt: NOW,
      }] };
      await mkdir(librarySkillPath(id), { recursive: true });
      await writeFile(join(librarySkillPath(id), "SKILL.md"), id + " skill");
    }
    const prompt = "继续刚才的 React 最新版本 PrivateProject";
    await f.run({ ...smart, prompt });
    expect(f.body()).toContain("private architect template");
    expect(f.body()).toContain("project excerpt");
    expect(f.body()).toContain("reviewed skill");
    expect(f.body()).toContain("visible text");
    expect(f.body()).not.toMatch(/changed skill|after-budget|never-share|secret-answer|outside|hidden|tool output/);
    expect(f.search).toHaveBeenCalledWith("https://registry.npmjs.org/-/v1/search?size=5&text=react", expect.objectContaining({ redirect: "error" }));
    expect(f.body()).toContain("1.2.3");
    await f.run({ ...smart, requestId: randomUUID(), prompt, history: false, research: false });
    expect(f.body()).not.toMatch(/visible text|1\.2\.3/);
    f.values.enhance = { ...DEFAULT_ENHANCE, history: false, research: false };
    await f.run({ ...smart, requestId: randomUUID(), prompt, history: true, research: true });
    expect(f.refetch).toHaveBeenCalledTimes(1);
    expect(f.search).toHaveBeenCalledTimes(1);
  });

  it("keeps only supplied turns, handles smart escalation and prevents recursive escalation or invalid responses", async () => {
    const f = await fixture();
    f.output(JSON.stringify({ type: "deep", reason: "scope" }));
    await expect(f.run(smart)).resolves.toEqual({ type: "deep", reason: "scope" });
    await expect(f.run({ ...smart, mode: "deep" })).rejects.toThrow(/Invalid/);
    const clarification = { type: "clarification", questions: [{ title: "Which?", multiple: false, options: ["A", "B"] }] };
    f.output(JSON.stringify(clarification));
    await expect(f.run({ ...smart, mode: "deep", turns: [{ question: "How?", answer: "current answer" }] })).resolves.toEqual(clarification);
    expect(f.body()).toContain("current answer");
    await expect(f.run(quick)).rejects.toThrow(/Invalid/);
    expect(f.body()).not.toContain("current answer");
    f.output("malformed private response");
    await expect(f.run(smart)).rejects.toThrow(/Invalid optimization result/);
    f.provider.enabled = false;
    await expect(f.run(smart)).rejects.toThrow(/provider/);
    expect(execFile).toHaveBeenCalledTimes(5);
  });

  it("honors a direct answer and an offline request even when defaults are enabled", async () => {
    const f = await fixture();
    const input = { ...smart, prompt: "不要联网，整理 React 版本", turns: [{ question: "范围?", answer: "跳过追问" }] };
    f.output(JSON.stringify({ type: "deep", reason: "more" }));
    await expect(f.run(input)).rejects.toThrow(/Invalid/);
    expect(f.body()).toContain("直接给出结果，不追问");
    expect(f.search).not.toHaveBeenCalled();
    f.output(JSON.stringify({ type: "draft", prompt: "待确认" }));
    await expect(f.run(input)).resolves.toEqual({ type: "draft", prompt: "待确认" });
  });

  it("does not leak CLI failures or retry on a different provider", async () => {
    const f = await fixture();
    f.template.provider = f.provider.provider = "claude";
    f.template.model = "sonnet";
    vi.mocked(execFile).mockImplementationOnce((_file, _args, _opts, callback) => {
      callback?.(new Error("private CLI failure"), "", "secret");
      return { stdin: { on: vi.fn(), end: vi.fn() } } as never;
    });
    await expect(f.run(smart)).rejects.toThrow(/^claude could not optimize the prompt\. Check the local CLI, sign-in, model and effort\.$/);
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(vi.mocked(execFile).mock.calls[0][1]).toContain("sonnet");
  });

  it("explains login failures without exposing diagnostics or rerouting the request", async () => {
    const f = await fixture();
    vi.mocked(execFile).mockImplementationOnce((_file, _args, _opts, callback) => {
      callback?.(new Error("private"), "", "401 Unauthorized: secret");
      return { stdin: { on: vi.fn(), end: vi.fn() } } as never;
    });
    await expect(f.run(quick)).rejects.toThrow(/codex login/);
    f.provider.provider = f.template.provider = "claude";
    f.output("Not logged in · Please run /login");
    await expect(f.run(quick)).rejects.toThrow(/claude auth login/);
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://provider.invalid");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "test-token");
    vi.stubEnv("OPENAI_API_KEY", "other-provider");
    Object.assign(f.provider, { status: "error", error: "Authentication required" });
    await expect(f.run(quick)).rejects.toThrow(/third-party authentication/);
    const options = vi.mocked(execFile).mock.calls[2][2];
    expect(options).toMatchObject({ env: { ANTHROPIC_BASE_URL: "https://provider.invalid", ANTHROPIC_AUTH_TOKEN: "test-token" } });
    expect(options).not.toHaveProperty("env.OPENAI_API_KEY");
    f.output(JSON.stringify(ready));
    await expect(f.run(quick)).resolves.toEqual(ready);
    Object.assign(f.provider, { status: "ready", source: "custom" });
    await expect(f.run(quick)).rejects.toThrow(/Custom providers/);
    expect(execFile).toHaveBeenCalledTimes(4);
  });

  it("never retries unsupported CLI options with weaker isolation", async () => {
    const f = await fixture();
    vi.mocked(execFile).mockImplementationOnce((_file, _args, _opts, callback) => {
      callback?.(new Error("CLI exited"), "", "unexpected argument '--ignore-user-config'");
      return { stdin: { on: vi.fn(), end: vi.fn() } } as never;
    });
    await expect(f.run(quick)).rejects.toThrow(/isolation flags/);
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it("cleans up search on cancellation and limits a stalled search without cancelling optimization", async () => {
    const f = await fixture();
    const input = { ...smart, prompt: "React latest version" };
    f.search.mockImplementation((_url, { signal }) => new Promise<Response>((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }));
    vi.useFakeTimers();
    const first = f.run(input);
    await vi.waitFor(() => expect(f.search).toHaveBeenCalledTimes(1));
    f.cancel(input.requestId);
    await expect(first).rejects.toThrow(/cancelled/);
    expect(f.search.mock.calls[0][1].signal.aborted).toBe(true);
    const second = f.run({ ...input, requestId: randomUUID() });
    await vi.waitFor(() => expect(f.search).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(3500);
    await expect(second).resolves.toEqual(ready);
    expect(f.search.mock.calls[1][1].signal.aborted).toBe(true);
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels only the requested call, bounds stalled work and aborts on shutdown", async () => {
    const f = await fixture();
    vi.useFakeTimers();
    f.output(null);
    const second = randomUUID();
    const pending = f.run(quick);
    await vi.waitFor(() => expect(execFile).toHaveBeenCalledTimes(1));
    const other = f.run({ ...quick, requestId: second });
    await vi.waitFor(() => expect(execFile).toHaveBeenCalledTimes(2));
    const signals = vi.mocked(execFile).mock.calls.map((call) => (call[2] as { signal: AbortSignal }).signal);
    await expect(f.run(quick)).rejects.toThrow(/already/);
    expect(f.cancel(quick.requestId)).toEqual({ ok: true });
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(f.cancel(quick.requestId)).toEqual({ ok: false });
    const check = expect(other).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(51_000);
    await check;
    expect(signals[1].aborted).toBe(true);
    const next = f.run(quick);
    await vi.waitFor(() => expect(execFile).toHaveBeenCalledTimes(3));
    const starting = f.run({ ...quick, requestId: randomUUID() });
    f.stop();
    await expect(next).rejects.toThrow(/stopped/);
    await expect(starting).rejects.toThrow(/stopped/);
    expect(execFile).toHaveBeenCalledTimes(3);
    expect(vi.mocked(execFile).mock.calls[2][2]).toMatchObject({ signal: { aborted: true } });
    expect(vi.getTimerCount()).toBe(0);
  });
});
