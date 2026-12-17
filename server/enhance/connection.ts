import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { ConnectionSchema, connectionRpc, endpointUrl, type ApiConnection, type Connection } from "../../shared/connection";
import { EnhanceResultSchema } from "../../shared/enhance";
import type { ProjectTemplate } from "../../shared/project-bots";
import { pluginDataPath } from "../bot-home";
import { atomicWrite, ensureRealDirectory, missingFile, readRegularText } from "../files";
import type { BotsHost } from "../host";
import type { PaseoApi } from "../paseo";
import { templateFor } from "../project-bots";
import { generateApi, listModels } from "./api";
import { checkCancelled, enhanceArgs, inspectLocalCli, runLocalCli } from "./cli";

const PROBE = 'Return only this JSON object, with no other text or actions: {"type":"ready","prompt":"OK"}';
const FOLLOW = { type: "follow" } as const;
const NO_PROVIDER = "The template provider is unavailable. Choose a Local CLI or Custom API connection explicitly.";
type Credential = { key: string; allowModels: boolean };
type Session = Credential & { binding: string };

function binding(c: ApiConnection) {
  return JSON.stringify([endpointUrl(c), c.protocol, c.auth]);
}

// A complete endpoint authorizes one path, whereas a base URL also allows discovery.
function pinnedPath(baseUrl: string) {
  const path = new URL(baseUrl).pathname.replace(/\/+$/, "");
  return /\/(responses|messages|chat\/completions|models)$/.test(path) ? path : undefined;
}

function credential(c: ApiConnection, session?: Session, supplied?: string): Credential | undefined {
  const target = endpointUrl(c);
  const path = pinnedPath(c.baseUrl);
  if (path && path !== new URL(target).pathname) throw new Error("Use the matching API protocol or enter its base URL.");
  if (c.credential === "session") {
    if (supplied) return { key: supplied, allowModels: !path };
    // Re-saving an equivalent base URL cannot broaden a previously pinned key.
    if (session?.binding === binding(c)) return { key: session.key, allowModels: session.allowModels && !path };
    return;
  }
  if (supplied) throw new Error("Daemon credentials cannot be overridden.");
  const baseUrl = process.env.PASEO_ENHANCER_BASE_URL;
  const key = process.env.PASEO_ENHANCER_API_KEY?.trim();
  if (!baseUrl || !key || !/^[!-~]{1,8192}$/.test(key)) return;
  if (endpointUrl({ ...c, baseUrl }) !== target) return;
  const daemonPath = pinnedPath(baseUrl);
  if (daemonPath && daemonPath !== new URL(target).pathname) return;
  return { key, allowModels: !daemonPath && !path };
}

function requireKey(c: ApiConnection, auth?: Credential, models = false) {
  if (!auth) throw new Error(c.credential === "env"
    ? "Set PASEO_ENHANCER_API_KEY and a matching PASEO_ENHANCER_BASE_URL on the daemon."
    : "Enter the API key for this connection. Session keys are cleared on restart.");
  if (models && !auth.allowModels) throw new Error("This key is restricted to the generation endpoint. Enter the model manually.");
  return auth.key;
}

