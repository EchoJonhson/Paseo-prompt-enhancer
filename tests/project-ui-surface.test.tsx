import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotsSurface } from "../client/BotsSurface";
import { PROJECT_CHAT_METADATA } from "../client/project-bots";
import type { Bot, BotSettingsValues } from "../shared/bot";
import { makeBot } from "./helpers";

const startBotChatMock = vi.hoisted(() => vi.fn().mockResolvedValue("agent-new-1"));
const rpcMocks = vi.hoisted(() => ({
  ensureHome: vi.fn().mockResolvedValue({ root: "/tmp/bots", path: "/tmp/bots/regular-1" }),
  systemPrompt: vi.fn().mockResolvedValue({ systemPrompt: "PROMPT", sections: [] }),
  mount: vi.fn().mockResolvedValue({ tools: { type: "http", url: "http://127.0.0.1/tools", headers: {} }, apps: null }),
  projectOpen: vi.fn().mockResolvedValue({ botId: "proj-bot-1" }),
}));

const settingsValues = vi.hoisted(() => ({
  bots: [] as Bot[],
  history: [],
  groups: [],
} as BotSettingsValues));

const reloadSettings = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const invalidateQueries = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name?: string }) => {
    if (contract?.name === "bots.ensure-home") return rpcMocks.ensureHome;
    if (contract?.name === "bots.system-prompt") return rpcMocks.systemPrompt;
    if (contract?.name === "bots.mount") return rpcMocks.mount;
    if (contract?.name === "bots.project.open") return rpcMocks.projectOpen;
    return vi.fn();
  },
  useSettings: () => ({
    status: "ready",
    values: settingsValues,
    revision: "1",
    saving: false,
    saveError: null,
    save: vi.fn().mockResolvedValue(true),
    reset: vi.fn().mockResolvedValue(true),
    reload: reloadSettings,
  }),
  usePaseo: () => ({}),
  useHosts: () => [],
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  copyText: vi.fn(),
  Icon: "Icon",
  SettingsAction: "SettingsAction",
  SettingsCard: "SettingsCard",
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({
    getQueryData: () => [],
    invalidateQueries,
  }),
}));

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: "web" },
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));

