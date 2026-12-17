import { homedir } from "node:os";
import { join } from "node:path";
import { PLUGIN_ID, PLUGIN_NAME } from "../shared/version";
import { atomicWrite, ensureRealDirectory } from "./files";

/** This installation owns only its own plugin data. Never adopt another plugin's folders. */
export function pluginDataPath(): string {
  return join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", PLUGIN_ID);
}

/** Paseo uses this folder's name for the managed project. */
export function botsHomePath(): string {
  return join(pluginDataPath(), "shared", PLUGIN_NAME);
}

/**
 * Each bot's own folder: the working folder of its workspace, and where its
 * memory, skills and uploads live so its chats can read and update them.
 */
export function botDataPath(botId: string): string {
  if (!botId || botId === "." || botId === ".." || /[\\/\0]/.test(botId)) throw new Error("Invalid bot ID.");
  return join(botsHomePath(), botId);
}

/**
 * Paseo shows an icon.svg in a project's folder as the project icon. The managed project gets
 * the plugin's sidebar glyph (Lucide's Bot) in white on a tile shaped and coloured like the
 * project icons Paseo draws itself (project-icon-view.tsx: 25% corners, the muted identity
 * blue), so it reads on light and dark themes alike.
 */
const PROJECT_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#5179b0"/><g transform="translate(12.8 12.8) scale(1.6)" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></g></svg>`;

export async function ensureBotsHome() {
  const path = botsHomePath();
  await ensureRealDirectory(pluginDataPath(), path);
  await atomicWrite(join(path, "README.md"), `${PLUGIN_NAME}: one folder per bot, each the working folder of that bot's workspace.\n`);
  await atomicWrite(join(path, "icon.svg"), PROJECT_ICON);
  return { path };
}

export async function ensureBotHome({ botId }: { botId: string }) {
  const { path: root } = await ensureBotsHome();
  const path = botDataPath(botId);
  await ensureRealDirectory(root, path);
  return { root, path };
}
