import { execFile } from "node:child_process";
import { access, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectLocalCli, runLocalCli } from "../server/enhance/cli";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

let home: string;
const stdin = vi.fn();
const run = (provider: string, model?: string) =>
  runLocalCli({ provider, model, stdin: "only via stdin", signal: new AbortController().signal });
const codex = (text: string) => writeFile(join(home, "config.toml"), text);
const actorProvider = (headers: string, auth = 'experimental_bearer_token = "fixture-bearer"') =>
  codex(['model_provider = "active"', '[model_providers.active]', 'base_url = "https://example.invalid/v1"',
    auth, "http_headers = { " + headers + " }"].join("\n"));
const claude = (value: unknown) => writeFile(join(home, "settings.json"), JSON.stringify(value));
const stub = vi.mocked(execFile);
const managedRoutes = ["CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD"];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "connection-test-"));
  vi.stubEnv("CODEX_HOME", home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", home);
  for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_MODEL", ...managedRoutes, "EXAMPLE_KEY"]) vi.stubEnv(key, undefined);
  stub.mockImplementation((_file, _args, _opts, callback) => {
    callback?.(null, "{}", "");
    return { stdin: { on: vi.fn(), end: stdin } } as never;
  });
});

afterEach(async () => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  await rm(home, { force: true, recursive: true });
});