vi.mock("../shared/chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/chat")>();
  return {
    ...actual,
    startBotChat: startBotChatMock,
    syncBotWorkspaceTitle: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("../client/Avatar", () => ({ AvatarTheme: ({ children }: { children: import("react").ReactNode }) => children }));
vi.mock("../client/BotDialogs", () => ({
  AutoRenameDialog: "AutoRenameDialog",
  botMenuEntries: vi.fn(() => []),
  chatMenuEntries: vi.fn(() => []),
  ExportDialog: "ExportDialog",
  NewBotDialog: "NewBotDialog",
  projectBotMenuEntries: vi.fn(() => []),
  RenameDialog: "RenameDialog",
}));
vi.mock("../client/BotSidebar", () => ({ BotSidebar: "BotSidebar" }));
vi.mock("../client/ChatPane", () => ({ ChatPane: "ChatPane" }));
vi.mock("../client/ProjectBotsView", () => ({ ProjectBotsView: "ProjectBotsView" }));
vi.mock("../client/Splash", () => ({ Splash: "Splash" }));
vi.mock("../client/library/LibraryView", () => ({ LibraryView: "LibraryView" }));
vi.mock("../client/panel/BotPanel", () => ({ BotPanel: "BotPanel", botSectionTitle: () => null }));
vi.mock("../client/panel/controls", () => ({ Button: "Button" }));
vi.mock("../client/teams/TeamMap", () => ({ TeamMap: "TeamMap" }));
vi.mock("../client/teams/TeamSheet", () => ({ TeamSheet: "TeamSheet" }));
vi.mock("../client/teams/TeamFileDialog", () => ({ TeamFileDialog: "TeamFileDialog" }));
vi.mock("../client/teams/TeamTabs", () => ({ TeamTabsRow: "TeamTabsRow", TeamTabSwitcher: "TeamTabSwitcher" }));
vi.mock("../client/ui/Columns", () => ({
  ResizeHandle: "ResizeHandle",
  SlideOver: ({ children }: { children: import("react").ReactNode }) => children,
}));
vi.mock("../client/ui/Menu", () => ({
  measureAnchor: vi.fn(),
  MenuProvider: ({ children }: { children: import("react").ReactNode }) => children,
  useMenu: () => ({ open: vi.fn() }),
}));
vi.mock("../client/ui/Tooltip", () => ({ useTooltipTheme: () => {} }));
vi.mock("../client/keyboard", () => ({ homeIndicatorInset: () => 0, useKeyboardHeight: () => 0 }));
vi.mock("../client/web", () => ({
  hasTouchScreen: () => false,
  readWebStorage: () => null,
  writeWebStorage: () => {},
  removeWebStorage: () => {},
  listenWebStorage: () => () => {},
}));
vi.mock("../client/typography", () => ({ ui: (size: number) => size, useTypeScale: () => 0 }));
vi.mock("../client/native", () => ({ confirmDialog: vi.fn(), errorText: String, nativeTokens: () => ({ dark: false, surfaceSidebar: "#f7f7f7" }) }));
vi.mock("../client/useChat", () => ({
  fullTimeline: vi.fn(),
  useChat: () => ({ entries: [], agent: null, loading: false, error: null, hasOlder: false, loadingOlder: false, retrying: false, loadOlder: () => {}, retry: () => {} }),
}));
vi.mock("../client/useChatSeen", () => ({ useChatSeen: () => {} }));
vi.mock("../client/useSurfaceVisibility", () => ({ useSurfaceVisibility: () => ({ ref: { current: null }, visible: true, isVisible: () => true }) }));
vi.mock("../client/data", () => ({
  useBotHost: () => ({ api: { workspaces: {}, agents: {} }, key: "local-host", label: "MacBook", isLocal: true, online: true }),
  useChatInvalidation: () => {},
  useHostResolver: () => () => ({ api: {}, key: "local-host", label: "MacBook", isLocal: true, online: true }),
  useProviders: () => ({ data: [] }),
}));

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

const REGULAR_BOT = makeBot({ id: "regular-1", name: "Helper", cwd: null });
const ENABLED_PROJECT_BOT = makeBot({
  id: "proj-bot-1",
  name: "Prompt Architect · main",
  cwd: "/Users/dev/alpha",
  projectBinding: { projectId: "proj-1", workspaceId: "ws-1", enabled: true },
});
const DISABLED_PROJECT_BOT = makeBot({
  id: "proj-bot-off",
  name: "Prompt Architect · off",
  cwd: "/Users/dev/beta",
  projectBinding: { projectId: "proj-2", workspaceId: "ws-2", enabled: false },
});

let root: ReactTestRenderer | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  settingsValues.bots = [REGULAR_BOT, ENABLED_PROJECT_BOT, DISABLED_PROJECT_BOT];
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
});

function baseProps(overrides: Partial<Parameters<typeof BotsSurface>[0]> = {}): Parameters<typeof BotsSurface>[0] {
  return {
    theme: { colors: COLORS },
    host: { id: "local-host", label: "MacBook" },
    layout: { compact: true, platform: "web" },
    params: {},
    screen: "bots",
    openScreen: vi.fn(),
    ...overrides,
  };
}

