import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import contribute from "../index.client";
import { ExportDialog, projectBotMenuEntries } from "../client/BotDialogs";
import { listBotChats } from "../client/chat-directory";
import { HandoffCard } from "../client/chat/stream/HandoffCard";
import { ProposalCard } from "../client/chat/stream/ProposalCard";
import {
  isDisabledProjectBot,
  isEnabledProjectBot,
  isProjectBot,
  isProjectBotChatAllowed,
  regularBotsOnly,
  reloadSettingsUntilBot,
} from "../client/project-bots";
import type { BotSettingsState } from "../client/useBotSettings";
import { BOT_LABEL, type Bot } from "../shared/bot";
import { projectOpenRpc, projectStateRpc } from "../shared/project-bots";
import { makeBot } from "./helpers";

const rpcCalls = vi.hoisted(() => ({
  exportBot: vi.fn(),
  handoffStatus: vi.fn(),
  proposalGet: vi.fn(),
}));

const settingsState = vi.hoisted(() => ({
  status: "ready" as const,
  values: { bots: [] as Bot[], history: [] },
  revision: "1",
  saving: false,
  saveError: null,
  save: vi.fn().mockResolvedValue(true),
  reset: vi.fn().mockResolvedValue(true),
  reload: vi.fn().mockResolvedValue(undefined),
}));

const queryData = vi.hoisted(() => ({
  handoff: { status: { state: "finished", reply: "Done", error: null } },
  proposal: {
    proposal: {
      id: "p-1",
      botId: "proj-bot-1",
      kind: "changes" as const,
      status: "pending" as const,
      data: { summary: "Edit bot", changes: [] },
    },
  },
}));

vi.mock("@getpaseo/plugin/client", () => ({
  defineTranslations: (def: { resources: Record<string, unknown> }) => ({
    resources: def.resources,
    message: (key: string) => key,
  }),
  useRpc: (contract: { name?: string }) => {
    if (contract?.name === "bots.export") return rpcCalls.exportBot;
    if (contract?.name === "bots.handoff.status") return rpcCalls.handoffStatus;
    if (contract?.name === "bots.proposals.get") return rpcCalls.proposalGet;
    return vi.fn();
  },
  useSettings: () => settingsState,
  useNewWorkspace: () => null,
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  copyText: vi.fn().mockResolvedValue(undefined),
  Icon: "Icon",
  Markdown: "Markdown",
  Modal: Object.assign(({ children }: { children: import("react").ReactNode }) => children, { Content: "ModalContent" }),
  SettingsAction: "SettingsAction",
  SettingsCard: "SettingsCard",
  SettingsRow: "SettingsRow",
  SettingsSection: "SettingsSection",
  SettingsSwitch: "SettingsSwitch",
  Toggle: "Toggle",
  TextInput: "TextInput",
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const key = options.queryKey[1];
    if (key === "handoff") return { isPending: false, isSuccess: true, isError: false, data: queryData.handoff, refetch: vi.fn() };
    if (key === "proposal") return { isPending: false, isSuccess: true, isError: false, data: queryData.proposal, refetch: vi.fn() };
    return { isPending: false, isSuccess: true, isError: false, data: null, refetch: vi.fn() };
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn() }),
}));

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Animated: { Value: class { interpolate() { return "0deg"; } setValue() {} }, loop: () => ({ start() {}, stop() {} }), timing: () => ({}) },
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
  Easing: { linear: (v: number) => v },
  Platform: { OS: "web" },
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: 1200, height: 800 }),
}));

