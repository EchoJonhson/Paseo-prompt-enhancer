import { execFile } from "node:child_process";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { URL } from "node:url";
import { parse } from "smol-toml";
import { z } from "zod";
import { readRegularText } from "../files";

export const SYSTEM = "只优化用户需求，绝不执行、转发或调用工具。仅返回符合协议的单个 JSON 对象。";

export function checkCancelled(signal: AbortSignal) {
  if (signal.aborted) throw new Error("Prompt optimization cancelled.");
}

export function enhanceArgs(provider: string, model?: string | null, effort?: string | null) {
  const selection = model == null ? [] : ["--model", validModel(model)];
  if (provider === "claude") {
    if (effort && !/^(low|medium|high|xhigh|max)$/.test(effort)) throw new Error("Unsupported Claude effort.");
    return ["-p", "--safe-mode", "--restricted", "--strict-mcp-config", "--disable-slash-commands", "--tools", "",
      "--settings", JSON.stringify({ disableAllHooks: true }), "--no-session-persistence", "--permission-prompts", "none",
      "--system-prompt-snapshot", "off", "--system-prompt", SYSTEM, ...selection, ...(effort ? ["--effort", effort] : [])];
  }
  if (provider !== "codex") throw new Error("Prompt optimization only supports Claude and Codex on this host.");
  if (effort && !/^(none|minimal|low|medium|high|xhigh)$/.test(effort)) throw new Error("Unsupported Codex effort.");
  const disable = ["shell_tool", "unified_exec", "shell_snapshot", "plugins", "hooks", "apps", "memories",
    "computer_use", "image_generation", "view_image", "multi_agent", "multi_agent_v2"];
  return ["exec", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--strict-config", "--sandbox", "read-only",
    "-c", 'approval_policy="never"', "-c", "project_doc_max_bytes=0", "-c", 'web_search="disabled"',
    "--enable", "skip_host_skill_discovery", ...disable.flatMap((feature) => ["--disable", feature]),
    ...selection, ...(effort ? ["-c", "model_reasoning_effort=" + JSON.stringify(effort)] : []), "-"];
}

interface LocalCliInfo {
  source: string;
  model?: string;
  configured: boolean;
  endpoint?: string;
}

interface Connection {
  info: LocalCliInfo;
  env: NodeJS.ProcessEnv;
  custom: boolean;
  overrides?: string[];
}

function validModel(value: string) {
  if (!/^[a-z0-9][\w.:/@[\]-]{0,255}$/i.test(value) || /^(?:sk-|https?:)/i.test(value)) throw new Error("Invalid Prompt Architect model.");
  return value;
}

function endpoint(value: string) {
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.search || url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) {
    throw new Error("Invalid CLI endpoint. Use HTTPS or loopback HTTP without credentials, queries or fragments.");
  }
  return url;
}

// Read only the user file. Never relay parser errors, which can include source lines.
async function userSettings(directory: string, filename: string) {
  if (!isAbsolute(directory)) throw new Error("The CLI configuration directory must be absolute.");
  const file = join(directory, filename);
  try {
    const info = await lstat(file);
    if (!info.isFile()) throw new Error();
    const text = await readRegularText(file, 512 * 1024);
    if (text === null) throw new Error();
    return filename === "config.toml" ? parse(text, { unsafeKeyBehaviour: "throw" }) : JSON.parse(text) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error("Cannot read the user CLI " + filename + ". Check its format and permissions.");
  }
}

function inherit(keys: string[]) {
  const env: NodeJS.ProcessEnv = {};
  for (const key of keys) if (process.env[key] !== undefined) env[key] = process.env[key];
  return env;
}

const option = z.string().trim().min(1).regex(/^[^\0\r\n]+$/).optional();
const actorHeader = "X-OpenAI-Actor-Authorization";
// Check the original keys before normalizing case so duplicates cannot overwrite each other.
const actorHeaders = z.record(z.string(), z.string().max(8192).regex(/^[!-~](?:[ -~]*[!-~])?$/))
  .refine((headers) => {
    const names = Object.keys(headers);
    return names.length === 1 && names[0].toLowerCase() === actorHeader.toLowerCase();
  });

// codex exec accepts a per-invocation CODEX_API_KEY. Only official endpoints can use this fallback.
function codexLoginEnv() {
  const env = inherit(["CODEX_HOME"]);
  const key = process.env.CODEX_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim();
  if (key) env.CODEX_API_KEY = key;
  return env;
}

