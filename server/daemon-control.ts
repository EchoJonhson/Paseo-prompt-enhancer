import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { PLUGIN_ID } from "../shared/version";
import { settingsRpc } from "@getpaseo/plugin";
import { botSettings, type BotSettingsValues } from "../shared/bot";
import { createHostClient } from "@getpaseo/client/node";

const execute = promisify(execFile);

type DaemonClient = ReturnType<typeof createHostClient>;

/**
 * The local daemon's listen address, as the CLI resolves it for this plugin's
 * home (sockets included). No private runtime files or credentials are read.
 */
export async function localDaemonListen(): Promise<string> {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const { stdout } = await execute("paseo", ["daemon", "status", "--json", "--home", home], { timeout: 15_000, maxBuffer: 256 * 1024 });
  const status = JSON.parse(stdout) as { listen?: string; connectedDaemon?: string };
  if (!status.listen || status.connectedDaemon !== "reachable") throw new Error("The local Paseo daemon is not reachable.");
  return status.listen;
}

/**
 * Options for the plugin's own daemon connections. A daemon started with
 * PASEO_PASSWORD rejects clients without it (close code 4401), and the plugin
 * runs with the daemon's environment, so pass the same password when it is set.
 */
export function localDaemonClientOptions(clientId: string, env: NodeJS.ProcessEnv = process.env) {
  const password = env.PASEO_PASSWORD;
  return { clientId, ...(password?.trim() ? { password } : {}), connectTimeoutMs: 10_000, reconnect: { enabled: true } };
}

/** Connects a daemon client the same way the scheduler fallback does. */
export async function connectLocalDaemon(clientId: string): Promise<DaemonClient> {
  const listen = await localDaemonListen();
  const client = createHostClient(listen, localDaemonClientOptions(clientId));
  await client.connect();
  return client;
}

/**
 * Daemon operations the plugin SDK doesn't expose on an agent handle: renaming
 * a chat, clearing its "ready to review" attention and deleting an agent. The app
 * does them over its own daemon connection; the plugin gets one lazily, on first
 * use, and keeps it until the plugin stops.
 */
export class DaemonControl {
  private client: Promise<DaemonClient> | null = null;
  private stopped = false;

  constructor(private readonly connect: (clientId: string) => Promise<DaemonClient> = connectLocalDaemon) {}

  private async daemon(): Promise<DaemonClient> {
    if (this.stopped) throw new Error("Prompt Enhancer is stopping.");
    this.client ??= this.connect(`${PLUGIN_ID}-control`).catch((error: unknown) => {
      this.client = null;
      throw error;
    });
    return this.client;
  }

  /** registerSettings exposes reads/subscriptions. Use the same revisioned write RPC as the app. */
  async writeBotSettings(serverId: string, revision: string, values: BotSettingsValues): Promise<"saved" | "conflict"> {
    const client = await this.daemon();
    if ((await client.listHosts()).self.serverId !== serverId) throw new Error("The local Paseo host changed. Reload Prompt Enhancer.");
    const { write } = settingsRpc(botSettings.id);
    const input = write.input.parse({ revision, values: JSON.parse(JSON.stringify(botSettings.schema.parse(values))) });
    const result = write.output.parse(await client.invokePluginRpc(PLUGIN_ID, write.name, input));
    if (result.status === "invalid") throw new Error(result.error);
    return result.status;
  }

  /** Sets a chat's title, as Paseo's own Rename does. */
  async rename(agentId: string, title: string): Promise<void> {
    await (await this.daemon()).updateAgent(agentId, { name: title });
  }

  /** Marks a chat as seen, clearing its "ready to review" dot everywhere. */
  async clearAttention(agentIds: string[]): Promise<void> {
    if (agentIds.length === 0) return;
    await (await this.daemon()).clearAgentAttention(agentIds.length === 1 ? agentIds[0]! : agentIds);
  }

  /** Deletes an agent for good; the plugin SDK's agent handle can only archive. */
  async deleteAgent(agentId: string): Promise<void> {
    await (await this.daemon()).deleteAgent(agentId);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const client = this.client;
    this.client = null;
    await client?.then((daemon) => daemon.close()).catch(() => {});
  }
}