vi.mock("../client/BotsSurface", () => ({ BotsSurface: "BotsSurface" }));
vi.mock("../client/AutoRenameSettings", () => ({ BotsAutoRenameSettingsScreen: "BotsAutoRenameSettingsScreen" }));
vi.mock("../client/RoutinesScreen", () => ({ RoutinesScreen: "RoutinesScreen" }));
vi.mock("../client/PaseoSidebar", () => ({ PaseoBotsSidebar: "PaseoBotsSidebar" }));
vi.mock("../client/chat/stream/ConnectCard", () => ({ NativeConnectCard: "NativeConnectCard" }));
vi.mock("../client/chat/stream/RoutineRunCard", () => ({ RoutineRunCard: "RoutineRunCard" }));
vi.mock("../client/chat/stream/InteractionCard", () => ({ InteractionCard: "InteractionCard" }));
vi.mock("../client/chat/stream/InteractionRecovery", () => ({ InteractionRecovery: "InteractionRecovery" }));
vi.mock("../client/ui/Tooltip", () => ({ installTooltips: () => () => {}, tooltip: () => ({}) }));
vi.mock("../client/typography", () => ({ code: () => 13, codeLine: () => 18, ui: (size: number) => size, useTypeScale: () => 0 }));
vi.mock("../client/native", () => ({ errorText: String, MONO_FONT: "mono", MONO_PROPS: {}, nativeTokens: () => ({ dark: false, surface3: "#ddd", borderAccent: "#999" }), useHover: () => ({ hovered: false, hoverProps: {} }) }));
vi.mock("../client/panel/controls", () => ({ Alert: "Alert", Button: "Button", FormTextArea: "FormTextArea", SectionLink: "SectionLink", SheetActions: "SheetActions" }));
vi.mock("../client/chat/stream/PlanCard", () => ({ PlanCard: "PlanCard" }));
vi.mock("../client/chat/stream/ui", () => ({ CardButton: "CardButton" }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COLORS = {
  surface0: "#fff",
  surface1: "#f5f5f5",
  surface2: "#eee",
  border: "#ddd",
  foreground: "#111",
  foregroundMuted: "#666",
  accent: "#2563eb",
  accentForeground: "#fff",
  statusSuccess: "#16a34a",
  statusWarning: "#d97706",
  statusDanger: "#dc2626",
};

const ENABLED_PROJECT_BOT = makeBot({
  id: "proj-bot-1",
  name: "Prompt Architect · main",
  cwd: "/Users/dev/alpha",
  projectBinding: { projectId: "proj-1", workspaceId: "ws-1", enabled: true },
});

const DISABLED_PROJECT_BOT = makeBot({
  id: "proj-bot-disabled",
  name: "Prompt Architect · off",
  cwd: "/Users/dev/beta",
  projectBinding: { projectId: "proj-2", workspaceId: "ws-2", enabled: false },
});

let root: ReactTestRenderer | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  settingsState.values = { bots: [makeBot({ id: "regular-1", name: "Regular" }), ENABLED_PROJECT_BOT, DISABLED_PROJECT_BOT], history: [] };
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
});

