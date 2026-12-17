import type { PluginTheme } from "@getpaseo/plugin";
import * as pluginClient from "@getpaseo/plugin/client";
import type {
  PluginComposer,
  PluginComposerItemProps,
  PluginComposerPillItemProps,
  PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import * as pluginUi from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Platform, Pressable, Text, View, type TextStyle } from "react-native";
import { BOT_LABEL } from "../../shared/bot";
import { cancelEnhanceRpc, enhanceRpc, type EnhanceMode, type EnhanceQuestion, type EnhanceSettings } from "../../shared/enhance";
import { newUuid } from "../../shared/uuid";
import { isImeComposing, type ComposerKeyEvent } from "../chat/composer/logic";
import { useStrings } from "../i18n";
import { enhanceStrings } from "../i18n/enhance";
import { nativeTokens, placeholderColor, useHover } from "../native";
import { Button } from "../panel/controls";
import { getPluginClient } from "../plugin-client";
import { isProjectBot, useProjectState } from "../project-bots";
import { ui } from "../typography";
import { useBotSettings } from "../useBotSettings";
import {
  acceptEnhance,
  cancelEnhance,
  closeEnhance,
  disposeEnhance,
  enhanceStore,
  isPromptEnhanceable,
  matchAgentPill,
  patchEnhance,
  registerAgentPill,
  resolveEnhanceScope,
  resolveEnhanceSettings,
  restoreView,
  runEnhance,
  startEnhance,
  syncOfficialTarget,
  undoEnhance,
  useEnhanceSession,
  type EnhanceAdapter,
  type EnhanceRpcRunner,
  type EnhanceScope,
  type EnhanceSession,
  type RegisteredAgentPill,
} from "./store";

type Colors = PluginTheme["colors"];
const isWeb = Platform.OS === "web";
const MODES: readonly EnhanceMode[] = ["quick", "smart", "deep"];
const webNoOutline = isWeb ? ({ outlineStyle: "none", outlineWidth: 0 } as unknown as TextStyle) : undefined;

function useEnhanceStrings() {
  return useStrings(enhanceStrings);
}
type EnhanceT = ReturnType<typeof useEnhanceStrings>;

function boxInputStyle(colors: Colors, borderColor: string, extra?: TextStyle): TextStyle {
  return {
    borderWidth: 1,
    borderColor,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: ui(13),
    color: colors.foreground,
    backgroundColor: colors.surface2,
    ...webNoOutline,
    ...extra,
  };
}

export function useEnhanceRunner(): EnhanceRpcRunner {
  const enhance = pluginClient.useRpc(enhanceRpc);
  const cancel = pluginClient.useRpc(cancelEnhanceRpc);
  return useMemo(() => ({ enhance, cancel }), [enhance, cancel]);
}

export function useEnhanceConfig(): EnhanceSettings {
  const { settings } = useBotSettings();
  return resolveEnhanceSettings(settings.status === "ready" ? settings.values.enhance : undefined);
}

export async function triggerEnhanceSession(options: {
  targetKey: string;
  prompt: string;
  scope: EnhanceScope;
  settings: EnhanceSettings;
  runner: EnhanceRpcRunner;
  boundTarget?: string | null;
  toast: { error(message: string): void };
  t: EnhanceT;
}): Promise<boolean> {
  if (!isPromptEnhanceable(options.prompt)) {
    options.toast.error(options.t(options.prompt.trim() ? "panel.promptTooLong" : "button.emptyPrompt"));
    return false;
  }
  await startEnhance(options);
  return true;
}

export async function runEnhanceUndo(options: {
  targetKey: string;
  adapter: EnhanceAdapter;
  toast: { show(message: string, opts?: { variant?: "info" | "success" }): void; error(message: string): void };
  t: EnhanceT;
}): Promise<void> {
  const outcome = await undoEnhance(options.targetKey, options.adapter);
  if (outcome === "restored") options.toast.show(options.t("undo.restored"), { variant: "info" });
  else if (outcome === "diverged") options.toast.error(options.t("undo.diverged"));
  else if (outcome === "invalid") options.toast.error(options.t("panel.targetInvalid"));
}

function useOfficialAdapter(composer: PluginComposer | null, targetToken: string | null): EnhanceAdapter {
  const ref = useRef(composer);
  const tokenRef = useRef(targetToken);
  const mounted = useRef(true);
  ref.current = composer;
  tokenRef.current = targetToken;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return useMemo(
    () => ({
      isValid: () => mounted.current && ref.current !== null && tokenRef.current !== null,
      targetToken: () => tokenRef.current,
      readPrompt: () => ref.current?.prompt ?? "",
      applyPrompt: (nextText: string) => {
        if (!mounted.current || !ref.current || !tokenRef.current) return;
        ref.current.setPrompt(nextText);
        void ref.current.focus().catch(() => {});
      },
    }),
    [],
  );
}

