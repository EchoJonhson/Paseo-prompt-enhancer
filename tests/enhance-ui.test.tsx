import type { PluginComposer, PluginComposerSelector } from "@getpaseo/plugin/client";
import { createContext, useContext } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import contribute from "../index.client";
import { Composer } from "../client/chat/Composer";
import { composerDraftKey } from "../client/chat/composer/logic";
import {
  EnhanceSettingsSection,
  OfficialComposerEnhanceButton,
  OfficialComposerEnhancePill,
} from "../client/enhance/EnhanceUi";
import {
  acceptEnhance,
  buildEnhanceInput,
  cancelEnhance,
  enhanceStore,
  isPromptEnhanceable,
  matchAgentPill,
  registerAgentPill,
  resetEnhanceStoreForTests,
  resolveEnhanceScope,
  restoreView,
  startEnhance,
  syncOfficialTarget,
  undoEnhance,
  type EnhanceRpcRunner,
} from "../client/enhance/store";
import { setPluginClient } from "../client/plugin-client";
import { BOT_LABEL, type Bot } from "../shared/bot";
import { DEFAULT_ENHANCE, cancelEnhanceRpc, enhanceRpc, type EnhanceInput, type EnhanceResult } from "../shared/enhance";
import { projectStateRpc } from "../shared/project-bots";
import { makeBot } from "./helpers";

const harness = vi.hoisted(() => ({
  enhanceMock: vi.fn<(input: EnhanceInput) => Promise<EnhanceResult>>(),
  cancelMock: vi.fn<(input: { requestId: string }) => Promise<{ ok: boolean }>>(),
  projectStateMock: vi.fn(),
  copyTextMock: vi.fn(async (_text: string) => {}),
  toastShow: vi.fn(),
  toastError: vi.fn(),
  settingsValues: {
    bots: [] as Bot[],
    history: [],
    enhance: undefined as undefined | { enabled: boolean; mode: "quick" | "smart" | "deep"; history: boolean; research: boolean },
  },
  composer: null as null | {
    context: "agent" | "draft" | "new-workspace";
    prompt: string;
    attachments: readonly unknown[];
    agent: { provider: string | null; model: string | null; mode: string | null; thinking: string | null; options: Record<string, never>; metadata: Record<string, never> };
    setPrompt: ReturnType<typeof vi.fn>;
    insertText: ReturnType<typeof vi.fn>;
    focus: ReturnType<typeof vi.fn>;
  },
  composersByAgent: new Map<string, unknown>(),
  workspacesById: new Map<string, { id: string; projectId: string; background?: boolean }>(),
  agentsById: new Map<string, { id: string; labels?: Record<string, string> }>(),
  projectQueryData: {
    template: { soul: "x", provider: "codex", model: null, thinkingOptionId: null, skillIds: [], mcpServerIds: [] },
    projects: [
      {
        projectId: "proj-on",
        name: "Alpha",
        enabled: true,
        workspaces: [{ workspaceId: "ws-on", name: "main", directory: "/repo/alpha" }],
      },
      {
        projectId: "proj-off",
        name: "Beta",
        enabled: false,
        workspaces: [{ workspaceId: "ws-off", name: "main", directory: "/repo/beta" }],
      },
    ],
  },
}));

const stableMocks = vi.hoisted(() => ({
  paseo: {},
  save: vi.fn().mockResolvedValue(true),
  reset: vi.fn().mockResolvedValue(true),
  reload: vi.fn().mockResolvedValue(undefined),
  deviceSettings: {
    status: "ready" as const,
    values: { items: {} },
    revision: "1",
    saving: false,
    saveError: null,
    save: vi.fn().mockResolvedValue(true),
    reset: vi.fn().mockResolvedValue(true),
    reload: vi.fn().mockResolvedValue(undefined),
  },
}));

const TestComposerContext = createContext<unknown>(null);

vi.mock("@getpaseo/plugin/client", () => ({
  defineTranslations: (def: { resources: Record<string, unknown> }) => ({
    resources: def.resources,
    message: (key: string) => key,
  }),
  usePaseo: () => stableMocks.paseo,
  useRpc: (contract: unknown) => {
    if (contract === enhanceRpc) return harness.enhanceMock;
    if (contract === cancelEnhanceRpc) return harness.cancelMock;
    if (contract === projectStateRpc) return harness.projectStateMock;
    return vi.fn();
  },
  useSettings: (definition?: { id?: string }) => {
    if (definition?.id !== "bots") return stableMocks.deviceSettings;
    return {
      status: "ready" as const,
      values: harness.settingsValues,
      revision: "1",
      saving: false,
      saveError: null,
      save: stableMocks.save,
      reset: stableMocks.reset,
      reload: stableMocks.reload,
    };
  },
  useComposer: () => useContext(TestComposerContext) ?? harness.composer,
  useComposers: (selector: { agentId?: string }) => {
    if (!selector.agentId) return [];
    const found = harness.composersByAgent.get(selector.agentId);
    if (!found) return [];
    return Array.isArray(found) ? found : [found];
  },
  useWorkspace: (id: string) => harness.workspacesById.get(id) ?? null,
  useAgent: (id: string) => harness.agentsById.get(id) ?? null,
  useNewWorkspace: () => null,
}));

vi.mock("@getpaseo/plugin/client/ui", async () => {
  const React = await import("react");
  return {
    Action: (props: Record<string, unknown>) => React.createElement("Action", props),
    ComposerPill: (props: Record<string, unknown>) => React.createElement("ComposerPill", props),
    copyText: (text: string) => harness.copyTextMock(text),
    Icon: "Icon",
    Modal: Object.assign(
      ({ open, children, ...rest }: { open?: boolean; children?: import("react").ReactNode }) =>
        open ? React.createElement("Modal", { open, ...rest }, children) : null,
      { Content: ({ children }: { children?: import("react").ReactNode }) => React.createElement("ModalContent", null, children) },
    ),
    ScrollView: "ScrollView",
    SettingsAction: "SettingsAction",
    SettingsCard: "SettingsCard",
    SettingsRow: "SettingsRow",
    SettingsSection: "SettingsSection",
    SettingsSelect: "SettingsSelect",
    SettingsSwitch: "SettingsSwitch",
    TextInput: React.forwardRef((props: Record<string, unknown>, _ref) => React.createElement("TextInput", props)),
    Toggle: "Toggle",
    useToast: () => ({ show: harness.toastShow, error: harness.toastError }),
  };
});

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    isPending: false,
    isSuccess: true,
    isError: false,
    data: harness.projectQueryData,
    refetch: vi.fn(),
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn() }),
}));

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  NativeModules: {},
  Platform: { OS: "web", select: (options: Record<string, unknown>) => options.web ?? options.default },
  Pressable: "Pressable",
  Text: "Text",
  TurboModuleRegistry: { get: () => null },
  View: "View",
  useWindowDimensions: () => ({ width: 1000, height: 800 }),
}));