describe("project bot guards and isolation", () => {
  it("classifies regular, enabled project, and disabled project bots accurately", () => {
    const regular = makeBot({ id: "regular-1" });
    expect(isProjectBot(regular)).toBe(false);
    expect(isProjectBot(ENABLED_PROJECT_BOT)).toBe(true);
    expect(isEnabledProjectBot(ENABLED_PROJECT_BOT)).toBe(true);
    expect(isDisabledProjectBot(ENABLED_PROJECT_BOT)).toBe(false);
    expect(isEnabledProjectBot(DISABLED_PROJECT_BOT)).toBe(false);
    expect(isDisabledProjectBot(DISABLED_PROJECT_BOT)).toBe(true);
    expect(regularBotsOnly([regular, ENABLED_PROJECT_BOT, DISABLED_PROJECT_BOT])).toEqual([regular]);
  });

  it("enforces local-host, enabled, and workspace binding before starting a project bot chat", () => {
    expect(isProjectBotChatAllowed(ENABLED_PROJECT_BOT, true)).toEqual({ ok: true, workspaceId: "ws-1", cwd: "/Users/dev/alpha" });
    expect(isProjectBotChatAllowed(DISABLED_PROJECT_BOT, true)).toEqual({ ok: false, reason: "disabled" });
    expect(isProjectBotChatAllowed(ENABLED_PROJECT_BOT, false)).toEqual({ ok: false, reason: "remote" });
    expect(isProjectBotChatAllowed({ ...ENABLED_PROJECT_BOT, hostId: "remote-1" }, true)).toEqual({ ok: false, reason: "remote" });
    expect(isProjectBotChatAllowed({ ...ENABLED_PROJECT_BOT, cwd: null }, true)).toEqual({ ok: false, reason: "missing-workspace" });
  });

  it("keeps project bot menu restricted to chat/project actions only", () => {
    const entries = projectBotMenuEntries({
      onNewChat: vi.fn(),
      onOpenProjectSettings: vi.fn(),
      onOpenInPaseo: vi.fn(),
      onCopyId: vi.fn(),
    });
    const labels = entries.map((entry) => ("label" in entry ? entry.label : ""));
    expect(labels).toEqual(["New chat", "Prompt Architect settings", "Open in Paseo", "Copy bot ID"]);
    expect(labels).not.toContain("Open bot settings");
    expect(labels).not.toContain("Rename bot");
    expect(labels).not.toContain("Duplicate");
    expect(labels).not.toContain("Save as preset");
    expect(labels).not.toContain("Export");
    expect(labels).not.toContain("Delete bot");
  });

  it("blocks ExportDialog, HandoffCard cross-bot jump, and ProposalCard accept for project bots", async () => {
    await act(async () => {
      root = create(<ExportDialog colors={COLORS} bot={ENABLED_PROJECT_BOT} onClose={vi.fn()} />);
    });
    expect(root!.toJSON()).toBeNull();
    expect(rpcCalls.exportBot).not.toHaveBeenCalled();

    await act(async () => {
      root!.update(
        <HandoffCard
          colors={COLORS}
          compact={false}
          card={{
            requesterBotId: "regular-1",
            requesterAgentId: "a-1",
            targetBotId: ENABLED_PROJECT_BOT.id,
            targetAgentId: "a-2",
            targetName: ENABLED_PROJECT_BOT.name,
            request: "Help",
            createdAt: "2026-10-01T00:00:00Z",
            status: { state: "finished", reply: "Done", error: null },
          }}
          onOpenChat={vi.fn()}
        />,
      );
    });
    expect(root!.root.findAllByType("SettingsAction" as never)).toHaveLength(0);

    await act(async () => {
      root!.update(<ProposalCard colors={COLORS} compact={false} proposalId="p-1" />);
    });
    const planCard = root!.root.findByType("PlanCard" as never);
    // Render the footer to inspect buttons: only Dismiss is rendered, never Apply/Save.
    await act(async () => {
      root!.update(<>{planCard.props.footer}</>);
    });
    const buttons = root!.root.findAllByType("CardButton" as never).map((node) => node.props.label);
    expect(buttons).toEqual(["Dismiss"]);
  });

  it("isolates listBotChats for project bots strictly to their BOT_LABEL and bound workspaceId", async () => {
    const listAgents = vi.fn().mockResolvedValue({
      entries: [
        { agent: { id: "chat-ok", workspaceId: "ws-1", labels: { [BOT_LABEL]: ENABLED_PROJECT_BOT.id }, updatedAt: "2026-10-01T00:00:00Z" } },
        { agent: { id: "chat-other-ws", workspaceId: "ws-other", labels: { [BOT_LABEL]: ENABLED_PROJECT_BOT.id }, updatedAt: "2026-10-01T00:00:00Z" } },
        { agent: { id: "chat-subagent", workspaceId: "ws-1", labels: { [BOT_LABEL]: ENABLED_PROJECT_BOT.id, "paseo.parent-agent-id": "chat-ok" }, updatedAt: "2026-10-01T00:00:00Z" } },
      ],
      pageInfo: { hasMore: false, nextCursor: null },
    });
    const listWorkspaces = vi.fn();
    const api = { agents: { list: listAgents }, workspaces: { list: listWorkspaces } } as never;

    const chats = await listBotChats(api, ENABLED_PROJECT_BOT.id, undefined, "local", { bot: ENABLED_PROJECT_BOT });
    expect(chats.map((chat) => chat.id)).toEqual(["chat-ok"]);
    expect(listWorkspaces).not.toHaveBeenCalled();

    // Disabled project bot returns empty without hitting agents.list.
    listAgents.mockClear();
    const disabledChats = await listBotChats(api, DISABLED_PROJECT_BOT.id, undefined, "local", { bot: DISABLED_PROJECT_BOT });
    expect(disabledChats).toEqual([]);
    expect(listAgents).not.toHaveBeenCalled();
  });

  it("waits for settings.reload() until the opened project bot appears in settings", async () => {
    let calls = 0;
    const latest: { current: BotSettingsState } = {
      current: {
        status: "ready",
        values: { bots: [], history: [] },
        revision: "1",
        saving: false,
        saveError: null,
        save: vi.fn().mockResolvedValue(true),
        reset: vi.fn().mockResolvedValue(true),
        reload: vi.fn(async () => {
          calls += 1;
          if (calls >= 2) {
            latest.current = { ...latest.current, status: "ready", values: { bots: [ENABLED_PROJECT_BOT], history: [] }, revision: "2" };
          }
        }),
      },
    };
    const bot = await reloadSettingsUntilBot(latest, ENABLED_PROJECT_BOT.id, { attempts: 4, delayMs: 5 });
    expect(bot?.id).toBe(ENABLED_PROJECT_BOT.id);
    expect(calls).toBe(2);
  });
});

