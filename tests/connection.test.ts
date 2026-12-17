import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pluginDataPath } from "../server/bot-home";
import { registerEnhance } from "../server/enhance";
import { generateApi, listModels } from "../server/enhance/api";
import { inspectLocalCli, runLocalCli } from "../server/enhance/cli";
import { connectionRpc, endpointUrl, type ApiConnection } from "../shared/connection";
import { enhanceRpc } from "../shared/enhance";
import { fakeHost } from "./helpers";

vi.mock("../server/enhance/api", () => ({ generateApi: vi.fn(), listModels: vi.fn() }));
vi.mock("../server/enhance/cli", async (original) => ({
  ...await original<typeof import("../server/enhance/cli")>(), inspectLocalCli: vi.fn(), runLocalCli: vi.fn(),
}));

const api: ApiConnection = {
  type: "api", baseUrl: "https://gateway.invalid/team/v1", auth: "bearer", credential: "session", model: "example", protocol: "responses",
};
const key = "fixture-only-key";
const ready = { type: "ready", prompt: "OK" };
const quick = { requestId: randomUUID(), mode: "quick", prompt: "private request", turns: [] };
let home: string;
let stop: () => void;

function fixture() {
  const host = fakeHost([]);
  const snapshot = vi.fn(async () => ({ entries: ["claude", "codex"].map((provider) => ({ provider, status: "error", enabled: true })) }));
  const handlers = new Map<string, (value: unknown, context: unknown) => Promise<unknown>>();
  stop = registerEnhance({ handle: (rpc: { name: string }, fn: (value: unknown, context: unknown) => Promise<unknown>) =>
    handlers.set(rpc.name, fn) } as never, host);
  const context = { paseo: { providers: { snapshot } } };
  async function call(input: unknown) {
    return connectionRpc.output.parse(await handlers.get(connectionRpc.name)!(connectionRpc.input.parse(input), context));
  }
  async function optimize(input: unknown = quick) {
    return enhanceRpc.output.parse(await handlers.get(enhanceRpc.name)!(enhanceRpc.input.parse(input), context));
  }
  return { call, optimize, host, snapshot };
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "enhance-connection-"));
  vi.stubEnv("PASEO_HOME", home);
  vi.stubEnv("PASEO_ENHANCER_API_KEY", undefined);
  vi.stubEnv("PASEO_ENHANCER_BASE_URL", undefined);
  vi.mocked(inspectLocalCli).mockResolvedValue({ source: "local CLI", configured: true, model: "from-user" });
  vi.mocked(runLocalCli).mockResolvedValue(JSON.stringify(ready));
  vi.mocked(generateApi).mockResolvedValue(JSON.stringify(ready));
  vi.mocked(listModels).mockResolvedValue(["one", "two"]);
});