async function codexConnection(): Promise<Connection> {
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  const user = z.object({
    model: option, model_provider: option, openai_base_url: option, profile: z.never().optional(),
    cli_auth_credentials_store: z.enum(["file", "keyring", "auto", "ephemeral"]).optional(),
    model_providers: z.record(z.string(), z.unknown()).optional(),
  }).safeParse(await userSettings(home, "config.toml"));
  if (!user.success) throw new Error("Invalid Codex user model or provider configuration. Use a top-level provider without a profile.");
  const { model_provider: id = "openai", model_providers: providers, model, openai_base_url } = user.data;
  const store = user.data.cli_auth_credentials_store;
  const login = store ? ["cli_auth_credentials_store=" + JSON.stringify(store)] : [];
  if (model) validModel(model);
  if (id === "openai") {
    const base = openai_base_url ?? process.env.OPENAI_BASE_URL;
    if (providers?.openai !== undefined || (base && endpoint(base).origin !== "https://api.openai.com")) {
      throw new Error("Use a named Codex provider with a dedicated credential for a third-party endpoint.");
    }
    const env = codexLoginEnv();
    if (base) env.OPENAI_BASE_URL = base;
    const info = { source: model ? "Codex config.toml" : "Codex CLI", model, configured: !!env.CODEX_API_KEY };
    return { info, env, custom: false, overrides: login };
  }
  const active = z.object({
    base_url: z.string().min(1), wire_api: z.literal("responses").optional(), env_key: option,
    experimental_bearer_token: option, requires_openai_auth: z.boolean().default(false),
    auth: z.never().optional(), aws: z.never().optional(), gateway_oauth: z.never().optional(),
    http_headers: actorHeaders.optional(), env_http_headers: z.never().optional(), query_params: z.never().optional(),
  }).safeParse(providers?.[id]);
  if (!active.success) throw new Error("Invalid Codex provider. Use Responses and a dedicated token. Only the optional " + actorHeader + " header is supported. Auth commands are disabled.");
  const { base_url, env_key, experimental_bearer_token, requires_openai_auth, http_headers } = active.data;
  const url = endpoint(base_url);
  const custom = url.origin !== "https://api.openai.com";
  if (env_key && (experimental_bearer_token || !/^[a-z_][a-z0-9_]*$/i.test(env_key) ||
      /^(PASEO_|ANTHROPIC_|CLAUDE_|CODEX_|PATH$|HOME$|NODE_)/i.test(env_key) || (custom && /^OPENAI_/i.test(env_key)))) {
    throw new Error("Use one dedicated Codex provider credential, separate from official CLI credentials.");
  }
  const token = env_key ? process.env[env_key]?.trim() : experimental_bearer_token;
  if ((!token && (custom || env_key || !requires_openai_auth)) || (token && (/[\0\r\n]/.test(token) || url.href.includes(token) || token === model))) {
    throw new Error("Missing or invalid Codex provider credential. Check env_key or experimental_bearer_token.");
  }
  // The child only sees a fixed provider id. Never put a token or arbitrary TOML keys on its command line.
  const env: NodeJS.ProcessEnv = token ? { PASEO_ENHANCE_TOKEN: token } : codexLoginEnv();
  const prefix = "model_providers.enhance.";
  const overrides = ['model_provider="enhance"', prefix + 'name="Enhance"', prefix + 'wire_api="responses"',
    prefix + "base_url=" + JSON.stringify(url.href), prefix + "requires_openai_auth=" + requires_openai_auth];
  if (token) overrides.push(prefix + 'env_key="PASEO_ENHANCE_TOKEN"', 'cli_auth_credentials_store="ephemeral"');
  else overrides.push(...login);
  if (http_headers) {
    const actor = Object.values(http_headers)[0];
    if (url.href.includes(actor) || model?.includes(actor)) throw new Error("Keep Codex credentials separate from the endpoint and model.");
    env.PASEO_ENHANCE_ACTOR_AUTHORIZATION = actor;
    overrides.push(prefix + 'env_http_headers={"' + actorHeader + '"="PASEO_ENHANCE_ACTOR_AUTHORIZATION"}');
  }
  return { info: { source: "Codex config.toml", model, configured: !!(token || env.CODEX_API_KEY), endpoint: url.origin }, env, custom, overrides };
}