describe("index.client.tsx workspace Command Center & New Workspace registration", () => {
  it("intercepts disabled projects and opens enabled workspace bots via projectOpenRpc", async () => {
    const commandItems: Array<{ id: string; context: string; onSelect: (ctx: unknown) => Promise<void> | void }> = [];
    const screens: string[] = [];
    const newWorkspaceItems: Array<{ id: string }> = [];

    const client = {
      i18n: null,
      rpc: vi.fn().mockResolvedValue({ scheduler: true }),
      openScreen: vi.fn(),
      addScreen: vi.fn((def: { id: string }) => screens.push(def.id)),
      addSidebarHeaderItem: vi.fn(),
      addSettingsScreen: vi.fn(),
      addCommandCenterItem: vi.fn((def) => commandItems.push(def)),
      addNewWorkspaceItem: vi.fn((def) => newWorkspaceItems.push(def)),
      addSlashCommand: vi.fn(),
      addTimelineTransformer: vi.fn(),
      addTimelineRenderer: vi.fn(),
    };

    contribute(client as never);
    expect(screens).toContain("bot-projects");
    expect(newWorkspaceItems.map((item) => item.id)).toContain("enable-project-architect");

    const openCmd = commandItems.find((item) => item.id === "open-project-architect");
    expect(openCmd?.context).toBe("workspace");

    // Disabled project: intercepted -> opens bot-projects notice=disabled, never calls projectOpenRpc.
    const rpc = vi.fn(async (contract: unknown) => {
      if (contract === projectStateRpc) {
        return {
          template: { soul: "x", provider: "claude", model: null, thinkingOptionId: null, skillIds: [], mcpServerIds: [] },
          projects: [
            { projectId: "proj-off", name: "Off", enabled: false, workspaces: [{ workspaceId: "ws-off", name: "main", directory: "/tmp/off" }] },
            { projectId: "proj-on", name: "On", enabled: true, workspaces: [{ workspaceId: "ws-on", name: "main", directory: "/tmp/on" }] },
          ],
        };
      }
      if (contract === projectOpenRpc) return { botId: "bot-ws-on" };
      return {};
    });
    const openScreen = vi.fn();

    await openCmd!.onSelect({
      context: "workspace",
      workspace: { id: "ws-off", projectId: "proj-off", name: "main", title: "Off main", background: false },
      rpc,
      openScreen,
    });
    expect(rpc).not.toHaveBeenCalledWith(projectOpenRpc, expect.anything());
    expect(openScreen).toHaveBeenCalledWith({
      screenId: "bot-projects",
      params: { projectId: "proj-off", workspaceId: "ws-off", notice: "disabled" },
    });

    // Enabled workspace: calls projectOpenRpc and opens standard bot-chat with projectOpen="1".
    openScreen.mockClear();
    await openCmd!.onSelect({
      context: "workspace",
      workspace: { id: "ws-on", projectId: "proj-on", name: "main", title: "On main", background: false },
      rpc,
      openScreen,
    });
    expect(rpc).toHaveBeenCalledWith(projectOpenRpc, { projectId: "proj-on", workspaceId: "ws-on" });
    expect(openScreen).toHaveBeenCalledWith({
      screenId: "bot-chat",
      params: expect.objectContaining({ botId: "bot-ws-on", title: "On main", projectOpen: "1" }),
    });
  });
});