afterEach(async () => {
  stop?.();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe("connection contract", () => {
  it("preserves API prefixes, replaces complete suffixes and adds v1 only to a bare origin", () => {
    expect(connectionRpc.name).toBe("bots.enhance.connection");
    for (const [base, protocol, target, models] of [
      ["", "responses", "/v1/responses", "/v1/models"],
      ["/tenant/", "chat", "/tenant/chat/completions", "/tenant/models"],
      ["/v2/messages/", "messages", "/v2/messages", "/v2/models"],
      ["/chat/completions", "responses", "/responses", "/models"],
      ["/gateway/v1/responses/responses", "chat", "/gateway/v1/chat/completions", "/gateway/v1/models"],
    ] as const) {
      const origin = "https://test.invalid";
      const c = { ...api, protocol, baseUrl: origin + base };
      expect(endpointUrl(c)).toBe(origin + target);
      expect(endpointUrl(c, true)).toBe(origin + models);
    }
    for (const baseUrl of ["http://test.invalid", "file:///private", "https://bad@test.invalid", "https://a.invalid?key=x",
      "https://a.invalid/#x", "https://a.invalid/path%2Fhidden"]) expect(() => endpointUrl({ ...api, baseUrl })).toThrow(/URL/);
    expect(connectionRpc.input.safeParse({ action: "save", connection: { ...api, envKey: "OTHER" } }).success).toBe(false);
    expect(connectionRpc.input.safeParse({ action: "get", path: "other" }).success).toBe(false);
    expect(enhanceRpc.input.safeParse({ ...quick, connection: api }).success).toBe(false);
  });

  it("defaults to follow, honors explicit CLI settings, and returns to the architect on clear", async () => {
    const { call, host, optimize, snapshot } = fixture();
    const values = (await host.values())!;
    values.projectTemplate = { provider: "codex", model: "architect", thinkingOptionId: "high", soul: "private instructions",
      skillIds: [], mcpServerIds: [] };
    expect(await call({ action: "get" })).toMatchObject({ connection: { type: "follow" }, model: "architect" });
    await call({ action: "save", connection: { type: "cli", provider: "claude", effort: "low" } });
    await expect(optimize()).resolves.toEqual(ready);
    expect(runLocalCli).toHaveBeenCalledWith(expect.objectContaining({ provider: "claude", effort: "low", model: undefined }));
    snapshot.mockResolvedValueOnce({ entries: [{ provider: "claude", enabled: false, status: "error" }] });
    await expect(optimize()).rejects.toThrow(/disabled/);
    expect(await call({ action: "clear" })).toMatchObject({ connection: { type: "follow" } });
    await call({ action: "test" });
    expect(runLocalCli).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "codex", effort: "high", model: "architect" }));
    expect(vi.mocked(runLocalCli).mock.calls[1][0].stdin).not.toContain("private");
    expect(generateApi).not.toHaveBeenCalled();
  });

  it("follows a locally configured relay even when the built-in provider is not ready", async () => {
    const { call, optimize } = fixture();
    const local = { configured: true, source: "Codex config.toml", endpoint: "https://relay.invalid", model: "local-model" };
    vi.mocked(inspectLocalCli).mockResolvedValue(local);
    await expect(call({ action: "inspect", connection: { type: "follow" } })).resolves.toMatchObject(local);
    await expect(optimize()).resolves.toEqual(ready);
    expect(runLocalCli).toHaveBeenCalledWith(expect.objectContaining({ provider: "codex", model: null }));
    expect(generateApi).not.toHaveBeenCalled();
  });

  it("requires a matching provider only for Follow and points to explicit alternatives", async () => {
    const { call, snapshot, optimize } = fixture();
    snapshot.mockResolvedValue({ entries: [] });
    const hint = /provider.*CLI.*API/i;
    await expect(call({ action: "get" })).resolves.toMatchObject({ configured: false, source: expect.stringMatching(hint) });
    await expect(call({ action: "test", connection: { type: "follow" } })).rejects.toThrow(hint);
    await expect(optimize()).rejects.toThrow(hint);
    expect(inspectLocalCli).not.toHaveBeenCalled();
    expect(runLocalCli).not.toHaveBeenCalled();
    await call({ action: "save", connection: { type: "cli", provider: "codex" } });
    await expect(optimize()).resolves.toEqual(ready);
    expect(runLocalCli).toHaveBeenCalledTimes(1);
  });

  it("keeps session credentials out of disk and RPCs, and cannot recover them after restart", async () => {
    const { call, optimize, snapshot } = fixture();
    const saved = await call({ action: "save", connection: api, apiKey: key });
    expect(saved).toMatchObject({ connection: api, configured: true, endpoint: endpointUrl(api) });
    expect(JSON.stringify(saved)).not.toContain(key);
    const files = await readdir(pluginDataPath());
    expect(files).toHaveLength(1);
    const file = join(pluginDataPath(), files[0]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(api);
    await expect(optimize()).resolves.toEqual(ready);
    expect(generateApi).toHaveBeenCalledWith(api, key, expect.stringContaining(quick.prompt), expect.anything());
    expect(snapshot).not.toHaveBeenCalled();
    expect(inspectLocalCli).not.toHaveBeenCalled();
    stop();
    const next = fixture();
    expect(await next.call({ action: "get" })).toMatchObject({ connection: api, configured: false });
    await expect(next.optimize()).rejects.toThrow(/Session/);
    await writeFile(file, '{"apiKey":"sensitive-corrupt-file"}');
    await expect(next.optimize()).rejects.toThrow(/^Cannot read the saved optimizer connection\./);
    await next.call({ action: "clear" });
    expect(await readdir(pluginDataPath())).toEqual([]);
    expect(runLocalCli).not.toHaveBeenCalled();
    expect(generateApi).toHaveBeenCalledTimes(1);
  });

  it("binds session keys to endpoint, protocol and auth, not model, and drops the key when cleared", async () => {
    const { call } = fixture();
    await call({ action: "save", connection: api, apiKey: key });
    for (const patch of [{ baseUrl: "https://other.invalid/team/v1" }, { baseUrl: api.baseUrl + "/other" },
      { auth: "x-api-key" }, { protocol: "messages" }]) {
      const connection = { ...api, ...patch };
      expect((await call({ action: "inspect", connection })).configured).toBe(false);
      await expect(call({ action: "test", connection })).rejects.toThrow(/Session/);
    }
    expect(generateApi).not.toHaveBeenCalled();
    await call({ action: "save", connection: { ...api, model: "other", baseUrl: endpointUrl(api) } });
    await call({ action: "test" });
    expect(generateApi).toHaveBeenCalledWith(expect.objectContaining({ model: "other" }), key, expect.any(String), expect.anything());
    await call({ action: "clear" });
    await expect(call({ action: "models", connection: api })).rejects.toThrow(/Session/);
    expect(listModels).not.toHaveBeenCalled();
  });

  it("binds the fixed daemon key to the full normalized deployment path", async () => {
    const { call } = fixture();
    const connection = { ...api, credential: "env" };
    vi.stubEnv("PASEO_ENHANCER_API_KEY", key);
    await expect(call({ action: "test", connection })).rejects.toThrow(/PASEO_ENHANCER_BASE_URL/);
    vi.stubEnv("PASEO_ENHANCER_BASE_URL", "https://GATEWAY.invalid:443/team/v1/");
    for (const baseUrl of ["https://gateway.invalid", api.baseUrl + "2", "https://gateway.invalid/other/v1", "https://other.invalid/team/v1"]) {
      await expect(call({ action: "models", connection: { ...connection, baseUrl } })).rejects.toThrow(/PASEO_ENHANCER_BASE_URL/);
    }
    await expect(call({ action: "save", connection, apiKey: "override" })).rejects.toThrow(/overridden/);
    expect(listModels).not.toHaveBeenCalled();
    const result = await call({ action: "models", connection: { ...connection, model: undefined } });
    expect(result.models).toEqual(["one", "two"]);
    expect(JSON.stringify(result)).not.toContain(key);
    expect(listModels).toHaveBeenCalledWith({ ...connection, model: "" }, key, expect.anything());
    vi.stubEnv("PASEO_ENHANCER_BASE_URL", endpointUrl(api));
    await expect(call({ action: "test", connection: { ...connection, protocol: "messages" } })).rejects.toThrow(/PASEO_ENHANCER_BASE_URL/);
    expect(generateApi).not.toHaveBeenCalled();
    await expect(call({ action: "test", connection })).resolves.toMatchObject({ configured: true });
  });

  it.each(["responses", "chat", "messages"] as const)("keeps a full %s endpoint key off its sibling models route", async (protocol) => {
    const { call, optimize } = fixture();
    const base = { ...api, protocol };
    const full = { ...base, baseUrl: endpointUrl(base) + "/" };
    const denied = /endpoint.*manually/i;
    vi.stubEnv("PASEO_ENHANCER_BASE_URL", full.baseUrl);
    vi.stubEnv("PASEO_ENHANCER_API_KEY", key);
    for (const form of [base, full]) {
      const connection = { ...form, credential: "env" };
      await expect(call({ action: "models", connection })).rejects.toThrow(denied);
      await expect(call({ action: "test", connection })).resolves.toMatchObject({ configured: true });
    }
    await expect(call({ action: "models", connection: full, apiKey: key })).rejects.toThrow(denied);
    await call({ action: "save", connection: full, apiKey: key });
    await expect(optimize()).resolves.toEqual(ready);
    await expect(call({ action: "models" })).rejects.toThrow(denied);
    await expect(call({ action: "models", connection: base })).rejects.toThrow(denied);
    await call({ action: "save", connection: base });
    await expect(call({ action: "models" })).rejects.toThrow(denied);
    expect(listModels).not.toHaveBeenCalled();
    await expect(call({ action: "models", connection: base, apiKey: key })).resolves.toMatchObject({ models: ["one", "two"] });
    expect(listModels).toHaveBeenCalledTimes(1);
  });

  it("does not send a newly entered key to a sibling protocol of an explicit endpoint", async () => {
    const { call } = fixture();
    const connection = { ...api, baseUrl: endpointUrl(api), protocol: "messages" };
    await expect(call({ action: "test", connection, apiKey: key })).rejects.toThrow(/matching API protocol/);
    expect(generateApi).not.toHaveBeenCalled();
  });

  it("never lets unsaved input replace the optimizer target and cancels the in-flight request on clear", async () => {
    const { call, optimize } = fixture();
    await call({ action: "save", connection: api, apiKey: key });
    const other = { ...api, baseUrl: "https://another.invalid" };
    await call({ action: "test", connection: other, apiKey: "temporary-fixture" });
    expect((await call({ action: "get" })).connection).toEqual(api);
    await expect(optimize({ ...quick, connection: other })).rejects.toThrow();
    vi.mocked(generateApi).mockImplementationOnce(() => new Promise(() => {}));
    const pending = expect(optimize()).rejects.toThrow(/cleared/);
    await vi.waitFor(() => expect(generateApi).toHaveBeenCalledTimes(2));
    const [target, sentKey, , signal] = vi.mocked(generateApi).mock.calls[1];
    expect(target).toEqual(api);
    expect(sentKey).toBe(key);
    await call({ action: "clear" });
    await pending;
    expect(signal.aborted).toBe(true);
  });

  it("tests unsaved forms with a fixed probe, validates JSON and never adopts a test key", async () => {
    const { call, host, snapshot } = fixture();
    vi.spyOn(host, "values").mockRejectedValue(new Error("must not read bot settings"));
    const form = { connection: api, apiKey: key };
    await call({ action: "inspect", ...form });
    expect(generateApi).not.toHaveBeenCalled();
    for (const raw of ["private reply", JSON.stringify({ ...ready, private: true }), '{"type":"ready","prompt":""}']) {
      vi.mocked(generateApi).mockResolvedValueOnce(raw);
      await expect(call({ action: "test", ...form })).rejects.toThrow(/^The model did not return a valid optimizer result\.$/);
    }
    const ok = await call({ action: "test", ...form });
    expect(ok.latencyMs).toEqual(expect.any(Number));
    const probes = vi.mocked(generateApi).mock.calls.map((args) => args[2]);
    expect(new Set(probes).size).toBe(1);
    expect(probes[0]).not.toMatch(/private|fixture-only-key/);
    await expect(call({ action: "test", connection: api })).rejects.toThrow(/Session/);
    expect(snapshot).not.toHaveBeenCalled();
    expect(host.values).not.toHaveBeenCalled();
    expect((await call({ action: "get" })).connection).toEqual({ type: "follow" });
  });

  it("aborts stalled tests on timeout and model listing on shutdown", async () => {
    const { call } = fixture();
    vi.useFakeTimers();
    const form = { connection: api, apiKey: key };
    vi.mocked(generateApi).mockImplementationOnce(() => new Promise(() => {}));
    const timeout = expect(call({ action: "test", ...form })).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(31_000);
    await timeout;
    expect(vi.mocked(generateApi).mock.calls[0][3].aborted).toBe(true);
    vi.mocked(listModels).mockImplementationOnce(() => new Promise(() => {}));
    const cancelled = expect(call({ action: "models", ...form })).rejects.toThrow(/cancelled/);
    stop();
    await cancelled;
    expect(vi.mocked(listModels).mock.calls[0][2].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