function scopeNotice(t: EnhanceT, scope: EnhanceScope): { text: string; warn: boolean } {
  if (scope.trusted) return { text: t("scope.projectConnected", { project: scope.projectName ?? "" }), warn: false };
  if (scope.reason === "project-disabled" && scope.projectName) return { text: t("scope.projectDisabled", { project: scope.projectName }), warn: true };
  if (scope.reason === "remote-host") return { text: t("scope.remoteHost"), warn: true };
  if (scope.reason === "no-project") return { text: t("scope.noProject"), warn: true };
  if (scope.reason === "unreliable-agent") return { text: t("scope.unreliableAgentHint"), warn: true };
  return { text: t("scope.unreliableMapping"), warn: true };
}

function handleEnter(event: { nativeEvent: unknown; preventDefault?: () => void }, enabled: boolean, submit: () => void) {
  if (!isWeb || !enabled) return;
  const key = event.nativeEvent as ComposerKeyEvent;
  if (isImeComposing(key)) return;
  if (key.key === "Enter" && !key.shiftKey) {
    event.preventDefault?.();
    submit();
  }
}

// ---------------------------------------------------------------- clarification view

function ClarificationView({
  colors,
  questions,
  compact,
  busy,
  onSubmit,
  onSkip,
}: {
  colors: Colors;
  questions: readonly EnhanceQuestion[];
  compact: boolean;
  busy: boolean;
  onSubmit(turns: { question: string; answer: string }[]): void;
  onSkip(): void;
}) {
  const t = useEnhanceStrings();
  const tokens = nativeTokens(colors);
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [custom, setCustom] = useState<Record<number, string>>({});
  const questionsKey = useMemo(() => JSON.stringify(questions), [questions]);

  useEffect(() => {
    setSelected({});
    setCustom({});
  }, [questionsKey]);

  const toggle = (index: number, option: string, multiple: boolean) => {
    setSelected((prev) => {
      const cur = prev[index] ?? [];
      const next = multiple
        ? (cur.includes(option) ? cur.filter((x) => x !== option) : [...cur, option])
        : (cur.includes(option) ? [] : [option]);
      return { ...prev, [index]: next };
    });
    if (!multiple) setCustom((prev) => (prev[index] ? { ...prev, [index]: "" } : prev));
  };

  const answers = questions.flatMap((q, i) => {
    const typed = (custom[i] ?? "").trim();
    const parts = [...(selected[i] ?? []), ...(typed ? [typed] : [])];
    return parts.length > 0 ? [{ question: q.title, answer: parts.join("; ") }] : [];
  });
  const canSubmit = !busy && answers.length > 0;

  return (
    <View style={{ gap: 10 }}>
      <Text style={{ fontSize: ui(12), fontWeight: "600", color: colors.foregroundMuted }}>{t("clarify.title")}</Text>
      {questions.map((q, i) => {
        const picked = selected[i] ?? [];
        const typed = custom[i] ?? "";
        return (
          <View key={`${i}-${q.title}`} style={{ gap: 6, padding: 8, borderRadius: 8, backgroundColor: colors.surface2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <Text style={{ flex: 1, fontSize: ui(13), fontWeight: "500", color: colors.foreground }}>{q.title}</Text>
              <Text style={{ fontSize: ui(11), color: colors.foregroundMuted }}>
                {q.multiple ? t("clarify.multiHint") : t("clarify.singleHint")}
              </Text>
            </View>
            {q.options.length > 0 ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {q.options.map((opt) => {
                  const active = picked.includes(opt);
                  return (
                    <Pressable
                      key={opt}
                      accessibilityRole={q.multiple ? "checkbox" : "radio"}
                      accessibilityLabel={opt}
                      accessibilityState={{ checked: active, disabled: busy }}
                      disabled={busy}
                      onPress={() => toggle(i, opt, q.multiple)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: active ? colors.accent : colors.border,
                        backgroundColor: active ? colors.accent : colors.surface1,
                      }}
                    >
                      <Text style={{ fontSize: ui(12), color: active ? colors.accentForeground : colors.foreground }}>{opt}</Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
            <pluginUi.TextInput
              accessibilityLabel={q.title}
              value={typed}
              onChangeText={(value) => {
                setCustom((prev) => ({ ...prev, [i]: value }));
                if (!q.multiple && value.trim()) setSelected((prev) => ({ ...prev, [i]: [] }));
              }}
              onKeyPress={(e) => handleEnter(e, canSubmit, () => onSubmit(answers))}
              editable={!busy}
              placeholder={t("clarify.customPlaceholder")}
              placeholderTextColor={placeholderColor(colors)}
              style={boxInputStyle(colors, typed ? tokens.borderAccent : colors.border, { backgroundColor: colors.surface1, borderRadius: 6 })}
            />
          </View>
        );
      })}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: compact ? "flex-start" : "flex-end" }}>
        <Button colors={colors} size="xs" variant="outline" label={t("clarify.skip")} disabled={busy} onPress={onSkip} />
        <Button colors={colors} size="xs" variant="default" label={t("clarify.submit")} disabled={!canSubmit} onPress={() => onSubmit(answers)} />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- unified EnhancePanel

export function EnhancePanel({
  colors,
  compact,
  targetKey,
  session,
  scope,
  settings,
  runner,
  adapter,
  deepMode = false,
  onClose,
}: {
  colors: Colors;
  compact: boolean;
  targetKey: string;
  session: EnhanceSession;
  scope: EnhanceScope;
  settings: EnhanceSettings;
  runner: EnhanceRpcRunner;
  adapter?: EnhanceAdapter;
  deepMode?: boolean;
  onClose?(): void;
}) {
  const t = useEnhanceStrings();
  const toast = pluginUi.useToast();
  const tokens = nativeTokens(colors);
  const [refining, setRefining] = useState(false);
  const [note, setNote] = useState("");
  const loading = session.status === "loading";
  const notice = scopeNotice(t, scope);
  const errorText = session.error === "turns_limit" ? t("panel.turnsLimit") : session.error;

  useEffect(() => {
    if (!deepMode && session.status !== "preview") {
      setRefining(false);
      setNote("");
    }
  }, [deepMode, session.status, targetKey]);

  const handleClose = () => {
    closeEnhance(targetKey, runner);
    onClose?.();
  };

  const handleAccept = async (force = false) => {
    if (!adapter) return;
    const outcome = await acceptEnhance(targetKey, adapter, force);
    if (outcome.status === "applied") {
      toast.show(t("undo.applied"), { variant: "success" });
      onClose?.();
    } else if (outcome.status === "invalid") {
      toast.error(t("panel.targetInvalid"));
      handleClose();
    } else if (outcome.status === "blocked" && outcome.reason !== "empty") {
      toast.error(outcome.reason);
    }
  };

  const handleCopy = async () => {
    if (!session.previewText) return;
    try {
      await pluginUi.copyText(session.previewText);
      toast.show(t("panel.copied"), { variant: "success" });
    } catch {
      toast.error(t("panel.copyFailed"));
    }
  };

  const submitNote = async () => {
    const trimmed = note.trim();
    if (!trimmed || loading) return;
    const question = deepMode ? (session.reason || t("deep.defaultQuestion")) : t("panel.continueRefine");
    const ok = await runEnhance({
      targetKey,
      scope,
      settings,
      runner,
      addedTurns: [{ question, answer: trimmed }],
      ...(deepMode ? { mode: "deep", deepOpen: true } : {}),
    });
    if (ok) {
      setNote("");
      setRefining(false);
    }
  };

  const skipOrGenerate = () =>
    void runEnhance({
      targetKey,
      scope,
      settings,
      runner,
      addedTurns: [
        {
          question: session.questions.map((q) => q.title).join(" / ") || session.reason || t("deep.defaultQuestion"),
          answer: deepMode ? t("deep.directPromptAnswer") : t("clarify.skipAnswer"),
        },
      ],
      ...(deepMode ? { mode: "deep", deepOpen: true } : {}),
    });

  const returnToPreview = () =>
    patchEnhance(targetKey, { open: true, deepOpen: false, status: restoreView(session) });

  return (
    <View
      testID={deepMode ? "enhance-deep-modal" : "enhance-panel"}
      style={
        deepMode
          ? { gap: 12 }
          : {
              gap: 10,
              padding: compact ? 10 : 12,
              backgroundColor: colors.surface1,
              borderWidth: 1,
              borderColor: tokens.borderAccent,
              borderRadius: 12,
            }
      }
    >
      {deepMode ? (
        <>
          <View style={{ padding: 10, borderRadius: 8, backgroundColor: colors.surface2, gap: 4 }}>
            <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foregroundMuted }}>{t("deep.originalLabel")}</Text>
            <Text numberOfLines={3} style={{ fontSize: ui(13), color: colors.foreground }}>{session.originalPrompt}</Text>
            {session.reason ? <Text style={{ fontSize: ui(12), color: colors.foregroundMuted, marginTop: 4 }}>{session.reason}</Text> : null}
          </View>
          {session.turns.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: ui(11), fontWeight: "600", color: colors.foregroundMuted }}>{t("deep.historyLabel")}</Text>
              <pluginUi.ScrollView style={{ maxHeight: compact ? 140 : 180 }}>
                <View style={{ gap: 6 }}>
                  {session.turns.map((turn, idx) => (
                    <View key={`${idx}-${turn.question}`} style={{ padding: 8, borderRadius: 8, borderWidth: 1, borderColor: colors.border, gap: 2 }}>
                      <Text style={{ fontSize: ui(12), fontWeight: "500", color: colors.foregroundMuted }}>{turn.question}</Text>
                      <Text style={{ fontSize: ui(13), color: colors.foreground }}>{turn.answer}</Text>
                    </View>
                  ))}
                </View>
              </pluginUi.ScrollView>
            </View>
          ) : null}
        </>
      ) : (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <pluginUi.Icon name="Diamond" size={14} color={colors.accent} />
              <Text style={{ fontSize: ui(13), fontWeight: "600", color: colors.foreground }}>{t("panel.title")}</Text>
              {session.status === "preview" && session.previewKind === "draft" ? (
                <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: colors.surface2 }}>
                  <Text style={{ fontSize: ui(11), color: colors.statusWarning }}>{t("panel.draftBadge")}</Text>
                </View>
              ) : null}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              {MODES.map((mode) => {
                const disabled = loading || (!scope.trusted && mode !== "quick");
                const active = session.mode === mode;
                return (
                  <Pressable
                    key={mode}
                    accessibilityRole="button"
                    accessibilityLabel={t(`modes.${mode}`)}
                    accessibilityState={{ selected: active, disabled }}
                    disabled={disabled}
                    onPress={() => void runEnhance({ targetKey, scope, settings, runner, mode, deepOpen: mode === "deep" })}
                    style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, backgroundColor: active ? colors.accent : colors.surface2, opacity: disabled && !active ? 0.45 : 1 }}
                  >
                    <Text style={{ fontSize: ui(12), color: active ? colors.accentForeground : colors.foreground }}>{t(`modes.${mode}`)}</Text>
                  </Pressable>
                );
              })}
              <Pressable accessibilityRole="button" accessibilityLabel={t("panel.close")} onPress={handleClose} style={{ width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" }}>
                <pluginUi.Icon name="X" size={14} color={colors.foregroundMuted} />
              </Pressable>
            </View>
          </View>
          <View testID="enhance-scope-banner" style={{ paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.surface2, borderWidth: 1, borderColor: notice.warn ? colors.statusWarning : colors.border }}>
            <Text style={{ fontSize: ui(12), color: notice.warn ? colors.statusWarning : colors.foregroundMuted }}>{notice.text}</Text>
          </View>
          {!scope.trusted && session.status === "idle" ? (
            <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
              <Button colors={colors} size="xs" variant="default" icon="Diamond" label={t("scope.explicitQuickAction")} onPress={() => void runEnhance({ targetKey, scope, settings, runner, mode: "quick", deepOpen: false })} />
            </View>
          ) : null}
        </>
      )}

      {loading ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingVertical: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
            <ActivityIndicator size="small" color={colors.accent} />
            <Text style={{ fontSize: ui(13), color: colors.foregroundMuted }}>{t("panel.loading")}</Text>
          </View>
          <Button colors={colors} size="xs" variant="outline" label={t("panel.cancel")} onPress={() => cancelEnhance(targetKey, runner)} />
        </View>
      ) : null}

      {errorText ? (
        <View style={{ gap: 8 }}>
          <Text accessibilityRole="alert" style={{ fontSize: ui(12), color: colors.statusDanger }}>{errorText}</Text>
          {session.status === "error" ? (
            <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
              <Button colors={colors} size="xs" variant="secondary" label={t("panel.retry")} onPress={() => void runEnhance({ targetKey, scope, settings, runner })} />
            </View>
          ) : null}
        </View>
      ) : null}

      {session.status === "clarification" && session.questions.length > 0 ? (
        <ClarificationView
          colors={colors}
          questions={session.questions}
          compact={compact}
          busy={loading}
          onSubmit={(addedTurns) => void runEnhance({ targetKey, scope, settings, runner, addedTurns, ...(deepMode ? { mode: "deep", deepOpen: true } : {}) })}
          onSkip={skipOrGenerate}
        />
      ) : deepMode ? (
        <View style={{ gap: 8 }}>
          <pluginUi.TextInput
            accessibilityLabel={t("deep.title")}
            value={note}
            onChangeText={setNote}
            onKeyPress={(e) => handleEnter(e, !!note.trim() && !loading, () => void submitNote())}
            editable={!loading}
            multiline
            placeholder={t("deep.inputPlaceholder")}
            placeholderTextColor={placeholderColor(colors)}
            style={boxInputStyle(colors, tokens.borderAccent, { minHeight: 72, maxHeight: 140, padding: 10, textAlignVertical: "top" })}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 8 }}>
            <Button colors={colors} size="xs" variant="outline" label={t("deep.returnPreview")} onPress={returnToPreview} />
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button colors={colors} size="xs" variant="secondary" label={t("deep.generateNow")} disabled={loading} onPress={skipOrGenerate} />
              <Button colors={colors} size="xs" variant="default" label={t("deep.send")} disabled={!note.trim() || loading} onPress={() => void submitNote()} />
            </View>
          </View>
        </View>
      ) : null}

      {!deepMode && session.status === "unchanged" ? (
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: ui(13), fontWeight: "500", color: colors.foreground }}>{t("panel.unchangedTitle")}</Text>
          {session.reason ? <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{session.reason}</Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" }}>
            <Button colors={colors} size="xs" variant="secondary" label={t("panel.regenerate")} onPress={() => void runEnhance({ targetKey, scope, settings, runner })} />
            <Button colors={colors} size="xs" variant="outline" label={t("panel.close")} onPress={handleClose} />
          </View>
        </View>
      ) : null}

      {!deepMode && session.status === "preview" ? (
        <View style={{ gap: 8 }}>
          <pluginUi.TextInput
            accessibilityLabel={t("panel.previewLabel")}
            value={session.previewText}
            onChangeText={(previewText) => patchEnhance(targetKey, { previewText })}
            multiline
            placeholder={t("panel.previewPlaceholder")}
            placeholderTextColor={placeholderColor(colors)}
            style={boxInputStyle(colors, colors.border, { width: "100%", minHeight: compact ? 84 : 104, maxHeight: compact ? 160 : 220, padding: 10, textAlignVertical: "top" })}
          />
          {session.overwriteSeenText !== null ? (
            <View testID="enhance-overwrite-warning" style={{ gap: 8, padding: 8, borderRadius: 8, borderWidth: 1, borderColor: colors.statusWarning, backgroundColor: colors.surface2 }}>
              <Text style={{ fontSize: ui(12), color: colors.statusWarning }}>{t("panel.overwriteWarning")}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" }}>
                <Button colors={colors} size="xs" variant="outline" label={t("panel.overwriteKeep")} onPress={() => patchEnhance(targetKey, { overwriteSeenText: null })} />
                <Button colors={colors} size="xs" variant="default" label={t("panel.overwriteConfirm")} onPress={() => void handleAccept(true)} />
              </View>
            </View>
          ) : null}
          {refining ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <pluginUi.TextInput
                accessibilityLabel={t("panel.continueRefine")}
                value={note}
                onChangeText={setNote}
                onKeyPress={(e) => handleEnter(e, !!note.trim() && !loading, () => void submitNote())}
                placeholder={t("panel.refinePlaceholder")}
                placeholderTextColor={placeholderColor(colors)}
                style={boxInputStyle(colors, tokens.borderAccent, { flex: 1 })}
              />
              <Button colors={colors} size="xs" variant="default" label={t("panel.refineSubmit")} disabled={!note.trim() || loading} onPress={() => void submitNote()} />
            </View>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Button colors={colors} size="xs" variant="outline" icon="Copy" label={t("panel.copy")} onPress={() => void handleCopy()} />
              <Button colors={colors} size="xs" variant="outline" icon="RotateCw" label={t("panel.regenerate")} onPress={() => void runEnhance({ targetKey, scope, settings, runner })} />
              <Button colors={colors} size="xs" variant="outline" label={t("panel.continueRefine")} onPress={() => setRefining((v) => !v)} />
              {scope.trusted ? (
                <Button colors={colors} size="xs" variant="outline" label={t("panel.enterDeep")} onPress={() => patchEnhance(targetKey, { open: true, deepOpen: true, mode: "deep", overwriteSeenText: null })} />
              ) : null}
            </View>
            <Button colors={colors} size="xs" variant="default" icon="Check" label={t("panel.accept")} disabled={!session.previewText.trim()} onPress={() => void handleAccept(false)} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

export function DeepDiscussionModal(props: {
  colors: Colors;
  compact: boolean;
  targetKey: string;
  session: EnhanceSession;
  scope: EnhanceScope;
  settings: EnhanceSettings;
  runner: EnhanceRpcRunner;
}) {
  const t = useEnhanceStrings();
  if (!props.session.deepOpen) return null;
  return (
    <pluginUi.Modal
      title={t("deep.title")}
      open={props.session.deepOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          patchEnhance(props.targetKey, { open: true, deepOpen: false, status: restoreView(props.session) });
        }
      }}
    >
      <pluginUi.Modal.Content>
        <EnhancePanel {...props} deepMode />
      </pluginUi.Modal.Content>
    </pluginUi.Modal>
  );
}

export function EnhanceUndoBar({
  colors,
  targetKey,
  session,
  currentPrompt,
  adapter,
}: {
  colors: Colors;
  targetKey: string;
  session: EnhanceSession;
  currentPrompt: string;
  adapter: EnhanceAdapter;
}) {
  const t = useEnhanceStrings();
  const toast = pluginUi.useToast();
  if (!session.undo || currentPrompt !== session.undo.afterText) return null;
  return (
    <View testID="enhance-undo-bar" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}>
      <Text style={{ flex: 1, fontSize: ui(12), color: colors.foregroundMuted }}>{t("undo.applied")}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Button colors={colors} size="xs" variant="secondary" icon="Undo2" label={t("undo.action")} onPress={() => void runEnhanceUndo({ targetKey, adapter, toast, t })} />
        <Pressable accessibilityRole="button" accessibilityLabel={t("panel.close")} onPress={() => patchEnhance(targetKey, { undo: null })} style={{ width: 22, height: 22, alignItems: "center", justifyContent: "center" }}>
          <pluginUi.Icon name="X" size={12} color={colors.foregroundMuted} />
        </Pressable>
      </View>
    </View>
  );
}

