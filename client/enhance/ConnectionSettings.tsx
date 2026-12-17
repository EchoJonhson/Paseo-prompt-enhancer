import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import * as pluginUi from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { connectionRpc, endpointUrl, type ApiConnection, type Connection } from "../../shared/connection";
import { useStrings } from "../i18n";
import { connectionStrings } from "../i18n/connection";
import { errorText, nativeTokens } from "../native";
import { Alert, Button, CardNote, RowText, SectionMeta, SheetActions, StatusBadge } from "../panel/controls";
import { ui } from "../typography";

type Colors = PluginTheme["colors"];
type ConnectionOutput = Awaited<ReturnType<ReturnType<typeof useRpc<typeof connectionRpc.input, typeof connectionRpc.output>>>>;
type BusyAction = "get" | "inspect" | "models" | "test" | "save" | "clear" | null;

const FOLLOW: Connection = { type: "follow" };
const DEFAULT_CLI: Connection = { type: "cli", provider: "codex" };
const DEFAULT_API: ApiConnection = {
  type: "api",
  protocol: "responses",
  baseUrl: "",
  model: "",
  auth: "bearer",
  credential: "session",
};

function sanitizeConnection(conn: Connection): Connection {
  if (conn.type === "follow") return FOLLOW;
  if (conn.type === "cli") {
    const model = conn.model?.trim();
    const effort = conn.effort?.trim();
    return {
      type: "cli",
      provider: conn.provider,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    };
  }
  return {
    type: "api",
    protocol: conn.protocol,
    baseUrl: conn.baseUrl.trim(),
    model: conn.model.trim(),
    auth: conn.auth,
    credential: conn.credential,
  };
}

function sameConnection(a: Connection, b: Connection): boolean {
  return JSON.stringify(sanitizeConnection(a)) === JSON.stringify(sanitizeConnection(b));
}

function resolveFinalUrl(conn: Connection): { url: string | null; invalid: boolean } {
  if (conn.type !== "api") return { url: null, invalid: false };
  if (!conn.baseUrl.trim()) return { url: null, invalid: false };
  try {
    return { url: endpointUrl(conn), invalid: false };
  } catch {
    return { url: null, invalid: true };
  }
}

/** Strips accidental credential-like strings before rendering status metadata. */
function safeMetaValue(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (/^(?:sk-|bearer\s+)/i.test(trimmed) || /(?:api[_-]?key|token|secret)\s*[:=]/i.test(trimmed)) return null;
  if (/^https?:\/\/[^/\s]*@/i.test(trimmed)) return null;
  return trimmed;
}

