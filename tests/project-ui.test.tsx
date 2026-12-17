import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectBotsManager } from "../client/ProjectBotsView";
import { NewWorkspaceProjectToggle } from "../client/NewWorkspaceProjectToggle";
import { projectStrings } from "../client/i18n/projects";
import { navStrings } from "../client/i18n/nav";
import { surfaceStrings } from "../client/i18n/surface";
import { ENABLE_PROJECT_METADATA_KEY, type ProjectState } from "../client/project-bots";
import type { Library } from "../shared/bot";
import { projectOpenRpc, projectStateRpc, projectTemplateRpc, projectToggleRpc } from "../shared/project-bots";

const rpcMap = vi.hoisted(() => ({
  state: vi.fn(),
  template: vi.fn(),
  toggle: vi.fn(),
  open: vi.fn(),
}));

const queryState = vi.hoisted(() => ({
  data: null as ProjectState | null,
  isLoading: false,
  isError: false,
  error: null as unknown,
  refetch: vi.fn(),
}));

const invalidateQueries = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const toastApi = vi.hoisted(() => ({ show: vi.fn(), error: vi.fn() }));
const newWorkspaceState = vi.hoisted(() => ({
  host: { id: "local-host", label: "MacBook" },
  project: { id: "proj-1", name: "Alpha" } as { id: string; name: string } | null,
  isolation: "local" as const,
  baseRef: null,
  branch: null,
  metadata: {} as Record<string, unknown>,
  setIsolation: vi.fn(),
  setBaseRef: vi.fn(),
  setBranch: vi.fn(),
  setMetadata: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name?: string }) => {
    if (contract === projectStateRpc || contract?.name === "bots.project.state") return rpcMap.state;
    if (contract === projectTemplateRpc || contract?.name === "bots.project.template") return rpcMap.template;
    if (contract === projectToggleRpc || contract?.name === "bots.project.toggle") return rpcMap.toggle;
    if (contract === projectOpenRpc || contract?.name === "bots.project.open") return rpcMap.open;
    return vi.fn();
  },
  useNewWorkspace: () => newWorkspaceState,
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon",
  ScrollView: "ScrollView",
  SettingsCard: "SettingsCard",
  SettingsSection: "SettingsSection",
  SettingsSelect: "SettingsSelect",
  Toggle: "Toggle",
  useToast: () => toastApi,
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => queryState,
  useQueryClient: () => ({ invalidateQueries }),
}));

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));

vi.mock("../client/data", () => ({
  useBotHost: () => ({ id: "local-host", key: "local-host", label: "MacBook", isLocal: true, online: true, api: {} }),
  useProviders: () => ({
    isLoading: false,
    data: [
      {
        provider: "claude",
        label: "Claude",
        status: "ready",
        models: [
          { id: "claude-sonnet", label: "Claude Sonnet", isDefault: true, thinkingOptions: [{ id: "high", label: "High" }] },
          { id: "claude-opus", label: "Claude Opus", thinkingOptions: [{ id: "max", label: "Max" }] },
        ],
      },
      {
        provider: "codex",
        label: "Codex",
        status: "ready",
        models: [{ id: "gpt-5", label: "GPT-5", isDefault: true, thinkingOptions: [] }],
      },
    ],
  }),
}));

vi.mock("../client/native", () => ({
  CONTENT_MAX_WIDTH: 720,
  errorText: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  nativeTokens: () => ({ dark: false, interactionHighlight: "#eee" }),
  useHover: () => ({ hovered: false, hoverProps: {} }),
}));