describe("BotsSurface project bot integration", () => {
  it("separates regular bots from enabled project bots and hides disabled project bots in BotSidebar", async () => {
    await act(async () => {
      root = create(<BotsSurface {...baseProps()} />);
    });
    const sidebar = root!.root.findByType("BotSidebar" as never);
    expect(sidebar.props.bots.map((b: Bot) => b.id)).toEqual(["regular-1"]);
    expect(sidebar.props.projectBots.map((b: Bot) => b.id)).toEqual(["proj-bot-1"]);
  });

  it("intercepts disabled project bots and blocks rendering ChatPane or BotPanel", async () => {
    await act(async () => {
      root = create(<BotsSurface {...baseProps({ screen: "bot-chat", params: { botId: DISABLED_PROJECT_BOT.id } })} />);
    });
    expect(root!.root.findAllByProps({ testID: "disabled-project-bot-guard" })).toHaveLength(1);
    expect(root!.root.findAllByType("ChatPane" as never)).toHaveLength(0);
    expect(root!.root.findAllByType("BotPanel" as never)).toHaveLength(0);
  });

  it("intercepts bot-settings routes on project bots and shows ProjectBotsView instead of BotPanel", async () => {
    await act(async () => {
      root = create(<BotsSurface {...baseProps({ screen: "bot-settings", params: { botId: ENABLED_PROJECT_BOT.id } })} />);
    });
    expect(root!.root.findAllByType("BotPanel" as never)).toHaveLength(0);
    expect(root!.root.findAllByType("ProjectBotsView" as never)).toHaveLength(1);
  });

  it("opens a workspace project bot via projectOpenRpc, waits for settings reload, then navigates to standard bot-chat", async () => {
    const openScreen = vi.fn();
    const newProjectBot = makeBot({
      id: "proj-bot-fresh",
      name: "Prompt Architect · feat",
      cwd: "/Users/dev/alpha-feat",
      projectBinding: { projectId: "proj-1", workspaceId: "ws-fresh", enabled: true },
    });
    rpcMocks.projectOpen.mockResolvedValueOnce({ botId: newProjectBot.id });
    reloadSettings.mockImplementationOnce(async () => {
      settingsValues.bots = [...settingsValues.bots, newProjectBot];
    });

    await act(async () => {
      root = create(<BotsSurface {...baseProps({ screen: "bot-projects", openScreen })} />);
    });
    const view = root!.root.findByType("ProjectBotsView" as never);
    await act(async () => {
      await view.props.onOpenWorkspace(
        { projectId: "proj-1", name: "Alpha", enabled: true, workspaces: [{ workspaceId: "ws-fresh", name: "feat", directory: "/Users/dev/alpha-feat" }] },
        { workspaceId: "ws-fresh", name: "feat", directory: "/Users/dev/alpha-feat" },
      );
    });
    expect(rpcMocks.projectOpen).toHaveBeenCalledWith({ projectId: "proj-1", workspaceId: "ws-fresh" });
    expect(reloadSettings).toHaveBeenCalled();
    expect(openScreen).toHaveBeenCalledWith(
      expect.objectContaining({
        screenId: "bot-chat",
        params: expect.objectContaining({ botId: "proj-bot-fresh" }),
      }),
    );
  });

  it("passes projectWorkspaceId and team-manager disabled metadata only for project bots when starting a chat", async () => {
    await act(async () => {
      root = create(<BotsSurface {...baseProps({ screen: "bot-chat", params: { botId: ENABLED_PROJECT_BOT.id } })} />);
    });
    const projectPane = root!.root.findByType("ChatPane" as never);
    expect(projectPane.props.projectBot).toBe(true);
    expect(projectPane.props.onOpenBotChat).toBeUndefined();

    await act(async () => {
      await projectPane.props.onStart({ text: "Clarify my API", messageId: "m-1", images: [], attachments: [] });
    });
    expect(rpcMocks.ensureHome).not.toHaveBeenCalled();
    expect(startBotChatMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        bot: ENABLED_PROJECT_BOT,
        projectWorkspaceId: "ws-1",
        metadata: PROJECT_CHAT_METADATA,
        placement: { path: "/Users/dev/alpha", projectRoot: null },
      }),
    );

    // Ordinary bot must NOT pass projectWorkspaceId or project metadata.
    startBotChatMock.mockClear();
    rpcMocks.ensureHome.mockClear();
    await act(async () => {
      root!.update(<BotsSurface {...baseProps({ screen: "bot-chat", params: { botId: REGULAR_BOT.id } })} />);
    });
    const regularPane = root!.root.findByType("ChatPane" as never);
    expect(regularPane.props.projectBot).toBe(false);
    await act(async () => {
      await regularPane.props.onStart({ text: "Hello", messageId: "m-2", images: [], attachments: [] });
    });
    expect(rpcMocks.ensureHome).toHaveBeenCalledWith({ botId: "regular-1" });
    const callInput = startBotChatMock.mock.calls[0]![1];
    expect(callInput.projectWorkspaceId).toBeUndefined();
    expect(callInput.metadata).toBeUndefined();
  });
});