export function registerConnection(server: PluginServerContext, host: BotsHost, onClear: () => void) {
  const file = join(pluginDataPath(), "enhance-connection.json");
  const probes = new Set<AbortController>();
  let session: Session | undefined;
  let writing = false;
  let stopped = false;

  async function current(): Promise<Connection> {
    try {
      const info = await lstat(file);
      if (!info.isFile()) throw new Error();
      const c = ConnectionSchema.parse(JSON.parse(await readRegularText(file, 16 * 1024) ?? ""));
      if (c.type === "api") {
        endpointUrl(c);
        if (!c.model) throw new Error();
      }
      return c;
    } catch (error) {
      if (missingFile(error)) return FOLLOW;
      throw new Error("Cannot read the saved optimizer connection. Clear it or save a valid connection.");
    }
  }

  async function save(c: Connection, auth?: Credential) {
    if (stopped || writing) throw new Error("Connection settings are unavailable. Try again.");
    writing = true;
    try {
      await ensureRealDirectory(pluginDataPath());
      if (c.type === "follow") await rm(file, { force: true });
      else await atomicWrite(file, JSON.stringify(c));
      session = !stopped && c.type === "api" && c.credential === "session" && auth ? { binding: binding(c), ...auth } : undefined;
    } catch {
      throw new Error("Cannot save the optimizer connection. Check plugin data permissions.");
    } finally {
      writing = false;
    }
  }

  async function cliOptions(c: Exclude<Connection, ApiConnection>, paseo: PaseoApi, template?: ProjectTemplate) {
    let options;
    if (c.type === "cli") {
      options = { provider: c.provider, model: c.model, effort: c.effort };
    } else {
      if (!template) {
        const values = await host.values();
        if (!values) throw new Error("Bot settings are unavailable.");
        template = await templateFor(values, paseo);
      }
      options = { provider: template.provider, model: template.model, effort: template.thinkingOptionId };
    }
    const entry = (await paseo.providers.snapshot().catch(() => { throw new Error("Cannot verify the CLI provider settings."); }))
      .entries.find((item) => item.provider === options.provider);
    if (!entry && c.type === "follow") throw new Error(NO_PROVIDER);
    if (entry?.enabled === false) throw new Error("Prompt Architect provider is disabled.");
    if (entry?.source === "custom") throw new Error("Custom providers cannot run through the isolated CLI.");
    enhanceArgs(options.provider, options.model, options.effort);
    return options;
  }

  // The optimizer always uses the persisted target. Only the settings RPC accepts an unsaved form.
  async function prepare(c: Connection, paseo: PaseoApi, template: ProjectTemplate) {
    if (c.type === "api") {
      if (!c.model) throw new Error("Choose an API model.");
      const key = requireKey(c, credential(c, session));
      return (stdin: string, signal: AbortSignal) => generateApi(c, key, stdin, signal);
    }
    const options = await cliOptions(c, paseo, template);
    return (stdin: string, signal: AbortSignal) => runLocalCli({ ...options, stdin, signal });
  }

  async function probe<T>(run: (signal: AbortSignal) => Promise<T>) {
    if (stopped || probes.size >= 4) throw new Error("Connection testing is unavailable. Try again.");
    const controller = new AbortController();
    probes.add(controller);
    const { signal } = controller;
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("Connection check cancelled or timed out.")), { once: true });
    });
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      return await Promise.race([run(signal), aborted]);
    } finally {
      clearTimeout(timer);
      probes.delete(controller);
    }
  }

  server.handle(connectionRpc, async ({ action, connection, apiKey }, { paseo }) => {
    if (stopped) throw new Error("Prompt Enhancer stopped.");
    if (action === "clear") {
      session = undefined;
      onClear();
      for (const controller of probes) controller.abort();
      await save(FOLLOW);
      return { connection: FOLLOW, configured: false };
    }
    if (action === "save" && !connection) throw new Error("Choose a connection to save.");
    const c = action === "get" || !connection ? await current() : connection;
    const supplied = action === "get" ? undefined : apiKey;
    if (supplied && c.type !== "api") throw new Error("Only a session API connection accepts a key.");
    if (action === "models" && c.type !== "api") throw new Error("Model discovery requires an API connection.");

    async function handle(signal?: AbortSignal) {
      const start = Date.now();
      let info;
      let raw: string | undefined;
      if (c.type === "api") {
        const endpoint = endpointUrl(c);
        const auth = credential(c, session, supplied);
        const key = auth?.key;
        if (key && (c.baseUrl.includes(key) || c.model.includes(key))) throw new Error("Keep the API key separate from the URL and model.");
        info = { connection: c, configured: !!key, source: c.credential, endpoint, model: c.model || undefined };
        if (action === "models" && signal) {
          return { ...info, models: await listModels(c, requireKey(c, auth, true), signal) };
        }
        if (action === "save" || action === "test") {
          if (!c.model) throw new Error("Choose an API model.");
          const secret = requireKey(c, auth);
          if (signal) raw = await generateApi(c, secret, PROBE, signal);
          else await save(c, auth);
        }
      } else {
        const options = await cliOptions(c, paseo);
        const local = await inspectLocalCli(options.provider);
        info = { ...local, connection: c, model: options.model ?? local.model };
        if (signal) {
          checkCancelled(signal);
          raw = await runLocalCli({ ...options, stdin: PROBE, signal });
        } else if (action === "save") await save(c);
      }
      if (signal) {
        checkCancelled(signal);
        let result;
        try { result = EnhanceResultSchema.parse(JSON.parse(raw ?? "")); } catch { /* Never expose the reply. */ }
        if (result?.type !== "ready") throw new Error("The model did not return a valid optimizer result.");
        return { ...info, configured: true, latencyMs: Math.max(0, Date.now() - start) };
      }
      return info;
    }

    if (action === "test" || action === "models") return probe(handle);
    if (action === "get" && c.type !== "api") return handle().catch((error) => ({
      connection: c, configured: false, source: error?.message === NO_PROVIDER ? NO_PROVIDER : undefined,
    }));
    return handle();
  });

  return {
    current, prepare,
    stop() {
      stopped = true;
      session = undefined;
      for (const controller of probes) controller.abort();
    },
  };
}