vi.mock("../client/typography", () => ({ ui: (size: number) => size }));
vi.mock("../client/ui/Tooltip", () => ({ tooltip: () => ({}) }));
vi.mock("../client/panel/controls", () => ({
  Alert: "Alert",
  Button: "Button",
  CardNote: "CardNote",
  FormTextArea: "FormTextArea",
  RowText: "RowText",
  SearchField: "SearchField",
  SectionLink: "SectionLink",
  SectionMeta: "SectionMeta",
  SheetActions: "SheetActions",
  StatusBadge: "StatusBadge",
  Switch: "Switch",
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

const LIBRARY: Library = {
  skills: [
    { id: "spec-kit", description: "Spec skill", source: "", enabled: true, reviewedSha: "abc", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
    { id: "unreviewed", description: "Needs review", source: "", enabled: true, reviewedSha: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  ],
  mcpServers: [
    { id: "mcp-docs", name: "docs", description: "Docs MCP", enabled: true, config: { type: "stdio", command: "npx", args: [], env: {} }, tools: [], checkedAt: "2026-01-01T00:00:00Z", checkError: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  ],
};

function sampleState(): ProjectState {
  return {
    template: {
      soul: "Clarify requirements and deliver a copyable prompt.",
      provider: "claude",
      model: null,
      thinkingOptionId: null,
      skillIds: [],
      mcpServerIds: [],
    },
    projects: [
      {
        projectId: "proj-1",
        name: "Alpha",
        enabled: false,
        workspaces: [{ workspaceId: "ws-1", name: "main", directory: "/Users/dev/alpha" }],
      },
      {
        projectId: "proj-2",
        name: "Beta",
        enabled: true,
        workspaces: [
          { workspaceId: "ws-2a", name: "main", directory: "/Users/dev/beta" },
          { workspaceId: "ws-2b", name: "feat/ui", directory: "/Users/dev/beta-ui" },
        ],
      },
    ],
  };
}

let root: ReactTestRenderer | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  queryState.data = sampleState();
  queryState.isLoading = false;
  queryState.isError = false;
  queryState.error = null;
  rpcMap.template.mockResolvedValue({ ok: true });
  rpcMap.toggle.mockResolvedValue({ ok: true });
  rpcMap.open.mockResolvedValue({ botId: "bot-proj-2a" });
  newWorkspaceState.host = { id: "local-host", label: "MacBook" };
  newWorkspaceState.project = { id: "proj-1", name: "Alpha" };
  newWorkspaceState.metadata = {};
  newWorkspaceState.setMetadata.mockResolvedValue(undefined);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
});

describe("ProjectBotsManager", () => {
  it("renders loading and error states cleanly", async () => {
    queryState.data = null;
    queryState.isLoading = true;
    await act(async () => {
      root = create(<ProjectBotsManager colors={COLORS} localHost={{ id: "local-host", label: "MacBook" }} library={LIBRARY} />);
    });
    expect(root!.root.findByType("CardNote" as never).props.loading).toBe(true);

    queryState.isLoading = false;
    queryState.isError = true;
    queryState.error = new Error("daemon offline");
    await act(async () => {
      root!.update(<ProjectBotsManager colors={COLORS} localHost={{ id: "local-host", label: "MacBook" }} library={LIBRARY} />);
    });
    const alert = root!.root.findByType("Alert" as never);
    expect(alert.props.variant).toBe("error");
    expect(alert.props.description).toBe("daemon offline");
    await act(async () => { alert.props.onAction(); });
    expect(queryState.refetch).toHaveBeenCalledOnce();
  });

  it("edits and saves the global template without permission mode or remote host controls", async () => {
    const onSettingsRefresh = vi.fn().mockResolvedValue(undefined);
    await act(async () => {
      root = create(
        <ProjectBotsManager
          colors={COLORS}
          localHost={{ id: "local-host", label: "MacBook" }}
          library={LIBRARY}
          onSettingsRefresh={onSettingsRefresh}
        />,
      );
    });

    // No explicit permission mode or host selector in the global template.
    expect(root!.root.findAllByProps({ label: "Mode" })).toHaveLength(0);
    expect(root!.root.findAllByProps({ label: "Host" })).toHaveLength(0);

    // Provider defaults to model: null ("Provider default").
    const modelSelect = root!.root.findByProps({ label: "Model" });
    expect(modelSelect.props.value).toBe("");
    expect(modelSelect.props.options[0].value).toBe("");

    // Switching provider resets model/thinking; updating soul and toggling library tools works.
    await act(async () => {
      root!.root.findByProps({ label: "Provider" }).props.onValueChange("codex");
    });
    await act(async () => {
      root!.root.findByType("FormTextArea" as never).props.onChangeText("Custom Prompt Architect instructions");
    });
    // Expand skills & MCP section and enable one skill and one MCP server.
    await act(async () => {
      root!.root.findByProps({ accessibilityLabel: "Skills & MCP servers" }).props.onPress();
    });
    await act(async () => {
      root!.root.findByProps({ label: "Use spec-kit" }).props.onValueChange(true);
      root!.root.findByProps({ label: "Use docs" }).props.onValueChange(true);
    });
    // Unreviewed skill stays disabled.
    expect(root!.root.findByProps({ label: "Use unreviewed" }).props.disabled).toBe(true);

    const saveBtn = root!.root.findByProps({ label: "Save template" });
    expect(saveBtn.props.disabled).toBe(false);
    await act(async () => { await saveBtn.props.onPress(); });

    expect(rpcMap.template).toHaveBeenCalledWith({
      template: {
        soul: "Custom Prompt Architect instructions",
        provider: "codex",
        model: null,
        thinkingOptionId: null,
        skillIds: ["spec-kit"],
        mcpServerIds: ["mcp-docs"],
      },
    });
    expect(onSettingsRefresh).toHaveBeenCalledOnce();
    expect(invalidateQueries).toHaveBeenCalled();
  });

  it("blocks saving when instructions are empty", async () => {
    await act(async () => {
      root = create(<ProjectBotsManager colors={COLORS} localHost={{ id: "local-host", label: "MacBook" }} library={LIBRARY} />);
    });
    await act(async () => {
      root!.root.findByType("FormTextArea" as never).props.onChangeText("   ");
    });
    expect(root!.root.findByProps({ label: "Save template" }).props.disabled).toBe(true);
  });

  it("hides workspace Open actions on disabled projects, toggles projects, and opens enabled workspaces", async () => {
    const onOpenWorkspace = vi.fn().mockResolvedValue(undefined);
    const onSettingsRefresh = vi.fn().mockResolvedValue(undefined);
    await act(async () => {
      root = create(
        <ProjectBotsManager
          colors={COLORS}
          localHost={{ id: "local-host", label: "MacBook" }}
          library={LIBRARY}
          focusProjectId="proj-1"
          notice="disabled"
          onOpenWorkspace={onOpenWorkspace}
          onSettingsRefresh={onSettingsRefresh}
        />,
      );
    });

    // Disabled notice banner shown for Alpha.
    const alert = root!.root.findByType("Alert" as never);
    expect(alert.props.description).toContain("Alpha");

    // Disabled project Alpha has NO workspace row rendered.
    expect(root!.root.findAllByProps({ testID: "project-workspace-ws-1" })).toHaveLength(0);
    // Enabled project Beta shows both workspaces with Open buttons.
    const wsRow = root!.root.findByProps({ testID: "project-workspace-ws-2a" });
    const openButton = wsRow.findByProps({ label: "Open" });
    await act(async () => { await openButton.props.onPress(); });
    expect(onOpenWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "proj-2", enabled: true }),
      expect.objectContaining({ workspaceId: "ws-2a" }),
    );

    // Toggling Alpha on invokes projectToggleRpc and refreshes settings.
    await act(async () => {
      await root!.root.findByProps({ label: "Enable Prompt Architect for Alpha" }).props.onValueChange(true);
    });
    expect(rpcMap.toggle).toHaveBeenCalledWith({ projectId: "proj-1", enabled: true });
    expect(onSettingsRefresh).toHaveBeenCalledOnce();
  });
});

describe("NewWorkspaceProjectToggle", () => {
  it("sets and clears paseo-prompt-enhancer.enableProject metadata on the local host", async () => {
    const props = { theme: { colors: COLORS }, host: { id: "local-host", label: "MacBook" }, layout: { compact: false, platform: "web" as const } };
    await act(async () => {
      root = create(<NewWorkspaceProjectToggle {...props} />);
    });
    const toggle = root!.root.findByType("Toggle" as never);
    expect(toggle.props.value).toBe(false);
    expect(toggle.props.disabled).toBeUndefined();

    await act(async () => { await toggle.props.onValueChange({ value: true }); });
    expect(newWorkspaceState.setMetadata).toHaveBeenCalledWith({ [ENABLE_PROJECT_METADATA_KEY]: true });

    await act(async () => { await toggle.props.onValueChange({ value: false }); });
    expect(newWorkspaceState.setMetadata).toHaveBeenCalledWith({ [ENABLE_PROJECT_METADATA_KEY]: null });
  });

  it("renders nothing for remote hosts", async () => {
    newWorkspaceState.host = { id: "remote-host", label: "Server" };
    const props = { theme: { colors: COLORS }, host: { id: "local-host", label: "MacBook" }, layout: { compact: false, platform: "web" as const } };
    await act(async () => {
      root = create(<NewWorkspaceProjectToggle {...props} />);
    });
    expect(root!.toJSON()).toBeNull();
  });

  it("shows already-enabled state when the selected project is already enabled", async () => {
    newWorkspaceState.project = { id: "proj-2", name: "Beta" };
    const props = { theme: { colors: COLORS }, host: { id: "local-host", label: "MacBook" }, layout: { compact: false, platform: "web" as const } };
    await act(async () => {
      root = create(<NewWorkspaceProjectToggle {...props} />);
    });
    const toggle = root!.root.findByType("Toggle" as never);
    expect(toggle.props.value).toBe(true);
    expect(toggle.props.disabled).toBe(true);
  });
});

function flattenKeys(node: Record<string, unknown>, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(node)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out[full] = value;
    else if (value && typeof value === "object") Object.assign(out, flattenKeys(value as Record<string, unknown>, full));
  }
  return out;
}

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{\{-?\s*([^},\s]+)[^}]*\}\}/g)].map((m) => m[1]!).sort();
}