describe("local CLI selection", () => {
  it("keeps official login homes, does not inspect login files or use custom executables", async () => {
    await writeFile(join(home, "auth.json"), "not a login file");
    await expect(inspectLocalCli("codex")).resolves.toMatchObject({ configured: false });
    await expect(inspectLocalCli("claude")).resolves.toMatchObject({ configured: false });
    await expect(run("/tmp/custom")).rejects.toThrow(/only supports/);
    expect(stub).not.toHaveBeenCalled();
    await run("codex");
    await run("claude");
    expect(stub.mock.calls[0][2]).toMatchObject({ env: { CODEX_HOME: home } });
    expect(stub.mock.calls[1][2]).toMatchObject({ env: { CLAUDE_CONFIG_DIR: home } });
    for (const [, args] of stub.mock.calls) expect(args).not.toContain("--model");
    expect(stdin).toHaveBeenCalledWith("only via stdin");
  });

  it("reports model selections separately from credentials, without blocking cached CLI logins", async () => {
    await codex('model = "codex-model"');
    await claude({ model: "claude-model" });
    await expect(inspectLocalCli("codex")).resolves.toMatchObject({ model: "codex-model", configured: false });
    await expect(inspectLocalCli("claude")).resolves.toMatchObject({ model: "claude-model", configured: false });
    vi.stubEnv("ANTHROPIC_MODEL", "shell-model");
    await expect(inspectLocalCli("claude")).resolves.toMatchObject({ model: "shell-model", configured: false });
    await run("codex");
    await run("claude");
    expect(stub.mock.calls[0][1]).toContain("codex-model");
    expect(stub.mock.calls[1][1]).toContain("shell-model");
  });

  it("maps OPENAI_API_KEY to the official codex exec key only when CODEX_API_KEY is absent", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture-openai");
    await expect(inspectLocalCli("codex")).resolves.toMatchObject({ configured: true });
    await run("codex");
    expect(process.env.CODEX_API_KEY).toBeUndefined();
    expect(stub.mock.calls[0][2]).toMatchObject({ env: { CODEX_API_KEY: "fixture-openai" } });
    vi.stubEnv("CODEX_API_KEY", "fixture-codex");
    await run("codex");
    expect(stub.mock.calls[1][2]).toMatchObject({ env: { CODEX_API_KEY: "fixture-codex" } });
    for (const [, args, opts] of stub.mock.calls) {
      expect(opts).not.toHaveProperty("env.OPENAI_API_KEY");
      expect(JSON.stringify(args)).not.toMatch(/fixture-openai|fixture-codex/);
    }
  });

  it("uses only the active Codex provider and maps its credential into one private environment variable", async () => {
    vi.stubEnv("EXAMPLE_KEY", "test-provider-credential");
    vi.stubEnv("OPENAI_API_KEY", "test-official");
    await codex([
      'model = "configured-model"', 'model_provider = "active"', 'sandbox_mode = "danger-full-access"',
      '[model_providers.unused]', 'experimental_bearer_token = "unused-value"',
      '[model_providers.active]', 'base_url = "https://example.invalid/tenant/v1"', 'env_key = "EXAMPLE_KEY"',
      'wire_api = "responses"', 'requires_openai_auth = true', '[mcp_servers.ignored]', 'command = "untrusted"',
    ].join("\n"));
    const info = await inspectLocalCli("codex");
    expect(info).toEqual({ source: "Codex config.toml", configured: true, model: "configured-model", endpoint: "https://example.invalid" });
    expect(stub).not.toHaveBeenCalled();
    await run("codex");
    const [bin, args, opts] = stub.mock.calls[0];
    expect(bin).toBe("codex");
    expect(args).toEqual(expect.arrayContaining(["configured-model", 'model_provider="enhance"',
      'model_providers.enhance.base_url="https://example.invalid/tenant/v1"', 'model_providers.enhance.wire_api="responses"',
      "model_providers.enhance.requires_openai_auth=true", 'model_providers.enhance.env_key="PASEO_ENHANCE_TOKEN"',
      'cli_auth_credentials_store="ephemeral"']));
    expect(JSON.stringify(args)).not.toMatch(/test-provider-credential|test-official|EXAMPLE_KEY|unused-value|untrusted|danger-full-access|only via stdin/);
    expect(opts).toMatchObject({ env: { PASEO_ENHANCE_TOKEN: "test-provider-credential" } });
    expect(opts).not.toHaveProperty("env.OPENAI_API_KEY");
    expect(opts).not.toHaveProperty("env.CODEX_API_KEY");
    expect(opts).not.toHaveProperty("env.EXAMPLE_KEY");
    const cwd = (opts as { cwd: string }).cwd;
    expect(cwd).not.toBe(home);
    expect(opts).toMatchObject({ env: { CODEX_HOME: cwd, HOME: cwd } });
    await expect(access(cwd)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves an official Codex login store but refuses to redirect it via a lone base URL", async () => {
    await codex('cli_auth_credentials_store = "keyring"');
    await run("codex");
    expect(stub.mock.calls[0][1]).toContain('cli_auth_credentials_store="keyring"');
    vi.stubEnv("OPENAI_BASE_URL", "https://proxy.invalid");
    await expect(run("codex")).rejects.toThrow(/dedicated credential/);
    expect(stub).toHaveBeenCalledTimes(1);
  });

  it("keeps a Codex bearer out of args and preserves an explicit model override", async () => {
    await codex('model = "file-model"\nmodel_provider = "local"\n[model_providers.local]\nbase_url = "http://localhost:9000/v1"\nexperimental_bearer_token = "fake-bearer"');
    await run("codex", "explicit-model");
    const [, args, options] = stub.mock.calls[0];
    expect(args).toContain("explicit-model");
    expect(JSON.stringify(args)).not.toMatch(/fake-bearer|file-model/);
    expect(options).toMatchObject({ env: { PASEO_ENHANCE_TOKEN: "fake-bearer" } });
    expect(JSON.stringify(await inspectLocalCli("codex"))).not.toContain("fake-bearer");
  });

  it("maps only the canonical actor header to a separate child environment variable", async () => {
    await actorProvider('x-OPENAI-Actor-authorization = "Bearer fixture-actor"');
    expect(await inspectLocalCli("codex")).toEqual({ source: "Codex config.toml", configured: true, endpoint: "https://example.invalid" });
    expect(stub).not.toHaveBeenCalled();
    await run("codex");
    const [, args, opts] = stub.mock.calls[0];
    const mapping = (args as string[]).find((arg) => arg.startsWith("model_providers.enhance.env_http_headers="));
    expect(parse(mapping!)).toEqual({ model_providers: { enhance: { env_http_headers: {
      "X-OpenAI-Actor-Authorization": "PASEO_ENHANCE_ACTOR_AUTHORIZATION",
    } } } });
    expect(JSON.stringify(args)).not.toMatch(/fixture-actor|fixture-bearer|\.http_headers=/);
    expect(opts).toMatchObject({ env: { PASEO_ENHANCE_TOKEN: "fixture-bearer", PASEO_ENHANCE_ACTOR_AUTHORIZATION: "Bearer fixture-actor" } });
    expect(stdin).toHaveBeenCalledWith("only via stdin");
    await codex('model = "default-model"');
    await run("codex");
    expect(stub.mock.calls[1][2]).not.toHaveProperty("env.PASEO_ENHANCE_ACTOR_AUTHORIZATION");
  });

  it("rejects duplicate, arbitrary and invalid actor headers before launching Codex", async () => {
    const name = "X-OpenAI-Actor-Authorization";
    const valid = name + ' = "fixture-actor"';
    for (const headers of [
      'Authorization = "other"', valid + ', X-Other = "other"', valid + ", " + valid, valid + ", " + valid.toLowerCase(),
      ...["", "  ", " leading", "trailing ", "line\r\nbreak", "trailing\n", "\rleading", "a\tb", "a\u007fb",
        "x".repeat(8193), 123, false].map((value) => name + " = " + JSON.stringify(value)),
    ]) {
      await actorProvider(headers);
      await expect(run("codex")).rejects.toThrow(/Invalid Codex provider|Cannot read the user CLI/);
    }
    for (const auth of ['requires_openai_auth = true', 'env_key = "OPENAI_API_KEY"',
      'experimental_bearer_token = "fixture-bearer"\nenv_http_headers = { X-Other = "OTHER" }']) {
      await actorProvider(valid, auth);
      await expect(run("codex")).rejects.toThrow(/Codex/);
    }
    expect(stub).not.toHaveBeenCalled();
  });

  it("does not expose actor credentials through model overrides, diagnostic errors or echoed output", async () => {
    await actorProvider('X-OpenAI-Actor-Authorization = "fixture-actor"');
    await expect(run("codex", "fixture-actor")).rejects.toThrow(/separate/);
    expect(stub).not.toHaveBeenCalled();
    stub.mockImplementationOnce((_file, _args, _opts, callback) => {
      callback?.(new Error("fixture-actor"), "", "401 Unauthorized: fixture-actor");
      return { stdin: { on: vi.fn(), end: stdin } } as never;
    });
    await expect(run("codex")).rejects.toThrow(/^codex third-party authentication failed\. Check the endpoint and its dedicated credential\.$/);
    stub.mockImplementationOnce((_file, _args, _opts, callback) => {
      callback?.(null, '{"type":"ready","prompt":"fixture-actor"}', "");
      return { stdin: { on: vi.fn(), end: stdin } } as never;
    });
    await expect(run("codex")).rejects.toThrow(/^Codex returned an unsafe response\.$/);
  });

  it.each(['wire_api = "chat"', 'auth.command = "untrusted"', 'env_key = "EXAMPLE_KEY"', 'env_key = "OPENAI_API_KEY"',
    'requires_openai_auth = true', 'env_key = "EXAMPLE_KEY"\nexperimental_bearer_token = "both"'])(
    "rejects unsafe or incomplete Codex provider settings (%s)", async (option) => {
      vi.stubEnv("OPENAI_API_KEY", "test-official");
      await codex('model_provider = "example"\n[model_providers.example]\nbase_url = "https://example.invalid"\n' + option);
      await expect(run("codex")).rejects.toThrow(/Codex/);
      expect(stub).not.toHaveBeenCalled();
    });

  it.each(managedRoutes)("checks %s independently in both Claude routing sources", async (route) => {
    vi.stubEnv(route, "1");
    await claude({ env: { [route]: "0", ANTHROPIC_BASE_URL: "https://proxy.invalid", ANTHROPIC_API_KEY: "fixture-provider" } });
    await expect(inspectLocalCli("claude")).rejects.toThrow(/managed or cloud/);
    await expect(run("claude")).rejects.toThrow(/managed or cloud/);
    vi.stubEnv(route, "false");
    vi.stubEnv("ANTHROPIC_API_KEY", "fixture-official");
    await claude({ env: { [route]: "TRUE" } });
    await expect(inspectLocalCli("claude")).rejects.toThrow(/managed or cloud/);
    await expect(run("claude")).rejects.toThrow(/managed or cloud/);
    expect(stub).not.toHaveBeenCalled();
  });

  it("allows explicitly disabled Claude routes", async () => {
    vi.stubEnv("CLAUDE_CODE_USE_VERTEX", "0");
    await claude({ env: { CLAUDE_CODE_USE_ANTHROPIC_AWS: "false", ANTHROPIC_API_KEY: "fixture-official" } });
    await expect(inspectLocalCli("claude")).resolves.toMatchObject({ configured: true });
    await run("claude");
    expect(stub).toHaveBeenCalledOnce();
  });

  it("uses a complete Claude user settings group without merging shell credentials or project settings", async () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "official-oauth");
    vi.stubEnv("ANTHROPIC_MODEL", "other-model");
    await claude({ model: "sonnet", env: { ANTHROPIC_BASE_URL: "https://proxy.invalid/api", ANTHROPIC_AUTH_TOKEN: "fake-token",
      ANTHROPIC_MODEL: "file-model", OTHER: "not-inherited" }, hooks: { SessionStart: "untrusted" } });
    expect(await inspectLocalCli("claude")).toEqual({
      source: "Claude settings.json", configured: true, model: "file-model", endpoint: "https://proxy.invalid",
    });
    await run("claude");
    const [, args, opts] = stub.mock.calls[0];
    expect(args).toContain("file-model");
    expect(JSON.stringify(args)).not.toMatch(/official-oauth|other-model|fake-token|untrusted/);
    expect(opts).toMatchObject({ env: { ANTHROPIC_BASE_URL: "https://proxy.invalid/api", ANTHROPIC_AUTH_TOKEN: "fake-token" } });
    expect(opts).not.toHaveProperty("env.CLAUDE_CODE_OAUTH_TOKEN");
    expect(opts).not.toHaveProperty("env.OTHER");
    expect(opts).not.toHaveProperty("env.CLAUDE_CONFIG_DIR", home);
  });

  it("uses the Claude environment as one group and redacts third-party failures", async () => {
    await claude({ model: "other-model" });
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://proxy.invalid/api");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "private-value");
    expect(await inspectLocalCli("claude")).toEqual({
      source: "Claude environment", configured: true, endpoint: "https://proxy.invalid", model: undefined,
    });
    vi.stubEnv("ANTHROPIC_MODEL", "shell-model");
    stub.mockImplementationOnce((_file, _args, _opts, callback) => {
      callback?.(new Error("private"), "", "401 Unauthorized: private-value");
      return { stdin: { on: vi.fn(), end: stdin } } as never;
    });
    await expect(run("claude")).rejects.toThrow(/^claude third-party authentication failed\. Check the endpoint and its dedicated credential\.$/);
    expect(stub.mock.calls[0][1]).toContain("shell-model");
    expect(stub).toHaveBeenCalledTimes(1);
  });

  it("does not mix a Claude key or base across sources, or invoke auth scripts", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-official");
    await claude({ env: { ANTHROPIC_BASE_URL: "https://proxy.invalid" } });
    await expect(run("claude")).rejects.toThrow(/same source/);
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://proxy.invalid");
    await claude({ env: { ANTHROPIC_API_KEY: "test-other" } });
    await expect(run("claude")).rejects.toThrow(/same source/);
    await claude({ apiKeyHelper: "untrusted" });
    await expect(run("claude")).rejects.toThrow(/helpers/);
    expect(stub).not.toHaveBeenCalled();
  });

  it("redacts configuration errors and refuses symlinked files and credential-bearing URLs", async () => {
    await codex('model = "unterminated-private-value');
    await expect(inspectLocalCli("codex")).rejects.toThrow(/^Cannot read the user CLI config\.toml\. Check its format and permissions\.$/);
    await symlink(join(home, "config.toml"), join(home, "settings.json"));
    await expect(run("claude")).rejects.toThrow(/Cannot read/);
    await codex('model_provider = "local"\n[model_providers.local]\nbase_url = "https://user:pass@example.invalid/v1?secret=private"');
    await expect(run("codex")).rejects.toThrow(/^Invalid CLI endpoint\./);
    expect(stub).not.toHaveBeenCalled();
  });

  it("cleans up on cancellation and never starts a pre-cancelled CLI", async () => {
    await claude({ env: { ANTHROPIC_BASE_URL: "https://proxy.invalid", ANTHROPIC_API_KEY: "test-provider" } });
    const controller = new AbortController();
    stub.mockImplementationOnce((_file, _args, _opts, callback) => {
      controller.abort();
      callback?.(new Error("private"), "", "private");
      return { stdin: { on: vi.fn(), end: stdin } } as never;
    });
    const input = { provider: "claude", stdin: "private", signal: controller.signal };
    await expect(runLocalCli(input)).rejects.toThrow(/cancelled/);
    await expect(runLocalCli(input)).rejects.toThrow(/cancelled/);
    expect(stub).toHaveBeenCalledTimes(1);
    await expect(access((stub.mock.calls[0][2] as { cwd: string }).cwd)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