export function BotsEnhanceButton({
  colors,
  iconSize,
  disabled,
  active,
  onPress,
}: {
  colors: Colors;
  iconSize: number;
  disabled: boolean;
  active: boolean;
  onPress(): void;
}) {
  const t = useEnhanceStrings();
  const { hovered, hoverProps } = useHover();
  return (
    <Pressable
      testID="bots-enhance-button"
      accessibilityRole="button"
      accessibilityLabel={t("button.title")}
      disabled={disabled}
      onPress={onPress}
      {...hoverProps}
      style={{ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: active || hovered ? colors.surface2 : "transparent", opacity: disabled ? 0.5 : 1 }}
    >
      <pluginUi.Icon name="Diamond" size={iconSize} color={active || hovered ? colors.accent : colors.foregroundMuted} />
    </Pressable>
  );
}

// ---------------------------------------------------------------- Official Composer adapters

const officialAgentKey = (hostId: string, agentId: string) => `official:${hostId}:agent:${agentId}`;

function useOfficialAgentEnv(hostId: string, agentId: string, workspaceId: string, queryEnabled: boolean) {
  const targetKey = officialAgentKey(hostId, agentId);
  const session = useEnhanceSession(targetKey);
  const runner = useEnhanceRunner();
  const settings = useEnhanceConfig();
  const { composer, token } = syncOfficialTarget(targetKey, pluginClient.useComposers({ agentId }));
  const workspace = pluginClient.useWorkspace(workspaceId);
  const projectState = useProjectState(queryEnabled);
  const adapter = useOfficialAdapter(composer, token);
  const scope = useMemo(
    () =>
      resolveEnhanceScope({
        workspaceId,
        agentId,
        expectedProjectId: workspace?.projectId ?? null,
        background: workspace?.background,
        projectState: projectState.data,
      }),
    [workspaceId, agentId, workspace, projectState.data],
  );
  return { targetKey, session, runner, settings, composer, targetToken: token, adapter, scope };
}