vi.mock("../client/AttachmentPill", () => ({
  AttachmentPill: "AttachmentPill",
  PendingAttachmentPill: "PendingAttachmentPill",
}));
vi.mock("../client/keyboard", () => ({ homeIndicatorInset: () => 0 }));
vi.mock("../client/native", () => ({
  CONTENT_MAX_WIDTH: 768,
  errorText: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  nativeTokens: () => ({ dark: false, surface3: "#ddd", borderAccent: "#999", foregroundExtraMuted: "#666" }),
  placeholderColor: () => "#888",
  useHover: () => ({ hovered: false, hoverProps: {} }),
}));
vi.mock("../client/stop-agent", () => ({ stopAgent: vi.fn() }));
vi.mock("../client/typography", () => ({ content: () => 15, ui: (size: number) => size, useTypeScale: () => 0 }));
vi.mock("../client/ui/Menu", () => ({
  measureAnchor: vi.fn(async () => null),
  useMenu: () => ({ open: vi.fn() }),
}));
vi.mock("../client/ui/Tooltip", () => ({ installTooltips: () => () => {}, tooltip: () => ({}) }));
vi.mock("../client/web", () => ({
  createTextMeasurer: () => ({ measure: () => 36, dispose: () => {} }),
  decodeUtf8: () => "",
  domNode: () => null,
  focusWithRetries: vi.fn(),
  listenForFileDrop: () => () => {},
  listenForImagePaste: () => () => {},
  observeWidth: () => () => {},
  pickFileHandles: vi.fn(async () => []),
  readWebStorage: () => null,
  surfaceIsVisible: () => true,
}));
vi.mock("../client/BotsSurface", () => ({ BotsSurface: "BotsSurface" }));
vi.mock("../client/AutoRenameSettings", () => ({ BotsAutoRenameSettingsScreen: "BotsAutoRenameSettingsScreen" }));
vi.mock("../client/RoutinesScreen", () => ({ RoutinesScreen: "RoutinesScreen" }));
vi.mock("../client/PaseoSidebar", () => ({ PaseoBotsSidebar: "PaseoBotsSidebar" }));
vi.mock("../client/chat/stream/ConnectCard", () => ({ NativeConnectCard: "NativeConnectCard" }));
vi.mock("../client/chat/stream/ProposalCard", () => ({ ProposalCard: "ProposalCard" }));
vi.mock("../client/chat/stream/RoutineRunCard", () => ({ RoutineRunCard: "RoutineRunCard" }));
vi.mock("../client/chat/stream/InteractionCard", () => ({ InteractionCard: "InteractionCard" }));
vi.mock("../client/chat/stream/InteractionRecovery", () => ({ InteractionRecovery: "InteractionRecovery" }));
vi.mock("../client/chat/stream/HandoffCard", () => ({ HandoffCard: "HandoffCard" }));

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

const THEME = { colors: COLORS };
const HOST = { id: "host-1", label: "Local" };
const LAYOUT_DESKTOP = { compact: false, platform: "web" as const };
const LAYOUT_COMPACT = { compact: true, platform: "ios" as const };

function makeMockComposer(context: "agent" | "draft" | "new-workspace", initialPrompt: string) {
  const obj = {
    context,
    prompt: initialPrompt,
    attachments: [] as readonly unknown[],
    agent: { provider: "codex", model: null, mode: null, thinking: null, options: {}, metadata: {} },
    setPrompt: vi.fn((text: string) => { obj.prompt = text; }),
    insertText: vi.fn(),
    focus: vi.fn(async () => {}),
  };
  return obj;
}

let root: ReactTestRenderer | undefined;
let seq = 0;

beforeEach(() => {
  vi.clearAllMocks();
  resetEnhanceStoreForTests();
  seq += 1;
  stableMocks.paseo = {};
  stableMocks.deviceSettings = {
    ...stableMocks.deviceSettings,
    revision: String(seq),
    values: { items: {} },
  };
  harness.settingsValues = { bots: [], history: [], enhance: undefined };
  harness.composersByAgent.clear();
  harness.workspacesById.clear();
  harness.agentsById.clear();
  harness.workspacesById.set("ws-on", { id: "ws-on", projectId: "proj-on", background: false });
  harness.workspacesById.set("ws-off", { id: "ws-off", projectId: "proj-off", background: false });
  harness.projectStateMock.mockResolvedValue(harness.projectQueryData);
  harness.cancelMock.mockResolvedValue({ ok: true });
  setPluginClient({
    composers: (selector: { agentId?: string }) => {
      if (!selector.agentId) return [];
      const found = harness.composersByAgent.get(selector.agentId);
      if (!found) return [];
      return Array.isArray(found) ? found : [found];
    },
  } as never);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
});

function findButtonByLabel(renderer: ReactTestRenderer, label: string) {
  return renderer.root.findAllByType("Pressable" as never).find((node) => node.props.accessibilityLabel === label);
}