describe("Project i18n parity", () => {
  it("ships matching en and zh-CN keys and placeholders for projectStrings, navStrings and surfaceStrings", () => {
    for (const bundle of [projectStrings, navStrings, surfaceStrings]) {
      expect(Object.keys(bundle.resources)).toEqual(["en", "zh-CN"]);
      const en = flattenKeys(bundle.resources.en as Record<string, unknown>);
      const zh = flattenKeys(bundle.resources["zh-CN"] as Record<string, unknown>);
      for (const [key, enText] of Object.entries(en)) {
        if (key.endsWith("_one") && `${key.slice(0, -4)}_other` in zh) continue;
        expect(zh, `missing zh-CN key ${key}`).toHaveProperty(key);
        expect(placeholders(zh[key]!), `placeholder mismatch for ${key}`).toEqual(placeholders(enText));
      }
      for (const key of Object.keys(zh)) {
        expect(en, `extra zh-CN key ${key}`).toHaveProperty(key);
      }
    }
    const navZh = flattenKeys(navStrings.resources["zh-CN"] as Record<string, unknown>);
    const projectZh = flattenKeys(projectStrings.resources["zh-CN"] as Record<string, unknown>);
    expect(projectZh.title).toBe("需求架构师");
    expect(navZh["commands.openProjectArchitect"]).toBe("打开项目需求架构师");
    expect(navZh["newWorkspace.enableProjectArchitect"]).toBe("启用项目需求架构师");
  });
});