function OfficialAgentEnhancePopover({ workspaceId, agentId, host, theme, layout, close }: PluginComposerPillPopoverProps) {
  const env = useOfficialAgentEnv(host.id, agentId, workspaceId, true);
  useEffect(() => {
    if (!env.session.open || env.session.deepOpen) close();
  }, [env.session.open, env.session.deepOpen, close]);

  if (!env.session.open || env.session.deepOpen) return null;
  return (
    <View style={{ width: layout.compact ? "100%" : 420, maxWidth: "100%" }}>
      <EnhancePanel colors={theme.colors} compact={layout.compact} {...env} onClose={close} />
    </View>
  );
}

/** Always-available verified native agent pill entry above official agent composers. */
export function OfficialComposerEnhancePill({ host, workspaceId, agentId, openPopover, theme, layout }: PluginComposerPillItemProps) {
  const t = useEnhanceStrings();
  const toast = pluginUi.useToast();
  const { settings: botSettingsState } = useBotSettings();
  const enabled = resolveEnhanceSettings(botSettingsState.status === "ready" ? botSettingsState.values.enhance : undefined).enabled;
  const env = useOfficialAgentEnv(host.id, agentId, workspaceId, enabled);
  const agent = pluginClient.useAgent(agentId);
  const botId = agent?.labels?.[BOT_LABEL] ?? null;
  const projectBotChat = isProjectBot(
    botId && botSettingsState.status === "ready" ? botSettingsState.values.bots.find((b) => b.id === botId) : null,
  );
  const openPopoverRef = useRef(openPopover);
  openPopoverRef.current = openPopover;

  useEffect(() => {
    const pill: RegisteredAgentPill = {
      hostId: host.id,
      agentId,
      workspaceId,
      isProjectBot: projectBotChat,
      openPopover: (Content) => openPopoverRef.current(Content),
    };
    return registerAgentPill(pill);
  }, [host.id, agentId, workspaceId, projectBotChat]);

  const prevDeep = useRef(env.session.deepOpen);
  useEffect(() => {
    if (prevDeep.current && !env.session.deepOpen && env.session.open) openPopoverRef.current(OfficialAgentEnhancePopover);
    prevDeep.current = env.session.deepOpen;
  }, [env.session.deepOpen, env.session.open]);

  if (!enabled || projectBotChat) return null;

  const targetMatched = !env.session.boundTarget || env.targetToken === env.session.boundTarget;
  const undoAvailable = targetMatched && !!env.session.undo && !!env.composer && env.composer.prompt === env.session.undo.afterText;
  const pillLabel =
    env.session.status === "loading"
      ? t("button.busy")
      : env.session.open && env.session.status === "clarification"
        ? t("button.clarifyNeeded")
        : env.session.open && env.session.status === "preview"
          ? t("button.previewReady")
          : t("button.title");

  const onPillPress = async () => {
    if (env.session.deepOpen) return;
    if (env.session.open) {
      openPopoverRef.current(OfficialAgentEnhancePopover);
      return;
    }
    if (!env.composer || !env.targetToken) {
      toast.error(t("panel.targetInvalid"));
      return;
    }
    const willOpenDeep = env.scope.trusted && env.settings.mode === "deep";
    if (!willOpenDeep && isPromptEnhanceable(env.composer.prompt)) {
      openPopoverRef.current(OfficialAgentEnhancePopover);
    }
    await triggerEnhanceSession({
      targetKey: env.targetKey,
      prompt: env.composer.prompt,
      scope: env.scope,
      settings: env.settings,
      runner: env.runner,
      boundTarget: env.targetToken,
      toast,
      t,
    });
  };

  return (
    <>
      <pluginUi.ComposerPill icon="Diamond" label={pillLabel} onPress={() => void onPillPress()} />
      {undoAvailable ? (
        <pluginUi.ComposerPill icon="Undo2" label={t("button.undoAvailable")} onPress={() => void runEnhanceUndo({ targetKey: env.targetKey, adapter: env.adapter, toast, t })} />
      ) : null}
      <DeepDiscussionModal colors={theme.colors} compact={layout.compact} {...env} />
    </>
  );
}