describe("shared enhance core (store, scope trust, guards)", () => {
  it("matches split-pane agent pills strictly by Object.is identity and never guesses on draft/ambiguous", () => {
    const composerA = makeMockComposer("agent", "prompt A");
    const composerB = makeMockComposer("agent", "prompt B");
    const draftComposer = makeMockComposer("draft", "draft prompt");
    const unregA = registerAgentPill({ hostId: "h1", agentId: "a1", workspaceId: "ws-on", isProjectBot: false, openPopover: vi.fn() });
    const unregB = registerAgentPill({ hostId: "h1", agentId: "a2", workspaceId: "ws-off", isProjectBot: false, openPopover: vi.fn() });
    const resolve = (sel: PluginComposerSelector): readonly PluginComposer[] =>
      "agentId" in sel
        ? sel.agentId === "a1"
          ? [composerA as unknown as PluginComposer]
          : sel.agentId === "a2"
            ? [composerB as unknown as PluginComposer]
            : []
        : [];

    expect(matchAgentPill("h1", composerA as never, resolve)?.agentId).toBe("a1");
    expect(matchAgentPill("h1", composerB as never, resolve)?.agentId).toBe("a2");
    expect(matchAgentPill("h1", draftComposer as never, resolve)).toBeNull();
    // Ambiguous (same composer returned for two pills) must return null, never guess.
    expect(matchAgentPill("h1", composerA as never, () => [composerA as never])).toBeNull();

    unregA();
    unregB();
  });

  it("resolves trusted vs untrusted scopes and strips project fields when untrusted", () => {
    const trustedOfficial = resolveEnhanceScope({
      workspaceId: "ws-on",
      agentId: "a1",
      expectedProjectId: "proj-on",
      background: false,
      projectState: harness.projectQueryData,
    });
    expect(trustedOfficial).toEqual({
      trusted: true,
      projectId: "proj-on",
      workspaceId: "ws-on",
      agentId: "a1",
      projectName: "Alpha",
    });

    const disabledOfficial = resolveEnhanceScope({
      workspaceId: "ws-off",
      agentId: "a2",
      expectedProjectId: "proj-off",
      background: false,
      projectState: harness.projectQueryData,
    });
    expect(disabledOfficial).toEqual({ trusted: false, reason: "project-disabled", projectName: "Beta" });

    const mismatched = resolveEnhanceScope({
      workspaceId: "ws-on",
      agentId: "a1",
      expectedProjectId: "proj-other",
      background: false,
      projectState: harness.projectQueryData,
    });
    expect(mismatched).toEqual({ trusted: false, reason: "unreliable-mapping" });

    expect(resolveEnhanceScope({ isLocalHost: false, workspaceId: "ws-on", agentId: "a1", projectState: harness.projectQueryData }))
      .toEqual({ trusted: false, reason: "remote-host" });

    const quickInput = buildEnhanceInput({
      requestId: "11111111-1111-4111-8111-111111111111",
      mode: "deep",
      prompt: "fix login",
      scope: disabledOfficial,
      turns: [],
      settings: DEFAULT_ENHANCE,
    });
    expect(quickInput).toEqual({
      requestId: "11111111-1111-4111-8111-111111111111",
      mode: "quick",
      prompt: "fix login",
      turns: [],
      history: false,
      research: false,
    });
    expect(quickInput.projectId).toBeUndefined();
    expect(quickInput.workspaceId).toBeUndefined();
    expect(quickInput.agentId).toBeUndefined();
  });

  it("drops stale responses after cancel, re-confirms overwrite after a second draft edit, blocks invalidated targets, and supports undo", async () => {
    let resolveFirst!: (value: EnhanceResult) => void;
    const runner: EnhanceRpcRunner = {
      enhance: vi.fn(() => new Promise<EnhanceResult>((resolve) => { resolveFirst = resolve; })),
      cancel: vi.fn(async () => ({ ok: true })),
    };
    const scope = { trusted: true, projectId: "proj-on", workspaceId: "ws-on", agentId: "a1", projectName: "Alpha" };

    const firstPromise = startEnhance({ targetKey: "k1", prompt: "draft v1", scope, settings: DEFAULT_ENHANCE, runner });
    const firstId = enhanceStore.get("k1").requestId!;
    expect(firstId).toMatch(/^[0-9a-f-]{36}$/);

    cancelEnhance("k1", runner);
    expect(runner.cancel).toHaveBeenCalledWith({ requestId: firstId });

    resolveFirst({ type: "ready", prompt: "stale result" });
    await firstPromise;
    expect(enhanceStore.get("k1").previewText).toBe("");

    // Second run succeeds with new UUID.
    (runner.enhance as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ type: "ready", prompt: "enhanced v1" });
    await startEnhance({ targetKey: "k1", prompt: "draft v1", scope, settings: DEFAULT_ENHANCE, runner });
    const secondCall = (runner.enhance as ReturnType<typeof vi.fn>).mock.calls[1]![0] as EnhanceInput;
    expect(secondCall.requestId).not.toBe(firstId);
    expect(enhanceStore.get("k1").status).toBe("preview");

    // Invalidated target MUST refuse both accept and undo writes.
    let liveText = "draft v1";
    let valid = false;
    const applySpy = vi.fn((next: string) => { liveText = next; });
    const adapter = {
      isValid: () => valid,
      readPrompt: () => liveText,
      applyPrompt: applySpy,
    };
    expect(await acceptEnhance("k1", adapter)).toEqual({ status: "invalid" });
    expect(applySpy).not.toHaveBeenCalled();

    // Valid target + user edits draft -> requires confirm.
    valid = true;
    liveText = "user edit 1";
    expect(await acceptEnhance("k1", adapter)).toEqual({ status: "needs-confirm" });
    expect(applySpy).not.toHaveBeenCalled();

    // User edits draft AGAIN before clicking "Replace anyway" -> MUST re-confirm, never silently overwrite!
    liveText = "user edit 2";
    expect(await acceptEnhance("k1", adapter, true)).toEqual({ status: "needs-confirm" });
    expect(applySpy).not.toHaveBeenCalled();

    // Confirming against unchanged "user edit 2" applies cleanly.
    expect(await acceptEnhance("k1", adapter, true)).toEqual({ status: "applied" });
    expect(liveText).toBe("enhanced v1");

    // Invalidated target refuses undo too.
    valid = false;
    expect(await undoEnhance("k1", adapter)).toBe("invalid");
    expect(liveText).toBe("enhanced v1");

    // Valid target restores previous text on undo.
    valid = true;
    expect(await undoEnhance("k1", adapter)).toBe("restored");
    expect(liveText).toBe("user edit 2");

    // Helper invariants: restoreView & isPromptEnhanceable.
    expect(restoreView({ previewText: "p", questions: [] })).toBe("preview");
    expect(restoreView({ previewText: "", questions: [{ title: "q", multiple: false, options: [] }] })).toBe("clarification");
    expect(restoreView({ previewText: "", questions: [] })).toBe("idle");
    expect(isPromptEnhanceable("   ")).toBe(false);
    expect(isPromptEnhanceable("a".repeat(16_001))).toBe(false);
    expect(isPromptEnhanceable("valid")).toBe(true);
  });

  it("enforces unique composer in syncOfficialTarget: keeps token on same-target typing, invalidates on 1->multi/replace", () => {
    const c1 = makeMockComposer("agent", "hello");
    const t1 = syncOfficialTarget("k-sync", [c1 as unknown as PluginComposer]);
    expect(t1.composer).toBe(c1);
    expect(t1.token).toBeTruthy();

    // Normal typing in Paseo creates a new toPluginComposer wrapper with changed prompt -> MUST preserve token!
    const c1Typed = makeMockComposer("agent", "hello world");
    const tTyped = syncOfficialTarget("k-sync", [c1Typed as unknown as PluginComposer]);
    expect(tTyped.composer).toBe(c1Typed);
    expect(tTyped.token).toBe(t1.token);

    // Transition 1 -> multiple invalidates composer & token.
    const c2 = makeMockComposer("agent", "other");
    const tMulti = syncOfficialTarget("k-sync", [c1Typed as unknown as PluginComposer, c2 as unknown as PluginComposer]);
    expect(tMulti).toEqual({ composer: null, token: null });

    // Returning from multiple -> 1 mints a NEW token so old previews/undo cannot write to c2!
    const tAfterMulti = syncOfficialTarget("k-sync", [c2 as unknown as PluginComposer]);
    expect(tAfterMulti.composer).toBe(c2);
    expect(tAfterMulti.token).not.toBe(t1.token);

    // Direct swap to a different instance with identical state also mints a NEW token.
    const c3Clone = makeMockComposer("agent", "other");
    const tSwapped = syncOfficialTarget("k-sync", [c3Clone as unknown as PluginComposer]);
    expect(tSwapped.token).not.toBe(tAfterMulti.token);
  });
});