async function claudeConnection(): Promise<Connection> {
  const home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const user = z.object({ model: option, env: z.record(z.string(), z.unknown()).default({}), apiKeyHelper: z.never().optional() })
    .safeParse(await userSettings(home, "settings.json"));
  if (!user.success) throw new Error("Invalid Claude user settings. Authentication helpers are not supported.");
  const file = user.data.env;
  // Either source can select a managed route, independently of where the credentials came from.
  const routes = ["CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD"];
  for (const source of [process.env, file]) {
    if (routes.some((name) => !/^(?:0|false|off|no)?$/i.test(String(source[name] ?? "").trim()))) {
      throw new Error("The isolated Claude CLI cannot reproduce a host-managed or cloud provider route.");
    }
  }
  const auth = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];
  const fromFile = auth.some((key) => file[key] !== undefined);
  const group = fromFile ? file : process.env;
  const selected = z.object({
    ANTHROPIC_BASE_URL: option, ANTHROPIC_AUTH_TOKEN: option, ANTHROPIC_API_KEY: option,
    CLAUDE_CODE_OAUTH_TOKEN: option, ANTHROPIC_MODEL: option,
  }).safeParse(group);
  if (!selected.success) {
    throw new Error("Unsupported Claude environment. Check the user-level connection settings.");
  }
  const { ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: key, ANTHROPIC_AUTH_TOKEN: token, CLAUDE_CODE_OAUTH_TOKEN: oauth } = selected.data;
  const url = base ? endpoint(base) : undefined;
  const custom = !!url && url.origin !== "https://api.anthropic.com";
  if ([key, token, oauth].filter(Boolean).length > 1 || (custom && (!key && !token || oauth)) ||
      (fromFile && !base && process.env.ANTHROPIC_BASE_URL && endpoint(process.env.ANTHROPIC_BASE_URL).origin !== "https://api.anthropic.com")) {
    throw new Error("Claude endpoint and one dedicated API key or auth token must come from the same source.");
  }
  const fileModel = user.data.model ?? (typeof file.ANTHROPIC_MODEL === "string" ? file.ANTHROPIC_MODEL : undefined);
  const model = selected.data.ANTHROPIC_MODEL ?? (fromFile || !custom ? fileModel : undefined);
  if (model !== undefined) validModel(model);
  const env = inherit(["CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"]);
  if (!custom && process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = home;
  if (base) env.ANTHROPIC_BASE_URL = base;
  if (key) env.ANTHROPIC_API_KEY = key;
  if (token) env.ANTHROPIC_AUTH_TOKEN = token;
  if (oauth) env.CLAUDE_CODE_OAUTH_TOKEN = oauth;
  const source = fromFile || (!selected.data.ANTHROPIC_MODEL && model) ? "Claude settings.json" :
    base || token || key || oauth || model ? "Claude environment" : "Claude CLI";
  return { info: { source, model, configured: !!(token || key || oauth), endpoint: url?.origin }, env, custom };
}

function connection(provider: string) {
  if (provider === "codex") return codexConnection();
  if (provider === "claude") return claudeConnection();
  throw new Error("Prompt optimization only supports Claude and Codex on this host.");
}

export async function inspectLocalCli(provider: string): Promise<LocalCliInfo> {
  return (await connection(provider)).info;
}

export async function runLocalCli(input: {
  provider: string; model?: string | null; effort?: string | null; stdin: string; signal: AbortSignal;
}): Promise<string> {
  const { provider, stdin, signal } = input;
  checkCancelled(signal);
  const { info, env, custom, overrides } = await connection(provider);
  const actor = env.PASEO_ENHANCE_ACTOR_AUTHORIZATION;
  if (actor && input.model?.includes(actor)) throw new Error("Keep Codex credentials separate from the endpoint and model.");
  const args = enhanceArgs(provider, input.model ?? info.model, input.effort);
  if (overrides) args.splice(-1, 0, ...overrides.flatMap((item) => ["-c", item]));
  checkCancelled(signal);
  // A third-party endpoint must never see a cached official login, even when the CLI prefers OAuth.
  const isolated = custom ? await mkdtemp(join(tmpdir(), "paseo-enhance-")) : null;
  try {
    if (isolated) {
      env.HOME = env.USERPROFILE = isolated;
      env[provider === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"] = isolated;
    }
    const common = inherit(["PATH", "HOME", "USERPROFILE", "SystemRoot", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL",
      "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS"]);
    checkCancelled(signal);
    return await new Promise<string>((resolve, reject) => {
      const child = execFile(provider, args, {
        cwd: isolated ?? tmpdir(), env: { ...common, ...env }, signal, killSignal: "SIGKILL", maxBuffer: 128 * 1024, windowsHide: true,
      }, (error, stdout, stderr) => {
        if (signal.aborted) return reject(new Error("Prompt optimization cancelled."));
        if (error?.code === "ENOENT") return reject(new Error(provider + " CLI is missing from the daemon PATH."));
        if (actor && stdout.includes(actor)) return reject(new Error("Codex returned an unsafe response."));
        if (!error && stdout.trimStart().startsWith("{")) return resolve(stdout);
        if (error && /unknown (option|feature)|unexpected argument|unrecognized option/i.test(stderr)) {
          return reject(new Error(provider + " CLI does not support the required isolation flags. Update the CLI and retry."));
        }
        const diagnostic = (stderr + "\n" + stdout).replace(/_/g, " ");
        if (/not (?:logged|signed) in|please (?:log in|sign in|run \/login)|(?:login|sign-in|authentication) (?:required|failed|error)|not authenticated|unauthenticated|unauthorized|\b401\b|(?:missing|invalid|incorrect|no) (?:api key|token|credentials|auth token)|token (?:has )?expired|codex login|claude auth login/i.test(diagnostic)) {
          if (custom) return reject(new Error(provider + " third-party authentication failed. Check the endpoint and its dedicated credential."));
          const command = provider === "claude" ? "claude auth login" : "codex login";
          return reject(new Error(provider + " CLI authentication failed. Run " + command + " as the Paseo daemon user or check its API credentials, then retry."));
        }
        if (!error) return resolve(stdout);
        reject(new Error(custom ? provider + " third-party request failed. Check the endpoint, model and provider credentials."
          : provider + " could not optimize the prompt. Check the local CLI, sign-in, model and effort."));
      });
      child.stdin?.on("error", () => {});
      child.stdin?.end(stdin);
    });
  } finally {
    if (isolated) await rm(isolated, { recursive: true, force: true });
  }
}