/** Official composer toolbar ◇ button with per-instance isolation for unbound/unmatched inputs. */
export function OfficialComposerEnhanceButton({ host, theme, layout }: PluginComposerItemProps) {
  const t = useEnhanceStrings();
  const toast = pluginUi.useToast();
  const composer = pluginClient.useComposer();
  const runner = useEnhanceRunner();
  const settings = useEnhanceConfig();
  const projectState = useProjectState(settings.enabled);
  const instanceIdRef = useRef("");
  if (!instanceIdRef.current) instanceIdRef.current = newUuid();

  const matchedKey = useSyncExternalStore(
    enhanceStore.subscribe,
    () => {
      const client = getPluginClient();
      const m = matchAgentPill(host.id, composer, client?.composers?.bind(client));
      return m ? `${m.agentId}:${m.workspaceId}:${m.isProjectBot ? "1" : "0"}` : "";
    },
    () => "",
  );
  const matchedPill = useMemo(() => {
    const client = getPluginClient();
    return matchAgentPill(host.id, composer, client?.composers?.bind(client));
  }, [host.id, composer, matchedKey]);

  const targetKey = matchedPill
    ? officialAgentKey(host.id, matchedPill.agentId)
    : `official:${host.id}:${composer.context}:inst:${instanceIdRef.current}`;
  const session = useEnhanceSession(targetKey);
  const { composer: trackedComposer, token } = syncOfficialTarget(targetKey, [composer]);
  const workspace = pluginClient.useWorkspace(matchedPill?.workspaceId ?? "__none__");
  const adapter = useOfficialAdapter(trackedComposer, token);

  useEffect(() => {
    if (matchedPill) return;
    return () => disposeEnhance(targetKey, runner);
  }, [matchedPill, targetKey, runner]);

  const scope = useMemo(
    () =>
      resolveEnhanceScope({
        workspaceId: matchedPill?.workspaceId ?? null,
        agentId: matchedPill?.agentId ?? null,
        expectedProjectId: matchedPill ? (workspace?.projectId ?? null) : null,
        background: matchedPill ? workspace?.background : undefined,
        unreliableReason: matchedPill ? undefined : (composer.context === "agent" ? "unreliable-agent" : "unreliable-mapping"),
        projectState: projectState.data,
      }),
    [matchedPill, composer.context, workspace, projectState.data],
  );

  if (!settings.enabled || matchedPill?.isProjectBot) return null;

  const onPress = async () => {
    const willOpenDeep = scope.trusted && settings.mode === "deep";
    if (matchedPill && !willOpenDeep && isPromptEnhanceable(composer.prompt)) {
      matchedPill.openPopover(OfficialAgentEnhancePopover);
    }
    await triggerEnhanceSession({ targetKey, prompt: composer.prompt, scope, settings, runner, boundTarget: token, toast, t });
  };

  const showFallbackModal = !matchedPill && session.open && !session.deepOpen;
  const targetMatched = !session.boundTarget || token === session.boundTarget;
  const fallbackUndo = !matchedPill && targetMatched && !!session.undo && composer.prompt === session.undo.afterText;

  return (
    <>
      <pluginUi.Action icon="Diamond" title={t("button.title")} onPress={onPress} />
      {fallbackUndo ? (
        <pluginUi.Action icon="Undo2" title={t("button.undoAvailable")} onPress={() => void runEnhanceUndo({ targetKey, adapter, toast, t })} />
      ) : null}
      {showFallbackModal ? (
        <pluginUi.Modal
          title={t("panel.title")}
          open={showFallbackModal}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) closeEnhance(targetKey, runner);
          }}
        >
          <pluginUi.Modal.Content>
            <EnhancePanel colors={theme.colors} compact={layout.compact} targetKey={targetKey} session={session} scope={scope} settings={settings} runner={runner} adapter={adapter} />
          </pluginUi.Modal.Content>
        </pluginUi.Modal>
      ) : null}
    </>
  );
}