describe("official Composer adapter (◇ toolbar + pill identity + popover + fallback modal + dual mount)", () => {
  it("registers addComposerItem and addComposerPillItem in index.client.tsx", () => {
    const composerItems: string[] = [];
    const pillItems: string[] = [];
    const client = {
      i18n: null,
      rpc: vi.fn().mockResolvedValue({}),
      openScreen: vi.fn(),
      addScreen: vi.fn(),
      addSidebarHeaderItem: vi.fn(),
      addSettingsScreen: vi.fn(),
      addCommandCenterItem: vi.fn(),
      addNewWorkspaceItem: vi.fn(),
      addComposerItem: vi.fn((def: { id: string }) => composerItems.push(def.id)),
      addComposerPillItem: vi.fn((def: { id: string }) => pillItems.push(def.id)),
      addSlashCommand: vi.fn(),
      addTimelineTransformer: vi.fn(),
      addTimelineRenderer: vi.fn(),
    };
    contribute(client as never);
    expect(composerItems).toContain("prompt-enhancer");
    expect(pillItems).toContain("prompt-enhancer");
  });

  it("uses pill top-anchored popover for verified agent composer, accepts without sending, and offers pill Undo", async () => {
    const agentComposer = makeMockComposer("agent", "make a dashboard");
    harness.composer = agentComposer;
    harness.composersByAgent.set("agent-1", agentComposer);
    harness.enhanceMock.mockResolvedValueOnce({ type: "ready", prompt: "Build a responsive metrics dashboard with filters." });

    let PopoverComponent: import("react").ComponentType<Record<string, unknown>> | null = null;
    const openPopover = vi.fn((Comp) => { PopoverComponent = Comp; });
    const closePopover = vi.fn(() => { PopoverComponent = null; });

    await act(async () => {
      root = create(
        <>
          <OfficialComposerEnhancePill
            theme={THEME}
            host={HOST}
            layout={LAYOUT_DESKTOP}
            workspaceId="ws-on"
            agentId="agent-1"
            openScreen={vi.fn()}
            openPopover={openPopover}
          />
          <OfficialComposerEnhanceButton theme={THEME} host={HOST} layout={LAYOUT_DESKTOP} />
        </>,
      );
    });

    const action = root!.root.findByType("Action" as never);
    expect(action.props.icon).toBe("Diamond");
    await act(async () => { await action.props.onPress(); });

    expect(openPopover).toHaveBeenCalledTimes(1);
    expect(harness.enhanceMock).toHaveBeenCalledWith(expect.objectContaining({
      mode: "smart",
      prompt: "make a dashboard",
      agentId: "agent-1",
      workspaceId: "ws-on",
      projectId: "proj-on",
      turns: [],
    }));

    // Render the opened top popover and accept the preview.
    const Pop = PopoverComponent!;
    await act(async () => {
      root!.update(
        <>
          <OfficialComposerEnhancePill
            theme={THEME}
            host={HOST}
            layout={LAYOUT_DESKTOP}
            workspaceId="ws-on"
            agentId="agent-1"
            openScreen={vi.fn()}
            openPopover={openPopover}
          />
          <Pop theme={THEME} host={HOST} layout={LAYOUT_DESKTOP} workspaceId="ws-on" agentId="agent-1" close={closePopover} openScreen={vi.fn()} />
        </>,
      );
    });

    const acceptBtn = findButtonByLabel(root!, "Accept");
    expect(acceptBtn).toBeTruthy();
    await act(async () => { await acceptBtn!.props.onPress(); });

    expect(agentComposer.setPrompt).toHaveBeenCalledWith("Build a responsive metrics dashboard with filters.");
    expect(agentComposer.focus).toHaveBeenCalled();

    // Undo pill appears and restores original text.
    const pills = root!.root.findAllByType("ComposerPill" as never);
    const undoPill = pills.find((node) => node.props.label === "Undo enhance");
    expect(undoPill).toBeTruthy();
    await act(async () => { await undoPill!.props.onPress(); });
    expect(agentComposer.setPrompt).toHaveBeenLastCalledWith("make a dashboard");
  });

  it("warns on untrusted draft composer, requires explicit text-only Quick run, and renders single Modal under dual mount", async () => {
    const draftComposer = makeMockComposer("draft", "write release notes");
    harness.composer = draftComposer;
    harness.enhanceMock.mockResolvedValueOnce({ type: "draft", prompt: "Draft release notes for v1.0." });

    // Dual-mount simulation (toolbar + overflow sheet both mounted simultaneously).
    await act(async () => {
      root = create(
        <>
          <OfficialComposerEnhanceButton theme={THEME} host={HOST} layout={LAYOUT_COMPACT} />
          <OfficialComposerEnhanceButton theme={THEME} host={HOST} layout={LAYOUT_COMPACT} />
        </>,
      );
    });

    const actions = root!.root.findAllByType("Action" as never);
    expect(actions).toHaveLength(2);
    await act(async () => { await actions[0]!.props.onPress(); });

    // Only ONE fallback Modal should mount, and NO RPC auto-fired before explicit Quick opt-in.
    expect(root!.root.findAllByType("Modal" as never)).toHaveLength(1);
    expect(harness.enhanceMock).not.toHaveBeenCalled();

    const smartBtn = findButtonByLabel(root!, "Smart");
    const deepBtn = findButtonByLabel(root!, "Deep");
    expect(smartBtn?.props.disabled).toBe(true);
    expect(deepBtn?.props.disabled).toBe(true);

    const explicitQuick = findButtonByLabel(root!, "Run text-only Quick enhance");
    expect(explicitQuick).toBeTruthy();
    await act(async () => { await explicitQuick!.props.onPress(); });

    expect(harness.enhanceMock).toHaveBeenCalledTimes(1);
    const call = harness.enhanceMock.mock.calls[0]![0];
    expect(call.mode).toBe("quick");
    expect(call.projectId).toBeUndefined();
    expect(call.workspaceId).toBeUndefined();
    expect(call.agentId).toBeUndefined();
    expect(call.history).toBe(false);
    expect(call.research).toBe(false);
  });

  it("isolates two official drafts with identical text (no shared preview/undo/overwrite) and disposes on unmount", async () => {
    const draftA = makeMockComposer("draft", "same prompt");
    const draftB = makeMockComposer("draft", "same prompt");
    const renderPair = (mountedA: boolean) => (
      <>
        {mountedA ? (
          <TestComposerContext.Provider value={draftA}>
            <OfficialComposerEnhanceButton theme={THEME} host={HOST} layout={LAYOUT_DESKTOP} />
          </TestComposerContext.Provider>
        ) : null}
        <TestComposerContext.Provider value={draftB}>
          <OfficialComposerEnhanceButton theme={THEME} host={HOST} layout={LAYOUT_DESKTOP} />
        </TestComposerContext.Provider>
      </>
    );

    await act(async () => { root = create(renderPair(true)); });
    const actions = root!.root.findAllByType("Action" as never);
    expect(actions).toHaveLength(2);

    // Trigger enhance on Draft A only -> only Draft A opens Modal, Draft B has zero Modal/undo/overwrite.
    harness.enhanceMock.mockResolvedValueOnce({ type: "ready", prompt: "enhanced for A only" });
    await act(async () => { await actions[0]!.props.onPress(); });
    expect(root!.root.findAllByType("Modal" as never)).toHaveLength(1);
    await act(async () => { await findButtonByLabel(root!, "Run text-only Quick enhance")!.props.onPress(); });
    await act(async () => { await findButtonByLabel(root!, "Accept")!.props.onPress(); });

    expect(draftA.setPrompt).toHaveBeenCalledWith("enhanced for A only");
    expect(draftB.setPrompt).not.toHaveBeenCalled();

    // Draft A shows Undo Action, Draft B does NOT.
    const actionsAfterAccept = root!.root.findAllByType("Action" as never);
    expect(actionsAfterAccept.filter((n) => n.props.icon === "Undo2")).toHaveLength(1);

    // Start in-flight request on Draft A then unmount Draft A -> cancels & disposes cleanly without touching Draft B.
    let resolvePending!: (value: EnhanceResult) => void;
    harness.enhanceMock.mockImplementationOnce(() => new Promise<EnhanceResult>((resolve) => { resolvePending = resolve; }));
    await act(async () => { await actionsAfterAccept[0]!.props.onPress(); });
    await act(async () => { await findButtonByLabel(root!, "Run text-only Quick enhance")!.props.onPress(); });
    await act(async () => { root!.update(renderPair(false)); });
    expect(harness.cancelMock).toHaveBeenCalledTimes(1);
    resolvePending({ type: "ready", prompt: "late result for unmounted A" });
    await act(async () => {});
    expect(draftB.setPrompt).not.toHaveBeenCalled();
  });

  it("allows native agent pill to directly start full mode even when toolbar Object.is identity fails", async () => {
    const pillComposer = makeMockComposer("agent", "optimize query");
    const clonedToolbarComposer = makeMockComposer("agent", "optimize query");
    harness.composer = clonedToolbarComposer;
    harness.composersByAgent.set("agent-1", pillComposer);
    harness.enhanceMock.mockResolvedValueOnce({ type: "ready", prompt: "Optimize SQL query with covering index." });

    let PopoverComp: import("react").ComponentType<Record<string, unknown>> | null = null;
    const openPopover = vi.fn((Comp) => { PopoverComp = Comp; });

    await act(async () => {
      root = create(
        <>
          <OfficialComposerEnhancePill
            theme={THEME}
            host={HOST}
            layout={LAYOUT_DESKTOP}
            workspaceId="ws-on"
            agentId="agent-1"
            openScreen={vi.fn()}
            openPopover={openPopover}
          />
          <OfficialComposerEnhanceButton theme={THEME} host={HOST} layout={LAYOUT_DESKTOP} />
        </>,
      );
    });

    // Toolbar ◇ cannot verify identity due to cloned composer -> warns and points to pill above composer.
    const toolbarAction = root!.root.findByType("Action" as never);
    await act(async () => { await toolbarAction.props.onPress(); });
    expect(harness.enhanceMock).not.toHaveBeenCalled();
    expect(root!.root.findByProps({ testID: "enhance-scope-banner" })).toBeTruthy();

    // Native agent pill directly launches full smart mode with verified project/workspace/agent IDs!
    const agentPill = root!.root.findByType("ComposerPill" as never);
    expect(agentPill.props.icon).toBe("Diamond");
    await act(async () => { await agentPill.props.onPress(); });

    expect(openPopover).toHaveBeenCalledTimes(1);
    expect(PopoverComp).toBeTruthy();
    expect(harness.enhanceMock).toHaveBeenCalledWith(expect.objectContaining({
      mode: "smart",
      prompt: "optimize query",
      agentId: "agent-1",
      workspaceId: "ws-on",
      projectId: "proj-on",
    }));
  });

  it("blocks stale preview accept and undo when official agent composers become multiple or replaced, while keeping normal same-target typing working", async () => {
    const c1 = makeMockComposer("agent", "hello");
    const c2 = makeMockComposer("agent", "hello");
    harness.composersByAgent.set("agent-1", [c1]);
    harness.enhanceMock.mockResolvedValueOnce({ type: "ready", prompt: "enhanced hello" });

    let PopoverComp: import("react").ComponentType<Record<string, unknown>> | null = null;
    const openPopover = vi.fn((Comp) => { PopoverComp = Comp; });
    const closePopover = vi.fn(() => { PopoverComp = null; });

    const renderPillAndPop = () => (
      <>
        <OfficialComposerEnhancePill
          theme={THEME}
          host={HOST}
          layout={LAYOUT_DESKTOP}
          workspaceId="ws-on"
          agentId="agent-1"
          openScreen={vi.fn()}
          openPopover={openPopover}
        />
        {PopoverComp ? (
          <PopoverComp theme={THEME} host={HOST} layout={LAYOUT_DESKTOP} workspaceId="ws-on" agentId="agent-1" close={closePopover} openScreen={vi.fn()} />
        ) : null}
      </>
    );

    await act(async () => { root = create(renderPillAndPop()); });
    await act(async () => { await root!.root.findByType("ComposerPill" as never).props.onPress(); });
    await act(async () => { root!.update(renderPillAndPop()); });

    // 1 -> multiple -> replaced with c2: clicking Accept MUST NOT write to c1 or c2!
    harness.composersByAgent.set("agent-1", [c1, c2]);
    await act(async () => { root!.update(renderPillAndPop()); });
    harness.composersByAgent.set("agent-1", [c2]);
    await act(async () => { root!.update(renderPillAndPop()); });

    await act(async () => { await findButtonByLabel(root!, "Accept")!.props.onPress(); });
    expect(c1.setPrompt).not.toHaveBeenCalled();
    expect(c2.setPrompt).not.toHaveBeenCalled();
    expect(harness.toastError).toHaveBeenCalled();

    // Starting fresh on unique c2, typing normally on same target (new wrapper with changed prompt) MUST still work!
    const c2Typed = makeMockComposer("agent", "hello edited");
    harness.enhanceMock.mockResolvedValueOnce({ type: "ready", prompt: "enhanced for c2" });
    await act(async () => { await root!.root.findByType("ComposerPill" as never).props.onPress(); });
    harness.composersByAgent.set("agent-1", [c2Typed]);
    await act(async () => { root!.update(renderPillAndPop()); });

    // First Accept detects user typing -> overwrite confirm -> confirm writes to c2Typed!
    await act(async () => { await findButtonByLabel(root!, "Accept")!.props.onPress(); });
    expect(root!.root.findByProps({ testID: "enhance-overwrite-warning" })).toBeTruthy();
    await act(async () => { await findButtonByLabel(root!, "Replace anyway")!.props.onPress(); });
    expect(c2Typed.setPrompt).toHaveBeenCalledWith("enhanced for c2");

    // After Accept, simulate Paseo producing new wrapper with enhanced text -> Undo pill shows.
    const c2After = makeMockComposer("agent", "enhanced for c2");
    harness.composersByAgent.set("agent-1", [c2After]);
    await act(async () => { root!.update(renderPillAndPop()); });
    expect(root!.root.findAllByType("ComposerPill" as never).some((n) => n.props.label === "Undo enhance")).toBe(true);

    // Replace with another composer instance carrying same text -> Undo pill disappears & undo refuses write!
    const c3Other = makeMockComposer("agent", "enhanced for c2");
    harness.composersByAgent.set("agent-1", [c3Other]);
    await act(async () => { root!.update(renderPillAndPop()); });
    expect(root!.root.findAllByType("ComposerPill" as never).some((n) => n.props.label === "Undo enhance")).toBe(false);
    expect(c3Other.setPrompt).not.toHaveBeenCalled();
  });

  it("hides ◇ and pill for Prompt Architect project bot chats", async () => {
    const projBot = makeBot({ id: "proj-bot-1", projectBinding: { projectId: "proj-on", workspaceId: "ws-on", enabled: true } });
    harness.settingsValues.bots = [projBot];
    harness.agentsById.set("agent-proj", { id: "agent-proj", labels: { [BOT_LABEL]: projBot.id } });
    const comp = makeMockComposer("agent", "hello");
    harness.composer = comp;
    harness.composersByAgent.set("agent-proj", comp);

    await act(async () => {
      root = create(
        <>
          <OfficialComposerEnhancePill
            theme={THEME}
            host={HOST}
            layout={LAYOUT_DESKTOP}
            workspaceId="ws-on"
            agentId="agent-proj"
            openScreen={vi.fn()}
            openPopover={vi.fn()}
          />
          <OfficialComposerEnhanceButton theme={THEME} host={HOST} layout={LAYOUT_DESKTOP} />
        </>,
      );
    });
    expect(root!.root.findAllByType("Action" as never)).toHaveLength(0);
    expect(root!.root.findAllByType("ComposerPill" as never)).toHaveLength(0);
  });
});