export function ConnectionSettings({ colors, compact = false }: { colors: Colors; compact?: boolean }) {
  const t = useStrings(connectionStrings);
  const toast = pluginUi.useToast();
  const tokens = nativeTokens(colors);
  const callConnection = useRpc(connectionRpc);

  const [saved, setSaved] = useState<Connection>(FOLLOW);
  const [form, setForm] = useState<Connection>(FOLLOW);
  const [status, setStatus] = useState<Pick<ConnectionOutput, "configured" | "source" | "endpoint" | "model"> | null>(null);
  const [verified, setVerified] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [keyResetEpoch, setKeyResetEpoch] = useState(0);
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState<BusyAction>("get");
  const [feedback, setFeedback] = useState<{ variant: "default" | "warning" | "error"; text: string } | null>(null);
  const [loaded, setLoaded] = useState(false);

  // Monotonic sequence invalidates stale in-flight inspect/models/test/save/clear responses.
  const opSeq = useRef(0);
  const mounted = useRef(true);
  const callRef = useRef(callConnection);
  callRef.current = callConnection;
  const locked = busy === "get" || busy === "save" || busy === "clear";

  const loadConnection = () => {
    const seq = ++opSeq.current;
    setBusy("get");
    setLoadFailed(false);
    setFeedback(null);
    void Promise.resolve(callRef.current({ action: "get" }))
      .then((res) => {
        if (!mounted.current || opSeq.current !== seq) return;
        if (res) {
          setSaved(res.connection);
          setForm(res.connection);
          setStatus({ configured: res.configured, source: res.source, endpoint: res.endpoint, model: res.model });
        }
        setVerified(false);
        setLoadFailed(false);
        setLoaded(true);
        setBusy(null);
      })
      .catch((error) => {
        if (!mounted.current || opSeq.current !== seq) return;
        setStatus(null);
        setVerified(false);
        setLoadFailed(true);
        setLoaded(true);
        setBusy(null);
        setFeedback({ variant: "error", text: t("feedback.failed", { error: errorText(error) }) });
      });
  };

  useEffect(() => {
    mounted.current = true;
    loadConnection();
    return () => {
      mounted.current = false;
      opSeq.current += 1;
      setApiKey("");
    };
  }, []);

  const invalidatePending = () => {
    opSeq.current += 1;
    setBusy(null);
    setVerified(false);
    setFeedback(null);
  };

  /** Target-changing edits always clear unsent key input, fetched models, and pending tests. */
  const changeTarget = (next: Connection) => {
    if (locked) return;
    invalidatePending();
    const hadKey = apiKey.length > 0;
    setForm(next);
    setApiKey("");
    setKeyResetEpoch((n) => n + 1);
    setModels([]);
    setStatus(null);
    if (hadKey) {
      setFeedback({ variant: "warning", text: t("feedback.keyClearedOnTargetChange") });
    }
  };

  /** Non-target edits (model/effort) keep key & model list, but invalidate in-flight test/inspect. */
  const updateField = (next: Connection) => {
    if (locked) return;
    invalidatePending();
    setForm(next);
  };

  const finalEndpoint = useMemo(() => resolveFinalUrl(form), [form]);
  const clean = useMemo(() => sanitizeConnection(form), [form]);
  const dirty = !sameConnection(form, saved) || (form.type === "api" && form.credential === "session" && apiKey.trim().length > 0);
  const sessionKeyArg = form.type === "api" && form.credential === "session" && apiKey.trim() ? apiKey.trim() : undefined;

  const canInspect = !locked && busy !== "inspect" && (form.type !== "api" || finalEndpoint.url !== null);
  const canFetchModels = !locked && busy !== "models" && form.type === "api" && finalEndpoint.url !== null;
  const canTestOrSave =
    !locked &&
    (form.type !== "api" || (finalEndpoint.url !== null && form.model.trim().length > 0));
  const canTest = canTestOrSave && busy !== "test";
  const canSave = !loadFailed && canTestOrSave && dirty;
  const canClear =
    !locked &&
    (loadFailed || saved.type !== "follow" || form.type !== "follow" || apiKey.length > 0 || !!status?.configured);

  const runAction = async (
    action: Exclude<BusyAction, null | "get">,
    onSuccess: (res: ConnectionOutput) => void,
  ) => {
    const seq = ++opSeq.current;
    setBusy(action);
    setFeedback(null);
    try {
      const payload =
        action === "clear"
          ? { action }
          : { action, connection: clean, ...(sessionKeyArg ? { apiKey: sessionKeyArg } : {}) };
      const res = await callRef.current(payload);
      if (!mounted.current || opSeq.current !== seq) return;
      setBusy(null);
      if (res) onSuccess(res);
    } catch (error) {
      if (!mounted.current || opSeq.current !== seq) return;
      setBusy(null);
      setVerified(false);
      setStatus(null);
      if (action === "models") setModels([]);
      const msg = t("feedback.failed", { error: errorText(error) });
      setFeedback({ variant: "error", text: msg });
      toast.error(msg);
    }
  };

  const handleInspect = () =>
    void runAction("inspect", (res) => {
      setLoadFailed(false);
      setStatus({ configured: res.configured, source: res.source, endpoint: res.endpoint, model: res.model });
      if (!res.configured) setVerified(false);
      setFeedback({
        variant: res.configured ? "default" : "warning",
        text: res.configured ? t("feedback.inspectConfigured") : t("feedback.inspectNotConfigured"),
      });
    });

  const handleFetchModels = () =>
    void runAction("models", (res) => {
      const list = res.models ?? [];
      setModels(list);
      setStatus({ configured: res.configured, source: res.source, endpoint: res.endpoint, model: res.model });
      setFeedback({
        variant: list.length > 0 ? "default" : "warning",
        text: list.length > 0 ? t("api.modelsLoaded", { count: list.length }) : t("api.modelsEmpty"),
      });
    });

  const handleTest = () =>
    void runAction("test", (res) => {
      setLoadFailed(false);
      setStatus({ configured: res.configured, source: res.source, endpoint: res.endpoint, model: res.model });
      setVerified(true);
      const text =
        typeof res.latencyMs === "number"
          ? t("feedback.testPassed", { ms: res.latencyMs })
          : t("feedback.testPassedNoMs");
      setFeedback({ variant: "default", text });
      toast.show(text, { variant: "success" });
    });

  const handleSave = () =>
    void runAction("save", (res) => {
      const sameAsTested = verified && sameConnection(res.connection, form);
      setLoadFailed(false);
      setSaved(res.connection);
      setForm(res.connection);
      setStatus({ configured: res.configured, source: res.source, endpoint: res.endpoint, model: res.model });
      setVerified(sameAsTested);
      setApiKey("");
      setKeyResetEpoch((n) => n + 1);
      setFeedback({ variant: "default", text: t("feedback.saved") });
      toast.show(t("feedback.saved"), { variant: "success" });
    });

  const handleClear = () =>
    void runAction("clear", (res) => {
      setLoadFailed(false);
      setSaved(res.connection);
      setForm(res.connection);
      setStatus({ configured: res.configured, source: res.source, endpoint: res.endpoint, model: res.model });
      setVerified(false);
      setApiKey("");
      setKeyResetEpoch((n) => n + 1);
      setModels([]);
      setFeedback({ variant: "default", text: t("feedback.cleared") });
      toast.show(t("feedback.cleared"), { variant: "success" });
    });

  const badgeLabel = loadFailed
    ? t("statusLoadFailed")
    : verified
      ? t("statusReady")
      : form.type === "follow" && !dirty
        ? t("statusFollow")
        : status?.configured
          ? t("statusConfigured")
          : t("statusUnconfigured");
  const badgeVariant = loadFailed
    ? "warning"
    : verified
      ? "success"
      : form.type === "follow" && !dirty
        ? "muted"
        : status?.configured
          ? "muted"
          : "warning";

  let TextInputComp: typeof pluginUi.TextInput | undefined;
  if (form.type !== "follow") {
    try {
      TextInputComp = pluginUi.TextInput;
    } catch {
      TextInputComp = undefined;
    }
  }
  const fieldStyle = {
    borderWidth: 1,
    borderColor: tokens.borderAccent ?? colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: ui(13),
    color: colors.foreground,
    backgroundColor: colors.surface2,
  };

  return (
    <pluginUi.SettingsSection
      title={t("title")}
      info={t("info")}
      trailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {dirty ? <SectionMeta colors={colors} text={t("unsaved")} tone="warning" /> : null}
          <StatusBadge colors={colors} label={badgeLabel} variant={badgeVariant} />
        </View>
      }
    >
      <pluginUi.SettingsCard>
        {!loaded && busy === "get" ? (
          <CardNote colors={colors} text={t("loading")} loading />
        ) : (
          <>
            <pluginUi.SettingsSelect
              label={t("typeLabel")}
              value={form.type}
              disabled={locked}
              options={[
                { label: t("types.follow"), value: "follow" },
                { label: t("types.cli"), value: "cli" },
                { label: t("types.api"), value: "api" },
              ]}
              onValueChange={(nextType) => {
                if (nextType === form.type) return;
                if (nextType === "follow") changeTarget(FOLLOW);
                else if (nextType === "cli") changeTarget(DEFAULT_CLI);
                else changeTarget(DEFAULT_API);
              }}
            />

            {form.type === "follow" ? (
              <View style={{ paddingVertical: 8, paddingHorizontal: 16 }}>
                <Text testID="connection-follow-note" style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
                  {t("followNote")}
                </Text>
              </View>
            ) : null}

            {form.type === "cli" ? (
              <>
                <pluginUi.SettingsSelect
                  label={t("cli.provider")}
                  value={form.provider}
                  disabled={locked}
                  options={[
                    { label: "Codex", value: "codex" },
                    { label: "Claude Code", value: "claude" },
                  ]}
                  onValueChange={(provider) => changeTarget({ type: "cli", provider })}
                />
                {TextInputComp ? (
                  <View style={{ paddingVertical: 10, paddingHorizontal: 16, gap: 10 }}>
                    <View style={{ gap: 6 }}>
                      <RowText colors={colors} label={t("cli.model")} />
                      <TextInputComp
                        accessibilityLabel={t("cli.model")}
                        value={form.model ?? ""}
                        onChangeText={(model) => updateField({ ...form, model })}
                        editable={!locked}
                        placeholder={t("cli.modelPlaceholder")}
                        placeholderTextColor={colors.foregroundMuted}
                        style={fieldStyle}
                      />
                    </View>
                    <View style={{ gap: 6 }}>
                      <RowText colors={colors} label={t("cli.effort")} />
                      <TextInputComp
                        accessibilityLabel={t("cli.effort")}
                        value={form.effort ?? ""}
                        onChangeText={(effort) => updateField({ ...form, effort })}
                        editable={!locked}
                        placeholder={t("cli.effortPlaceholder")}
                        placeholderTextColor={colors.foregroundMuted}
                        style={fieldStyle}
                      />
                    </View>
                  </View>
                ) : null}
              </>
            ) : null}

            {form.type === "api" ? (
              <>
                <pluginUi.SettingsSelect
                  label={t("api.protocol")}
                  value={form.protocol}
                  disabled={locked}
                  options={[
                    { label: t("api.protocols.responses"), value: "responses" },
                    { label: t("api.protocols.chat"), value: "chat" },
                    { label: t("api.protocols.messages"), value: "messages" },
                  ]}
                  onValueChange={(protocol) =>
                    changeTarget({
                      ...form,
                      protocol,
                      auth: protocol === "messages" ? "x-api-key" : "bearer",
                    })
                  }
                />
                {TextInputComp ? (
                  <View style={{ paddingVertical: 10, paddingHorizontal: 16, gap: 10 }}>
                    <View style={{ gap: 6 }}>
                      <RowText
                        colors={colors}
                        label={t("api.baseUrl")}
                        error={finalEndpoint.invalid ? t("api.invalidUrl") : null}
                      />
                      <TextInputComp
                        accessibilityLabel={t("api.baseUrl")}
                        value={form.baseUrl}
                        onChangeText={(baseUrl) => changeTarget({ ...form, baseUrl })}
                        editable={!locked}
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholder={t("api.baseUrlPlaceholder")}
                        placeholderTextColor={colors.foregroundMuted}
                        style={fieldStyle}
                      />
                      {finalEndpoint.url ? (
                        <Text testID="connection-final-url" style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
                          {`${t("api.finalUrl")}: ${finalEndpoint.url}`}
                        </Text>
                      ) : null}
                    </View>

                    <View style={{ gap: 6 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <RowText colors={colors} label={t("api.model")} />
                        <Button
                          colors={colors}
                          size="xs"
                          variant="outline"
                          label={busy === "models" ? t("api.fetchingModels") : t("api.fetchModels")}
                          loading={busy === "models"}
                          disabled={!canFetchModels}
                          onPress={handleFetchModels}
                        />
                      </View>
                      <TextInputComp
                        accessibilityLabel={t("api.model")}
                        value={form.model}
                        onChangeText={(model) => updateField({ ...form, model })}
                        editable={!locked}
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholder={t("api.modelPlaceholder")}
                        placeholderTextColor={colors.foregroundMuted}
                        style={fieldStyle}
                      />
                      {models.length > 0 ? (
                        <View testID="connection-fetched-models" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          {models.map((item) => {
                            const selected = form.model.trim() === item;
                            return (
                              <Pressable
                                key={item}
                                accessibilityRole="button"
                                accessibilityLabel={item}
                                accessibilityState={{ disabled: locked }}
                                disabled={locked}
                                onPress={() => updateField({ ...form, model: item })}
                                style={{
                                  paddingHorizontal: 8,
                                  paddingVertical: 4,
                                  borderRadius: 8,
                                  borderWidth: 1,
                                  borderColor: selected ? colors.accent : colors.border,
                                  backgroundColor: selected ? colors.accent : colors.surface1,
                                  opacity: locked ? 0.5 : 1,
                                }}
                              >
                                <Text style={{ fontSize: ui(12), color: selected ? colors.accentForeground : colors.foreground }}>
                                  {item}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      ) : null}
                    </View>
                  </View>
                ) : null}

                <pluginUi.SettingsSelect
                  label={t("api.auth")}
                  value={form.auth}
                  disabled={locked}
                  options={[
                    { label: t("api.auths.bearer"), value: "bearer" },
                    { label: t("api.auths.x-api-key"), value: "x-api-key" },
                  ]}
                  onValueChange={(auth) => changeTarget({ ...form, auth })}
                />
                <pluginUi.SettingsSelect
                  label={t("api.credential")}
                  value={form.credential}
                  disabled={locked}
                  options={[
                    { label: t("api.credentials.session"), value: "session" },
                    { label: t("api.credentials.env"), value: "env" },
                  ]}
                  onValueChange={(credential) => changeTarget({ ...form, credential })}
                />

                {form.credential === "session" && TextInputComp ? (
                  <View style={{ paddingVertical: 10, paddingHorizontal: 16, gap: 6 }}>
                    <RowText colors={colors} label={t("api.apiKey")} hint={t("api.apiKeyHint")} />
                    <TextInputComp
                      key={`api-key-${keyResetEpoch}`}
                      accessibilityLabel={t("api.apiKey")}
                      value={apiKey}
                      onChangeText={(next) => {
                        if (locked) return;
                        invalidatePending();
                        setApiKey(next);
                      }}
                      secureTextEntry
                      editable={!locked}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={
                        status?.configured && sameConnection(form, saved)
                          ? t("api.apiKeyConfiguredPlaceholder")
                          : t("api.apiKeyPlaceholder")
                      }
                      placeholderTextColor={colors.foregroundMuted}
                      style={fieldStyle}
                    />
                  </View>
                ) : form.credential === "env" ? (
                  <View style={{ paddingVertical: 10, paddingHorizontal: 16 }}>
                    <Alert colors={colors} variant="default" description={t("api.envGuide")} />
                  </View>
                ) : null}
              </>
            ) : null}

            <View style={{ paddingVertical: 10, paddingHorizontal: 16, gap: 8 }}>
              {safeMetaValue(status?.source) ? (
                <Text testID="connection-source" style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
                  {t("source", { source: safeMetaValue(status?.source)! })}
                </Text>
              ) : null}
              {safeMetaValue(status?.endpoint) ? (
                <Text testID="connection-detected-endpoint" style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
                  {t("detectedEndpoint", { endpoint: safeMetaValue(status?.endpoint)! })}
                </Text>
              ) : null}
              {safeMetaValue(status?.model) ? (
                <Text testID="connection-detected-model" style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
                  {t("detectedModel", { model: safeMetaValue(status?.model)! })}
                </Text>
              ) : null}
              <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("feedback.testCostHint")}</Text>
              {feedback ? (
                <Alert
                  colors={colors}
                  variant={feedback.variant}
                  description={feedback.text}
                  actionLabel={loadFailed ? t("actions.retry") : undefined}
                  onAction={loadFailed ? loadConnection : undefined}
                />
              ) : null}
            </View>
          </>
        )}
      </pluginUi.SettingsCard>

      <SheetActions>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: compact ? "flex-start" : "flex-end" }}>
          <Button
            colors={colors}
            variant="ghost"
            size="sm"
            label={t("actions.clear")}
            loading={busy === "clear"}
            disabled={!canClear}
            onPress={handleClear}
          />
          <Button
            colors={colors}
            variant="outline"
            size="sm"
            label={t("actions.recheck")}
            loading={busy === "inspect"}
            disabled={!canInspect}
            onPress={handleInspect}
          />
          <Button
            colors={colors}
            variant="secondary"
            size="sm"
            label={busy === "test" ? t("actions.testing") : t("actions.test")}
            loading={busy === "test"}
            disabled={!canTest}
            onPress={handleTest}
          />
          <Button
            colors={colors}
            variant="default"
            size="sm"
            label={busy === "save" ? t("actions.saving") : t("actions.save")}
            loading={busy === "save"}
            disabled={!canSave}
            onPress={handleSave}
          />
        </View>
      </SheetActions>
    </pluginUi.SettingsSection>
  );
}