export function EnhanceSettingsSection({
  value,
  onChange,
}: {
  value: EnhanceSettings;
  onChange(patch: Partial<EnhanceSettings>): void;
}) {
  const t = useEnhanceStrings();
  return (
    <pluginUi.SettingsSection title={t("settings.title")} info={t("settings.info")}>
      <pluginUi.SettingsCard>
        <pluginUi.SettingsSwitch label={t("settings.enabled")} hint={t("settings.enabledHint")} value={value.enabled} onValueChange={(enabled) => onChange({ enabled })} />
        <pluginUi.SettingsSelect
          label={t("settings.mode")}
          hint={t("settings.modeHint")}
          value={value.mode}
          disabled={!value.enabled}
          options={[
            { label: t("modes.quick"), value: "quick" },
            { label: t("modes.smart"), value: "smart" },
            { label: t("modes.deep"), value: "deep" },
          ]}
          onValueChange={(mode) => onChange({ mode })}
        />
        <pluginUi.SettingsSwitch label={t("settings.history")} hint={t("settings.historyHint")} value={value.history} disabled={!value.enabled} onValueChange={(history) => onChange({ history })} />
        <pluginUi.SettingsSwitch label={t("settings.research")} hint={t("settings.researchHint")} value={value.research} disabled={!value.enabled} onValueChange={(research) => onChange({ research })} />
      </pluginUi.SettingsCard>
    </pluginUi.SettingsSection>
  );
}