describe("Bots Composer adapter (clarification, IME, deep discussion -> preview, attachments, settings)", () => {
  function makeHost(sendMock = vi.fn(async () => {})) {
    return {
      key: `host-${seq}`,
      id: `host-${seq}`,
      label: "Local",
      isLocal: true,
      online: true,
      api: {
        agents: {
          ref: () => ({ send: sendMock, commands: async () => ({ commands: [], error: null }) }),
        },
      },
    } as never;
  }

  it("runs clarification -> deep discussion modal -> returns to preview -> edits, copies, refines, accepts without sending, preserves attachments", async () => {
    const sendMock = vi.fn(async () => {});
    const onStart = vi.fn(async () => {});
    const bot = makeBot({ id: `bot-${seq}`, name: "Helper" });
    const agent = { id: `agent-${seq}`, workspaceId: "ws-on", status: "idle", pendingPermissions: [] } as never;

    await act(async () => {
      root = create(
        <Composer
          colors={COLORS}
          bot={bot}
          host={makeHost(sendMock)}
          agentId={`agent-${seq}`}
          running={false}
          layout={LAYOUT_DESKTOP}
          keyboardOpen={false}
          agent={agent}
          onStart={onStart}
        />,
      );
    });

    // Type initial prompt in Bots composer.
    const composerInput = root!.root.findByType("TextInput" as never);
    await act(async () => { composerInput.props.onChangeText("build auth"); });

    // Round 1: returns clarification.
    harness.enhanceMock.mockResolvedValueOnce({
      type: "clarification",
      questions: [{ title: "Auth method?", multiple: false, options: ["OAuth", "Passkey"] }],
    });
    const enhanceBtn = root!.root.findByProps({ testID: "bots-enhance-button" });
    await act(async () => { await enhanceBtn.props.onPress(); });
    expect(harness.enhanceMock).toHaveBeenCalledTimes(1);

    // Select option + test IME guard on custom input (Enter while composing must NOT submit).
    const clarifyInput = root!.root.findAllByType("TextInput" as never).find((node) => node.props.accessibilityLabel === "Auth method?");
    expect(clarifyInput).toBeTruthy();
    await act(async () => { clarifyInput!.props.onChangeText("JWT"); });
    await act(async () => {
      clarifyInput!.props.onKeyPress({ nativeEvent: { key: "Enter", isComposing: true }, preventDefault: vi.fn() });
    });
    expect(harness.enhanceMock).toHaveBeenCalledTimes(1);

    // Round 2: submits answer -> backend escalates to deep discussion.
    harness.enhanceMock.mockResolvedValueOnce({ type: "deep", reason: "Complex security boundaries require discussion." });
    const submitClarify = findButtonByLabel(root!, "Submit");
    await act(async () => { await submitClarify!.props.onPress(); });
    expect(harness.enhanceMock).toHaveBeenCalledTimes(2);
    expect(harness.enhanceMock.mock.calls[1]![0].turns).toEqual([{ question: "Auth method?", answer: "JWT" }]);
    expect(root!.root.findByProps({ testID: "enhance-deep-modal" })).toBeTruthy();

    // Round 3 inside independent Deep Discussion Modal -> returns ready prompt straight to preview!
    harness.enhanceMock.mockResolvedValueOnce({ type: "ready", prompt: "Implement JWT auth with rotating refresh tokens." });
    const deepInput = root!.root.findAllByType("TextInput" as never).find((node) => node.props.accessibilityLabel === "Deep prompt discussion");
    await act(async () => { deepInput!.props.onChangeText("Need refresh token rotation"); });
    const sendTurnBtn = findButtonByLabel(root!, "Send turn");
    await act(async () => { await sendTurnBtn!.props.onPress(); });

    expect(harness.enhanceMock).toHaveBeenCalledTimes(3);
    expect(harness.enhanceMock.mock.calls[2]![0].mode).toBe("deep");
    expect(harness.enhanceMock.mock.calls[2]![0].turns).toHaveLength(2);
    expect(root!.root.findAllByProps({ testID: "enhance-deep-modal" })).toHaveLength(0);

    // Edit preview, copy, and accept -> replaces composer text, NEVER sends!
    const previewInput = root!.root.findAllByType("TextInput" as never).find((node) => node.props.accessibilityLabel === "Editable prompt preview");
    expect(previewInput?.props.value).toBe("Implement JWT auth with rotating refresh tokens.");
    await act(async () => { previewInput!.props.onChangeText("Implement JWT auth with rotating refresh tokens and tests."); });

    const copyBtn = findButtonByLabel(root!, "Copy");
    await act(async () => { await copyBtn!.props.onPress(); });
    expect(harness.copyTextMock).toHaveBeenCalledWith("Implement JWT auth with rotating refresh tokens and tests.");

    const acceptBtn = findButtonByLabel(root!, "Accept");
    await act(async () => { await acceptBtn!.props.onPress(); });

    expect(sendMock).not.toHaveBeenCalled();
    expect(onStart).not.toHaveBeenCalled();
    const updatedComposerInput = root!.root.findByType("TextInput" as never);
    expect(updatedComposerInput.props.value).toBe("Implement JWT auth with rotating refresh tokens and tests.");

    // Undo bar restores original text.
    const undoBtn = findButtonByLabel(root!, "Undo");
    expect(undoBtn).toBeTruthy();
    await act(async () => { await undoBtn!.props.onPress(); });
    expect(root!.root.findByType("TextInput" as never).props.value).toBe("build auth");
  });

  it("supports Skip clarification, Regenerate, Continue refining with turns, Unchanged, and preserves draft attachments on Accept + Undo", async () => {
    const bot = makeBot({ id: `bot-att-${seq}`, name: "Helper" });
    const agentId = `agent-att-${seq}`;
    const hostKey = `host-${seq}`;
    const draftKey = composerDraftKey(hostKey, bot.id, agentId);
    stableMocks.deviceSettings = {
      ...stableMocks.deviceSettings,
      revision: `${seq}-att`,
      values: {
        items: {
          "@paseo-prompt-enhancer:composer-drafts": {
            value: JSON.stringify({
              [draftKey]: {
                text: "fix bug",
                attachments: [{ kind: "text", id: "att-1", name: "trace.log", size: 12, text: "stack trace" }],
                updatedAt: Date.now(),
              },
            }),
            updatedAt: new Date().toISOString(),
          },
        },
      },
    };
    const agent = { id: agentId, workspaceId: "ws-on", status: "idle", pendingPermissions: [] } as never;

    await act(async () => {
      root = create(
        <Composer
          colors={COLORS}
          bot={bot}
          host={makeHost()}
          agentId={agentId}
          running={false}
          layout={LAYOUT_COMPACT}
          keyboardOpen={false}
          agent={agent}
          onStart={vi.fn(async () => {})}
        />,
      );
    });
    expect(root!.root.findAllByType("AttachmentPill" as never)).toHaveLength(1);

    // 1. Clarification -> Skip & generate
    harness.enhanceMock.mockResolvedValueOnce({
      type: "clarification",
      questions: [{ title: "Target platform?", multiple: true, options: ["iOS", "Web"] }],
    });
    await act(async () => { await root!.root.findByProps({ testID: "bots-enhance-button" }).props.onPress(); });

    harness.enhanceMock.mockResolvedValueOnce({ type: "ready", prompt: "Fix crash in trace.log" });
    const skipBtn = findButtonByLabel(root!, "Skip & generate");
    await act(async () => { await skipBtn!.props.onPress(); });
    const afterSkipTurns = harness.enhanceMock.mock.calls[1]![0].turns;
    expect(afterSkipTurns).toHaveLength(1);
    expect(afterSkipTurns[0]!.question).toContain("Target platform?");

    // 2. Continue refining -> appends turn and sends fresh UUID
    harness.enhanceMock.mockResolvedValueOnce({ type: "ready", prompt: "Fix crash in trace.log with regression test" });
    await act(async () => { findButtonByLabel(root!, "Refine")!.props.onPress(); });
    const refineInput = root!.root.findAllByType("TextInput" as never).find((n) => n.props.accessibilityLabel === "Refine");
    await act(async () => { refineInput!.props.onChangeText("include regression test"); });
    await act(async () => { await findButtonByLabel(root!, "Update")!.props.onPress(); });
    expect(harness.enhanceMock.mock.calls[2]![0].turns).toHaveLength(2);
    expect(harness.enhanceMock.mock.calls[2]![0].requestId).not.toBe(harness.enhanceMock.mock.calls[1]![0].requestId);

    // 3. Regenerate -> fresh UUID with same turns
    harness.enhanceMock.mockResolvedValueOnce({ type: "ready", prompt: "Fix crash in trace.log and add unit test" });
    await act(async () => { await findButtonByLabel(root!, "Regenerate")!.props.onPress(); });
    expect(harness.enhanceMock.mock.calls[3]![0].requestId).not.toBe(harness.enhanceMock.mock.calls[2]![0].requestId);
    expect(harness.enhanceMock.mock.calls[3]![0].turns).toHaveLength(2);

    // 4. Accept -> replaces text, keeps AttachmentPill intact; Undo -> restores text & keeps AttachmentPill intact
    await act(async () => { await findButtonByLabel(root!, "Accept")!.props.onPress(); });
    expect(root!.root.findByType("TextInput" as never).props.value).toBe("Fix crash in trace.log and add unit test");
    expect(root!.root.findAllByType("AttachmentPill" as never)).toHaveLength(1);

    await act(async () => { await findButtonByLabel(root!, "Undo")!.props.onPress(); });
    expect(root!.root.findByType("TextInput" as never).props.value).toBe("fix bug");
    expect(root!.root.findAllByType("AttachmentPill" as never)).toHaveLength(1);

    // 5. Unchanged result keeps draft untouched
    harness.enhanceMock.mockResolvedValueOnce({ type: "unchanged", reason: "Prompt is already clear." });
    await act(async () => { await root!.root.findByProps({ testID: "bots-enhance-button" }).props.onPress(); });
    expect(root!.root.findByType("TextInput" as never).props.value).toBe("fix bug");
    stableMocks.deviceSettings.values = { items: {} };
  });

  it("hides ◇ in Bots Composer when bot is a Prompt Architect project bot", async () => {
    const projectBot = makeBot({
      id: `proj-bot-${seq}`,
      projectBinding: { projectId: "proj-on", workspaceId: "ws-on", enabled: true },
    });
    await act(async () => {
      root = create(
        <Composer
          colors={COLORS}
          bot={projectBot}
          host={makeHost()}
          agentId={`agent-${seq}`}
          running={false}
          layout={LAYOUT_DESKTOP}
          keyboardOpen={false}
          onStart={vi.fn(async () => {})}
        />,
      );
    });
    expect(root!.root.findAllByProps({ testID: "bots-enhance-button" })).toHaveLength(0);
  });

  it("renders EnhanceSettingsSection and commits patches", async () => {
    const onChange = vi.fn();
    await act(async () => {
      root = create(<EnhanceSettingsSection value={DEFAULT_ENHANCE} onChange={onChange} />);
    });
    const switches = root!.root.findAllByType("SettingsSwitch" as never);
    const select = root!.root.findByType("SettingsSelect" as never);
    expect(switches).toHaveLength(3);
    expect(select.props.value).toBe("smart");
    switches[0]!.props.onValueChange(false);
    select.props.onValueChange("deep");
    switches[1]!.props.onValueChange(false);
    switches[2]!.props.onValueChange(false);
    expect(onChange).toHaveBeenNthCalledWith(1, { enabled: false });
    expect(onChange).toHaveBeenNthCalledWith(2, { mode: "deep" });
    expect(onChange).toHaveBeenNthCalledWith(3, { history: false });
    expect(onChange).toHaveBeenNthCalledWith(4, { research: false });
  });
});
