import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionSettings } from "../client/enhance/ConnectionSettings";
import { connectionStrings } from "../client/i18n/connection";
import { connectionRpc, type Connection } from "../shared/connection";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  toastShow: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@getpaseo/plugin/client", () => ({
  defineTranslations: (def: { resources: Record<string, unknown> }) => ({
    resources: def.resources,
    message: (key: string) => key,
  }),
  useRpc: (contract: unknown) => (contract === connectionRpc ? mocks.rpc : vi.fn()),
}));

vi.mock("@getpaseo/plugin/client/ui", async () => {
  const React = await import("react");
  return {
    Icon: "Icon",
    SettingsCard: "SettingsCard",
    SettingsSection: "SettingsSection",
    SettingsSelect: "SettingsSelect",
    TextInput: React.forwardRef((props: Record<string, unknown>, _ref) => React.createElement("TextInput", props)),
    useToast: () => ({ show: mocks.toastShow, error: mocks.toastError }),
  };
});

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));

vi.mock("../client/native", () => ({
  errorText: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  nativeTokens: () => ({ dark: false, borderAccent: "#999", surface3: "#ddd" }),
}));
vi.mock("../client/typography", () => ({ ui: (size: number) => size }));
vi.mock("../client/panel/controls", () => ({
  Alert: "Alert",
  Button: "Button",
  CardNote: "CardNote",
  RowText: "RowText",
  SectionMeta: "SectionMeta",
  SheetActions: "SheetActions",
  StatusBadge: "StatusBadge",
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

let root: ReactTestRenderer | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rpc.mockResolvedValue({
    connection: { type: "follow" } satisfies Connection,
    configured: true,
    source: "template",
  });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
});

function findSelect(renderer: ReactTestRenderer, label: string) {
  return renderer.root.findAllByType("SettingsSelect" as never).find((n) => n.props.label === label);
}

function findInput(renderer: ReactTestRenderer, label: string) {
  return renderer.root.findAllByType("TextInput" as never).find((n) => n.props.accessibilityLabel === label);
}

function findButton(renderer: ReactTestRenderer, label: string) {
  return renderer.root.findAllByType("Button" as never).find((n) => n.props.label === label);
}

describe("ConnectionSettings (◇ Prompt Enhancer model connection)", () => {
  it("loads current connection via get, shows follow note, distinguishes configured vs tested Ready, displays detected endpoint/model safely, and clears stale status on failure", async () => {
    await act(async () => {
      root = create(<ConnectionSettings colors={COLORS} />);
    });
    expect(mocks.rpc).toHaveBeenCalledWith({ action: "get" });
    expect(root!.root.findByType("SettingsSection" as never).props.title).toContain("◇");
    expect(connectionStrings.resources["zh-CN"].info).toContain("◇");
    // Follow note explains inheriting local CLI relay & default model when blank.
    expect(root!.root.findByProps({ testID: "connection-follow-note" }).props.children).toContain("local CLI relay");
    expect(connectionStrings.resources["zh-CN"].followNote).toContain("本地 CLI 中转");
    expect(connectionStrings.resources["zh-CN"].followNote).toContain("默认模型");

    // Switch to local CLI and enter optional model + effort.
    await act(async () => { findSelect(root!, "Connection")!.props.onValueChange("cli"); });
    await act(async () => { findSelect(root!, "CLI tool")!.props.onValueChange("claude"); });
    await act(async () => { findInput(root!, "CLI model (optional)")!.props.onChangeText("claude-sonnet-4-5"); });
    await act(async () => { findInput(root!, "Thinking effort (optional)")!.props.onChangeText("high"); });

    // Re-check (inspect) before saving: shows "Configured (untested)" — NOT "Ready"!
    mocks.rpc.mockResolvedValueOnce({
      connection: { type: "cli", provider: "claude", model: "claude-sonnet-4-5", effort: "high" },
      configured: true,
      source: "cli:claude",
      endpoint: "local-cli://claude",
      model: "claude-sonnet-4-5",
    });
    await act(async () => { await findButton(root!, "Re-check")!.props.onPress(); });
    expect(mocks.rpc).toHaveBeenLastCalledWith({
      action: "inspect",
      connection: { type: "cli", provider: "claude", model: "claude-sonnet-4-5", effort: "high" },
    });
    const badgeLabel = () => {
      const trailing = root!.root.findByType("SettingsSection" as never).props.trailing as {
        props: { children: Array<{ props?: { label?: string } } | null> };
      };
      return trailing.props.children[1]?.props?.label;
    };
    expect(badgeLabel()).toBe("Configured (untested)");
    expect(root!.root.findByProps({ testID: "connection-detected-endpoint" }).props.children).toContain("local-cli://claude");
    expect(root!.root.findByProps({ testID: "connection-detected-model" }).props.children).toContain("claude-sonnet-4-5");

    // Real test on unsaved form succeeds -> now shows "Ready" + latencyMs.
    mocks.rpc.mockResolvedValueOnce({
      connection: { type: "cli", provider: "claude", model: "claude-sonnet-4-5", effort: "high" },
      configured: true,
      source: "cli:claude",
      endpoint: "local-cli://claude",
      model: "claude-sonnet-4-5",
      latencyMs: 312,
    });
    await act(async () => { await findButton(root!, "Real test")!.props.onPress(); });
    expect(mocks.rpc).toHaveBeenLastCalledWith({
      action: "test",
      connection: { type: "cli", provider: "claude", model: "claude-sonnet-4-5", effort: "high" },
    });
    expect(badgeLabel()).toBe("Ready");
    expect(root!.root.findByType("Alert" as never).props.description).toContain("312 ms");

    // A subsequent failure clears old "Ready" status AND old detected endpoint/model!
    mocks.rpc.mockRejectedValueOnce(new Error("CLI exited 1"));
    await act(async () => { await findButton(root!, "Real test")!.props.onPress(); });
    expect(badgeLabel()).toBe("Not configured");
    expect(root!.root.findAllByProps({ testID: "connection-detected-endpoint" })).toHaveLength(0);
    expect(root!.root.findAllByProps({ testID: "connection-detected-model" })).toHaveLength(0);

    // Save connection; sensitive-looking values in metadata are never exposed.
    mocks.rpc.mockResolvedValueOnce({
      connection: { type: "cli", provider: "claude", model: "claude-sonnet-4-5", effort: "high" },
      configured: true,
      source: "sk-must-not-show",
      endpoint: "https://user:pass@secret.example.com/v1",
      model: "claude-sonnet-4-5",
    });
    await act(async () => { await findButton(root!, "Save connection")!.props.onPress(); });
    expect(mocks.rpc).toHaveBeenLastCalledWith({
      action: "save",
      connection: { type: "cli", provider: "claude", model: "claude-sonnet-4-5", effort: "high" },
    });
    expect(root!.root.findAllByProps({ testID: "connection-source" })).toHaveLength(0);
    expect(root!.root.findAllByProps({ testID: "connection-detected-endpoint" })).toHaveLength(0);
    expect(root!.root.findByProps({ testID: "connection-detected-model" }).props.children).toContain("claude-sonnet-4-5");
  });

  it("previews normalized final URL, fetches models with empty model, supports secure session key & env guide, clears key on target change, and clears back to follow", async () => {
    await act(async () => {
      root = create(<ConnectionSettings colors={COLORS} compact />);
    });
    await act(async () => { findSelect(root!, "Connection")!.props.onValueChange("api"); });

    // Bare domain adds /v1; prefix is preserved; duplicate suffix is stripped.
    await act(async () => { findInput(root!, "Base URL")!.props.onChangeText("https://api.example.com"); });
    expect(root!.root.findByProps({ testID: "connection-final-url" }).props.children).toContain("https://api.example.com/v1/responses");

    await act(async () => { findSelect(root!, "API protocol")!.props.onValueChange("chat"); });
    await act(async () => { findInput(root!, "Base URL")!.props.onChangeText("https://proxy.example.com/gw/v2/chat/completions"); });
    expect(root!.root.findByProps({ testID: "connection-final-url" }).props.children).toContain("https://proxy.example.com/gw/v2/chat/completions");

    // Enter session API key (secureTextEntry, write-only).
    const keyInput = findInput(root!, "Session API key")!;
    expect(keyInput.props.secureTextEntry).toBe(true);
    await act(async () => { keyInput.props.onChangeText("sk-session-secret-123"); });

    // Fetch models works even while model is empty!
    expect(findButton(root!, "Fetch models")!.props.disabled).toBe(false);
    expect(findButton(root!, "Real test")!.props.disabled).toBe(true);
    mocks.rpc.mockResolvedValueOnce({
      connection: {
        type: "api",
        protocol: "chat",
        baseUrl: "https://proxy.example.com/gw/v2/chat/completions",
        model: "",
        auth: "bearer",
        credential: "session",
      },
      configured: true,
      models: ["gpt-4.1-mini", "o4-mini"],
    });
    await act(async () => { await findButton(root!, "Fetch models")!.props.onPress(); });
    expect(mocks.rpc).toHaveBeenLastCalledWith({
      action: "models",
      connection: {
        type: "api",
        protocol: "chat",
        baseUrl: "https://proxy.example.com/gw/v2/chat/completions",
        model: "",
        auth: "bearer",
        credential: "session",
      },
      apiKey: "sk-session-secret-123",
    });

    // Pick a fetched model -> enables test & save.
    const modelChip = root!.root.findAllByType("Pressable" as never).find((n) => n.props.accessibilityLabel === "gpt-4.1-mini");
    await act(async () => { modelChip!.props.onPress(); });
    expect(findInput(root!, "API model")!.props.value).toBe("gpt-4.1-mini");
    expect(findButton(root!, "Real test")!.props.disabled).toBe(false);

    // Changing target (baseUrl / protocol / auth / credential) MUST clear unsent API key and fetched models!
    await act(async () => { findInput(root!, "Base URL")!.props.onChangeText("https://other.example.com"); });
    expect(findInput(root!, "Session API key")!.props.value).toBe("");
    expect(root!.root.findAllByProps({ testID: "connection-fetched-models" })).toHaveLength(0);

    // Re-enter key and switch credential to env -> clears key, shows env guidance with fixed env var names, omits apiKey.
    await act(async () => { findInput(root!, "Session API key")!.props.onChangeText("sk-should-be-wiped"); });
    await act(async () => { findSelect(root!, "Credential")!.props.onValueChange("env"); });
    expect(findInput(root!, "Session API key")).toBeUndefined();
    const envAlerts = root!.root.findAllByType("Alert" as never);
    expect(envAlerts.some((a) => String(a.props.description).includes("PASEO_ENHANCER_API_KEY") && String(a.props.description).includes("PASEO_ENHANCER_BASE_URL"))).toBe(true);

    // Save env connection -> never passes apiKey.
    mocks.rpc.mockResolvedValueOnce({
      connection: {
        type: "api",
        protocol: "chat",
        baseUrl: "https://other.example.com",
        model: "gpt-4.1-mini",
        auth: "bearer",
        credential: "env",
      },
      configured: true,
      source: "env",
    });
    await act(async () => { await findButton(root!, "Save connection")!.props.onPress(); });
    expect(mocks.rpc).toHaveBeenLastCalledWith({
      action: "save",
      connection: {
        type: "api",
        protocol: "chat",
        baseUrl: "https://other.example.com",
        model: "gpt-4.1-mini",
        auth: "bearer",
        credential: "env",
      },
    });

    // Clear restores Follow and resets local state.
    mocks.rpc.mockResolvedValueOnce({
      connection: { type: "follow" },
      configured: true,
      source: "template",
    });
    await act(async () => { await findButton(root!, "Clear")!.props.onPress(); });
    expect(mocks.rpc).toHaveBeenLastCalledWith({ action: "clear" });
    expect(findSelect(root!, "Connection")!.props.value).toBe("follow");
  });

  it("drops stale in-flight test responses when the user edits the form before completion and surfaces safe errors", async () => {
    await act(async () => {
      root = create(<ConnectionSettings colors={COLORS} />);
    });
    await act(async () => { findSelect(root!, "Connection")!.props.onValueChange("api"); });
    await act(async () => { findInput(root!, "Base URL")!.props.onChangeText("https://api.example.com"); });
    await act(async () => { findInput(root!, "API model")!.props.onChangeText("model-a"); });
    await act(async () => { findInput(root!, "Session API key")!.props.onChangeText("sk-live-secret"); });

    let resolveTest!: (value: unknown) => void;
    mocks.rpc.mockImplementationOnce(() => new Promise((resolve) => { resolveTest = resolve; }));

    await act(async () => { findButton(root!, "Real test")!.props.onPress(); });

    // Edit model while test is still in flight -> invalidates stale test!
    await act(async () => { findInput(root!, "API model")!.props.onChangeText("model-b"); });

    resolveTest({
      connection: { type: "api", protocol: "responses", baseUrl: "https://api.example.com", model: "model-a", auth: "bearer", credential: "session" },
      configured: true,
      latencyMs: 99,
    });
    await act(async () => {});

    // Stale 99 ms result MUST NOT appear!
    expect(root!.root.findAllByType("Alert" as never)).toHaveLength(0);
    expect(mocks.toastShow).not.toHaveBeenCalled();

    // Save clears local session key after success; failed RPC shows safe error message.
    mocks.rpc.mockRejectedValueOnce(new Error("Unauthorized"));
    await act(async () => { await findButton(root!, "Real test")!.props.onPress(); });
    expect(root!.root.findByType("Alert" as never).props.description).toContain("Unauthorized");
    expect(mocks.toastError).toHaveBeenCalled();
  });

  it("clears session key on protocol/auth/save changes, blocks invalid URLs, and ships matching en/zh-CN i18n keys", async () => {
    await act(async () => {
      root = create(<ConnectionSettings colors={COLORS} />);
    });
    await act(async () => { findSelect(root!, "Connection")!.props.onValueChange("api"); });

    // Invalid URL disables inspect, fetch models, test, and save.
    await act(async () => { findInput(root!, "Base URL")!.props.onChangeText("http://evil.example.com/v1"); });
    expect(findButton(root!, "Fetch models")!.props.disabled).toBe(true);
    expect(findButton(root!, "Re-check")!.props.disabled).toBe(true);
    expect(findButton(root!, "Real test")!.props.disabled).toBe(true);
    expect(findButton(root!, "Save connection")!.props.disabled).toBe(true);

    // Valid loopback HTTP URL works; changing protocol or auth wipes unsent apiKey.
    await act(async () => { findInput(root!, "Base URL")!.props.onChangeText("http://127.0.0.1:8080"); });
    expect(root!.root.findByProps({ testID: "connection-final-url" }).props.children).toContain("http://127.0.0.1:8080/v1/responses");
    await act(async () => { findInput(root!, "Session API key")!.props.onChangeText("sk-proto-wipe"); });
    await act(async () => { findSelect(root!, "API protocol")!.props.onValueChange("messages"); });
    expect(findInput(root!, "Session API key")!.props.value).toBe("");
    expect(findSelect(root!, "Auth header")!.props.value).toBe("x-api-key");

    await act(async () => { findInput(root!, "Session API key")!.props.onChangeText("sk-auth-wipe"); });
    await act(async () => { findSelect(root!, "Auth header")!.props.onValueChange("bearer"); });
    expect(findInput(root!, "Session API key")!.props.value).toBe("");

    // Saving session key sends apiKey once and immediately clears the local input.
    await act(async () => { findInput(root!, "API model")!.props.onChangeText("claude-sonnet-4-5"); });
    await act(async () => { findInput(root!, "Session API key")!.props.onChangeText("sk-once-only"); });
    mocks.rpc.mockResolvedValueOnce({
      connection: {
        type: "api",
        protocol: "messages",
        baseUrl: "http://127.0.0.1:8080",
        model: "claude-sonnet-4-5",
        auth: "bearer",
        credential: "session",
      },
      configured: true,
      source: "session",
    });
    await act(async () => { await findButton(root!, "Save connection")!.props.onPress(); });
    expect(mocks.rpc).toHaveBeenLastCalledWith(expect.objectContaining({ action: "save", apiKey: "sk-once-only" }));
    expect(findInput(root!, "Session API key")!.props.value).toBe("");

    // Verify EN and zh-CN i18n key parity.
    const flatten = (obj: Record<string, unknown>, prefix = ""): string[] =>
      Object.entries(obj).flatMap(([k, v]) =>
        v && typeof v === "object" ? flatten(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`],
      );
    expect(flatten(connectionStrings.resources.en).sort()).toEqual(flatten(connectionStrings.resources["zh-CN"]).sort());
  });

  it("allows direct Retry and Clear when initial get fails (loadFailed)", async () => {
    mocks.rpc.mockRejectedValueOnce(new Error("daemon temporarily unavailable"));
    await act(async () => {
      root = create(<ConnectionSettings colors={COLORS} />);
    });

    // Error alert exposes Retry, and Clear is enabled directly!
    const errAlert = root!.root.findByType("Alert" as never);
    expect(errAlert.props.description).toContain("daemon temporarily unavailable");
    expect(errAlert.props.actionLabel).toBe("Retry");
    expect(findButton(root!, "Clear")!.props.disabled).toBe(false);

    // Retry re-runs get; still fails -> Clear directly resets to Follow.
    mocks.rpc.mockRejectedValueOnce(new Error("still unavailable"));
    await act(async () => { errAlert.props.onAction(); });
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenLastCalledWith({ action: "get" });

    mocks.rpc.mockResolvedValueOnce({
      connection: { type: "follow" },
      configured: true,
      source: "template",
    });
    await act(async () => { await findButton(root!, "Clear")!.props.onPress(); });
    expect(mocks.rpc).toHaveBeenLastCalledWith({ action: "clear" });
    expect(findSelect(root!, "Connection")!.props.value).toBe("follow");
  });

  it("locks model list chips and fields during save/clear so receipts are never dropped", async () => {
    await act(async () => {
      root = create(<ConnectionSettings colors={COLORS} />);
    });
    await act(async () => { findSelect(root!, "Connection")!.props.onValueChange("api"); });
    await act(async () => { findInput(root!, "Base URL")!.props.onChangeText("https://api.example.com"); });
    mocks.rpc.mockResolvedValueOnce({
      connection: { type: "api", protocol: "responses", baseUrl: "https://api.example.com", model: "", auth: "bearer", credential: "session" },
      configured: true,
      models: ["gpt-4.1-mini", "o4-mini"],
    });
    await act(async () => { await findButton(root!, "Fetch models")!.props.onPress(); });
    await act(async () => { findInput(root!, "API model")!.props.onChangeText("gpt-4.1-mini"); });

    // Start save and keep it pending.
    let resolveSave!: (value: unknown) => void;
    mocks.rpc.mockImplementationOnce(() => new Promise((resolve) => { resolveSave = resolve; }));
    await act(async () => { findButton(root!, "Save connection")!.props.onPress(); });

    // Model chips MUST be disabled during save, and forced clicks/edits must NOT drop the save receipt.
    const chip = root!.root.findAllByType("Pressable" as never).find((n) => n.props.accessibilityLabel === "o4-mini")!;
    expect(chip.props.disabled).toBe(true);
    await act(async () => {
      chip.props.onPress();
      findInput(root!, "API model")!.props.onChangeText("tampered");
    });

    resolveSave({
      connection: { type: "api", protocol: "responses", baseUrl: "https://api.example.com", model: "gpt-4.1-mini", auth: "bearer", credential: "session" },
      configured: true,
      source: "session",
      endpoint: "https://api.example.com/v1/responses",
      model: "gpt-4.1-mini",
    });
    await act(async () => {});

    // Receipt landed cleanly: model stays saved value, toast fired!
    expect(findInput(root!, "API model")!.props.value).toBe("gpt-4.1-mini");
    expect(mocks.toastShow).toHaveBeenCalledWith("Enhancer connection saved", { variant: "success" });
  });
});
