import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView, SettingsCard, SettingsSection, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { SOUL_MAX_BYTES, utf8Bytes, type Library } from "../shared/bot";
import { mcpServerTested, mcpTarget } from "../shared/library";
import { projectTemplateRpc, projectToggleRpc, type ProjectTemplate } from "../shared/project-bots";
import { useBotHost, useProviders, type LocalHost } from "./data";
import { ConnectionSettings } from "./enhance/ConnectionSettings";
import { useStrings } from "./i18n";
import { projectStrings } from "./i18n/projects";
import { CONTENT_MAX_WIDTH, errorText, nativeTokens, useHover } from "./native";
import { Alert, Button, CardNote, FormTextArea, RowText, SearchField, SectionLink, SectionMeta, SheetActions, StatusBadge, Switch } from "./panel/controls";
import { PROJECT_STATE_QUERY_KEY, useProjectState, type ProjectSummary, type ProjectWorkspaceSummary } from "./project-bots";
import { ui } from "./typography";
import { tooltip } from "./ui/Tooltip";

type Colors = PluginTheme["colors"];

const kb = (bytes: number) => (bytes / 1000).toFixed(1);
const shortenHome = (directory: string) => directory.replace(/^\/(?:Users|home)\/[^/]+/, "~");

function dedupe(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function normalizeTemplate(template: ProjectTemplate): ProjectTemplate {
  return {
    soul: template.soul,
    provider: template.provider.trim(),
    model: template.model?.trim() || null,
    thinkingOptionId: template.thinkingOptionId?.trim() || null,
    skillIds: dedupe(template.skillIds),
    mcpServerIds: dedupe(template.mcpServerIds),
  };
}

function templatesEqual(a: ProjectTemplate, b: ProjectTemplate): boolean {
  return JSON.stringify(normalizeTemplate(a)) === JSON.stringify(normalizeTemplate(b));
}

export interface ProjectBotsManagerProps {
  colors: Colors;
  localHost: LocalHost;
  library: Library;
  compact?: boolean;
  focusProjectId?: string;
  notice?: string;
  onOpenLibrary?: () => void;
  onOpenWorkspace?: (project: ProjectSummary, workspace: ProjectWorkspaceSummary) => Promise<void>;
  onSettingsRefresh?: () => Promise<void> | void;
}

/**
 * Reusable compact Prompt Architect manager: global template editor + per-project toggle
 * and workspace launcher. Embedded inside Bots (`ProjectBotsView`) and Plugin Settings.
 */
export function ProjectBotsManager({
  colors,
  localHost,
  library,
  compact = false,
  focusProjectId,
  notice,
  onOpenLibrary,
  onOpenWorkspace,
  onSettingsRefresh,
}: ProjectBotsManagerProps) {
  const t = useStrings(projectStrings);
  const toast = useToast();
  const queryClient = useQueryClient();
  const state = useProjectState();
  const saveTemplate = useRpc(projectTemplateRpc);
  const toggleProject = useRpc(projectToggleRpc);
  const providers = useProviders(useBotHost(null, localHost));

  const [draft, setDraft] = useState<ProjectTemplate | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [toggling, setToggling] = useState<Record<string, boolean>>({});
  const [openingKey, setOpeningKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [showTools, setShowTools] = useState(false);

  const serverTemplate = state.data?.template ?? null;
  const currentTemplate = draft ?? serverTemplate;

  // Keep draft aligned when server state loads or after a clean save.
  useEffect(() => {
    if (!serverTemplate) return;
    setDraft((existing) => (existing && !templatesEqual(existing, serverTemplate) ? existing : null));
  }, [serverTemplate]);

  const dirty = !!serverTemplate && !!draft && !templatesEqual(draft, serverTemplate);
  const soulBytes = currentTemplate ? utf8Bytes(currentTemplate.soul) : 0;
  const soulEmpty = !!currentTemplate && !currentTemplate.soul.trim();
  const soulOverLimit = soulBytes > SOUL_MAX_BYTES;
  const providerEmpty = !!currentTemplate && !currentTemplate.provider.trim();
  const canSaveTemplate = !!currentTemplate && dirty && !soulEmpty && !soulOverLimit && !providerEmpty && !savingTemplate;

  const providerEntry = providers.data?.find((entry) => entry.provider === currentTemplate?.provider);
  const models = (providerEntry?.models ?? []).filter((model) => model.isSelectable !== false);
  const defaultModel = models.find((model) => model.isDefault) ?? models[0];
  const activeModel = models.find((model) => model.id === currentTemplate?.model) ?? defaultModel;
  const thinkingOptions = activeModel?.thinkingOptions ?? [];
  const defaultModelLabel = defaultModel
    ? t("template.modelDefaultNamed", { model: defaultModel.label })
    : t("template.modelDefault");

  const providerOptions = useMemo(() => {
    const list = (providers.data ?? []).map((entry) => ({
      label: (entry.label ?? entry.provider) + (entry.status === "ready" ? "" : ` (${entry.status})`),
      value: entry.provider,
    }));
    if (currentTemplate?.provider && !list.some((entry) => entry.value === currentTemplate.provider)) {
      list.unshift({ label: currentTemplate.provider, value: currentTemplate.provider });
    }
    return list;
  }, [providers.data, currentTemplate?.provider]);

  const updateDraft = (patch: Partial<ProjectTemplate>) => {
    setDraft((existing) => {
      const base = existing ?? serverTemplate;
      return base ? { ...base, ...patch } : null;
    });
  };

  const toggleLibraryId = (field: "skillIds" | "mcpServerIds", id: string, on: boolean) => {
    setDraft((existing) => {
      const base = existing ?? serverTemplate;
      if (!base) return null;
      const list = base[field];
      const next = on ? dedupe([...list, id]) : list.filter((entry) => entry !== id);
      return { ...base, [field]: next };
    });
  };

  const handleSaveTemplate = async () => {
    if (!currentTemplate || !canSaveTemplate) return;
    setSavingTemplate(true);
    try {
      const normalized = normalizeTemplate(currentTemplate);
      const result = await saveTemplate({ template: normalized });
      if (!result.ok) throw new Error(t("template.saveFailed", { error: "" }));
      setDraft(null);
      await queryClient.invalidateQueries({ queryKey: PROJECT_STATE_QUERY_KEY });
      await onSettingsRefresh?.();
      toast.show(t("template.saved"), { variant: "success" });
    } catch (error) {
      toast.error(t("template.saveFailed", { error: errorText(error) }));
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleToggleProject = async (project: ProjectSummary, enabled: boolean) => {
    if (toggling[project.projectId]) return;
    setToggling((prev) => ({ ...prev, [project.projectId]: true }));
    try {
      const result = await toggleProject({ projectId: project.projectId, enabled });
      if (!result.ok) throw new Error("Failed");
      await queryClient.invalidateQueries({ queryKey: PROJECT_STATE_QUERY_KEY });
      await onSettingsRefresh?.();
      toast.show(t(enabled ? "projects.toggledOn" : "projects.toggledOff", { name: project.name }), { variant: "success" });
    } catch (error) {
      toast.error(t("projects.toggleFailed", { error: errorText(error) }));
      void state.refetch();
    } finally {
      setToggling((prev) => {
        const next = { ...prev };
        delete next[project.projectId];
        return next;
      });
    }
  };

  const handleOpenWorkspace = async (project: ProjectSummary, workspace: ProjectWorkspaceSummary) => {
    if (!onOpenWorkspace || !project.enabled || openingKey) return;
    const key = `${project.projectId}:${workspace.workspaceId}`;
    setOpeningKey(key);
    try {
      await onOpenWorkspace(project, workspace);
    } catch (error) {
      toast.error(t("projects.openFailed", { error: errorText(error) }));
    } finally {
      setOpeningKey(null);
    }
  };

  if (state.isLoading && !state.data) {
    return (
      <SettingsCard>
        <CardNote colors={colors} text={t("loading")} loading />
      </SettingsCard>
    );
  }

  if (state.isError && !state.data) {
    return (
      <Alert
        colors={colors}
        variant="error"
        title={t("loadError")}
        description={errorText(state.error)}
        actionLabel={t("retry")}
        onAction={() => void state.refetch()}
      />
    );
  }

  const projects = state.data?.projects ?? [];
  const needle = query.trim().toLocaleLowerCase();
  const filteredProjects = needle
    ? projects.filter((project) =>
        `${project.name} ${project.workspaces.map((ws) => `${ws.name} ${ws.directory}`).join(" ")}`.toLocaleLowerCase().includes(needle),
      )
    : projects;
  const focusedProject = focusProjectId ? projects.find((entry) => entry.projectId === focusProjectId) : undefined;
  const selectedToolCount = (currentTemplate?.skillIds.length ?? 0) + (currentTemplate?.mcpServerIds.length ?? 0);

  return (
    <View style={{ gap: compact ? 16 : 20 }}>
      {notice === "disabled" ? (
        <Alert
          colors={colors}
          variant="warning"
          description={
            focusedProject
              ? t("disabledNotice", { project: focusedProject.name })
              : t("disabledNoticeGeneric")
          }
        />
      ) : null}

      {currentTemplate ? (
        <SettingsSection
          title={t("template.title")}
          info={t("template.info")}
          trailing={
            dirty ? (
              <SectionMeta colors={colors} text={t("template.unsaved")} tone="warning" />
            ) : (
              <SectionMeta
                colors={colors}
                text={`${kb(soulBytes)} / ${SOUL_MAX_BYTES / 1000} KB`}
                tone={soulOverLimit ? "danger" : undefined}
              />
            )
          }
        >
          <SettingsCard>
            <SettingsSelect
              label={t("template.provider")}
              error={providerEmpty ? t("template.providerRequired") : null}
              value={currentTemplate.provider || t("template.providerPlaceholder")}
              disabled={providers.isLoading || savingTemplate}
              options={providerOptions}
              onValueChange={(provider) => updateDraft({ provider, model: null, thinkingOptionId: null })}
            />
            <SettingsSelect
              label={t("template.model")}
              value={providerEntry ? (currentTemplate.model ?? "") : (currentTemplate.model ?? "")}
              disabled={!providerEntry || savingTemplate}
              options={
                providerEntry
                  ? [{ label: defaultModelLabel, value: "" }, ...models.map((entry) => ({ label: entry.label, value: entry.id }))]
                  : [{ label: t("template.modelDefault"), value: "" }]
              }
              onValueChange={(value) => updateDraft({ model: value || null, thinkingOptionId: null })}
            />
            {thinkingOptions.length > 0 ? (
              <SettingsSelect
                label={t("template.thinking")}
                value={currentTemplate.thinkingOptionId ?? ""}
                disabled={savingTemplate}
                options={[{ label: t("template.default"), value: "" }, ...thinkingOptions.map((option) => ({ label: option.label, value: option.id }))]}
                onValueChange={(value) => updateDraft({ thinkingOptionId: value || null })}
              />
            ) : null}
            <View style={{ paddingVertical: 12, paddingHorizontal: 16, gap: 8 }}>
              <RowText
                colors={colors}
                label={t("template.soulLabel")}
                hint={t("template.soulHint")}
                error={soulEmpty ? t("template.soulRequired") : soulOverLimit ? t("template.soulOverLimit", { max: SOUL_MAX_BYTES / 1000 }) : null}
              />
              <FormTextArea
                colors={colors}
                accessibilityLabel={t("template.soulLabel")}
                value={currentTemplate.soul}
                onChangeText={(soul) => updateDraft({ soul })}
                editable={!savingTemplate}
                minHeight={compact ? 120 : 140}
                placeholder={t("template.soulPlaceholder")}
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t("template.skills")} & ${t("template.mcpServers")}`}
              accessibilityState={{ expanded: showTools }}
              onPress={() => setShowTools((open) => !open)}
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 12, paddingHorizontal: 16, gap: 12 }}
            >
              <RowText
                colors={colors}
                label={`${t("template.skills")} · ${t("template.mcpServers")}`}
                hint={selectedToolCount > 0 ? `${currentTemplate.skillIds.length} / ${currentTemplate.mcpServerIds.length}` : t("template.skillsHint")}
              />
              <Icon name={showTools ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
            </Pressable>
            {showTools ? (
              <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 12 }}>
                <View style={{ gap: 6 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ fontSize: ui(12), fontWeight: "500", color: colors.foregroundMuted }}>{t("template.skills")}</Text>
                    {onOpenLibrary ? <SectionLink colors={colors} icon="ArrowUpRight" label={t("template.manageLibrary")} onPress={() => onOpenLibrary()} /> : null}
                  </View>
                  {library.skills.length === 0 ? (
                    <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("template.noSkills")}</Text>
                  ) : (
                    library.skills.map((skill) => {
                      const usable = skill.enabled && skill.reviewedSha !== null;
                      const selected = currentTemplate.skillIds.includes(skill.id);
                      const hint = usable
                        ? skill.description || skill.source
                        : skill.reviewedSha === null
                          ? t("template.needsReview")
                          : t("template.turnedOff");
                      return (
                        <View key={skill.id} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 4 }}>
                          <RowText colors={colors} label={skill.id} hint={hint} hintLines={1} />
                          <Switch
                            colors={colors}
                            label={t("template.useItem", { name: skill.id })}
                            value={usable && selected}
                            disabled={(!usable && !selected) || savingTemplate}
                            onValueChange={(on) => toggleLibraryId("skillIds", skill.id, on)}
                          />
                        </View>
                      );
                    })
                  )}
                </View>
                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: ui(12), fontWeight: "500", color: colors.foregroundMuted }}>{t("template.mcpServers")}</Text>
                  {library.mcpServers.length === 0 ? (
                    <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("template.noMcp")}</Text>
                  ) : (
                    library.mcpServers.map((server) => {
                      const usable = server.enabled;
                      const selected = currentTemplate.mcpServerIds.includes(server.id);
                      const hint = usable
                        ? server.description || mcpTarget(server.config)
                        : mcpServerTested(server)
                          ? t("template.turnedOff")
                          : t("template.needsTest");
                      return (
                        <View key={server.id} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 4 }}>
                          <RowText colors={colors} label={server.name} hint={hint} hintLines={1} />
                          <Switch
                            colors={colors}
                            label={t("template.useItem", { name: server.name })}
                            value={usable && selected}
                            disabled={(!usable && !selected) || savingTemplate}
                            onValueChange={(on) => toggleLibraryId("mcpServerIds", server.id, on)}
                          />
                        </View>
                      );
                    })
                  )}
                </View>
              </View>
            ) : null}
          </SettingsCard>
          <SheetActions>
            <Button
              colors={colors}
              variant="ghost"
              size="sm"
              label={t("template.reset")}
              disabled={!dirty || savingTemplate}
              onPress={() => setDraft(null)}
            />
            <Button
              colors={colors}
              variant="default"
              size="sm"
              label={savingTemplate ? t("template.saving") : t("template.save")}
              loading={savingTemplate}
              disabled={!canSaveTemplate}
              onPress={() => void handleSaveTemplate()}
            />
          </SheetActions>
        </SettingsSection>
      ) : null}

      <ConnectionSettings colors={colors} compact={compact} />

      <SettingsSection title={t("projects.title")} info={t("projects.info")}>
        {projects.length > 5 ? (
          <View style={{ marginBottom: 8 }}>
            <SearchField colors={colors} value={query} onChangeText={setQuery} placeholder={t("projects.searchPlaceholder")} />
          </View>
        ) : null}
        {filteredProjects.length === 0 ? (
          <SettingsCard>
            <CardNote colors={colors} text={projects.length === 0 ? t("projects.empty") : t("projects.emptyMatch")} />
          </SettingsCard>
        ) : (
          <View style={{ gap: 10 }}>
            {filteredProjects.map((project) => (
              <ProjectCard
                key={project.projectId}
                colors={colors}
                project={project}
                highlighted={project.projectId === focusProjectId}
                toggling={!!toggling[project.projectId]}
                openingKey={openingKey}
                canOpen={!!onOpenWorkspace}
                onToggle={(enabled) => void handleToggleProject(project, enabled)}
                onOpenWorkspace={(workspace) => void handleOpenWorkspace(project, workspace)}
              />
            ))}
          </View>
        )}
      </SettingsSection>
    </View>
  );
}

function ProjectCard({
  colors,
  project,
  highlighted,
  toggling,
  openingKey,
  canOpen,
  onToggle,
  onOpenWorkspace,
}: {
  colors: Colors;
  project: ProjectSummary;
  highlighted: boolean;
  toggling: boolean;
  openingKey: string | null;
  canOpen: boolean;
  onToggle(enabled: boolean): void;
  onOpenWorkspace(workspace: ProjectWorkspaceSummary): void;
}) {
  const t = useStrings(projectStrings);
  return (
    <View
      testID={`project-card-${project.projectId}`}
      style={{
        borderRadius: 12,
        borderWidth: 1,
        borderColor: highlighted ? colors.accent : colors.border,
        backgroundColor: colors.surface1,
        overflow: "hidden",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12, paddingHorizontal: 14 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: ui(14), fontWeight: "500", color: colors.foreground }}>
              {project.name}
            </Text>
            <StatusBadge
              colors={colors}
              label={project.enabled ? t("projects.enabled") : t("projects.disabled")}
              variant={project.enabled ? "success" : "muted"}
            />
          </View>
          <Text numberOfLines={1} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
            {t("projects.workspaceCount", { count: project.workspaces.length })}
          </Text>
        </View>
        <Switch
          colors={colors}
          label={t("projects.toggleLabel", { name: project.name })}
          value={project.enabled}
          disabled={toggling}
          onValueChange={onToggle}
        />
      </View>

      {project.enabled ? (
        <View style={{ borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface0 }}>
          {project.workspaces.length === 0 ? (
            <Text style={{ paddingVertical: 10, paddingHorizontal: 14, fontSize: ui(12), color: colors.foregroundMuted }}>
              {t("projects.noWorkspaces")}
            </Text>
          ) : (
            project.workspaces.map((workspace, index) => {
              const key = `${project.projectId}:${workspace.workspaceId}`;
              const opening = openingKey === key;
              return (
                <WorkspaceRow
                  key={workspace.workspaceId}
                  colors={colors}
                  workspace={workspace}
                  divider={index > 0}
                  canOpen={canOpen}
                  opening={opening}
                  disabled={!!openingKey && !opening}
                  onOpen={() => onOpenWorkspace(workspace)}
                />
              );
            })
          )}
        </View>
      ) : (
        <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 8, paddingHorizontal: 14, backgroundColor: colors.surface0 }}>
          <Text style={{ fontSize: ui(12), color: colors.foregroundMuted }}>{t("projects.disabledHint")}</Text>
        </View>
      )}
    </View>
  );
}

function WorkspaceRow({
  colors,
  workspace,
  divider,
  canOpen,
  opening,
  disabled,
  onOpen,
}: {
  colors: Colors;
  workspace: ProjectWorkspaceSummary;
  divider: boolean;
  canOpen: boolean;
  opening: boolean;
  disabled: boolean;
  onOpen(): void;
}) {
  const t = useStrings(projectStrings);
  const { hovered, hoverProps } = useHover();
  return (
    <View
      testID={`project-workspace-${workspace.workspaceId}`}
      {...hoverProps}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingVertical: 8,
        paddingHorizontal: 14,
        borderTopWidth: divider ? 1 : 0,
        borderTopColor: colors.border,
        backgroundColor: hovered ? colors.surface1 : "transparent",
      }}
    >
      <Icon name="MessageSquare" size={14} color={colors.foregroundMuted} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: ui(13), color: colors.foreground }}>
          {workspace.name}
        </Text>
        <Text numberOfLines={1} style={{ fontSize: ui(12), color: colors.foregroundMuted }}>
          {shortenHome(workspace.directory)}
        </Text>
      </View>
      {canOpen ? (
        <Button
          colors={colors}
          variant="secondary"
          size="xs"
          label={opening ? t("projects.opening") : t("projects.open")}
          loading={opening}
          disabled={disabled}
          onPress={onOpen}
        />
      ) : null}
    </View>
  );
}

export interface ProjectBotsViewProps extends ProjectBotsManagerProps {
  compact: boolean;
  hostHeader?: boolean;
  bottomInset: number;
  onBack?: () => void;
}

/** Full pane inside Bots for Prompt Architect global template & per-project workspace launch. */
export function ProjectBotsView({
  colors,
  localHost,
  library,
  compact,
  hostHeader = false,
  bottomInset,
  focusProjectId,
  notice,
  onBack,
  onOpenLibrary,
  onOpenWorkspace,
  onSettingsRefresh,
}: ProjectBotsViewProps) {
  const t = useStrings(projectStrings);
  const tokens = nativeTokens(colors);
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await queryClient.invalidateQueries({ queryKey: PROJECT_STATE_QUERY_KEY });
      await onSettingsRefresh?.();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <View style={{ height: compact ? 56 : 36, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: compact ? 4 : 12, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        {onBack && !hostHeader ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("backToBots")}
            {...tooltip(t("backToBots"), "bottom")}
            onPress={onBack}
            style={({ pressed }) => ({ padding: 12, borderRadius: 8, backgroundColor: pressed ? tokens.interactionHighlight : "transparent" })}
          >
            <Icon name="ArrowLeft" size={20} color={colors.foregroundMuted} />
          </Pressable>
        ) : null}
        {hostHeader ? null : (
          <Text style={{ fontSize: ui(14), fontWeight: "300", color: colors.foreground }}>{t("title")}</Text>
        )}
        {compact ? null : (
          <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: ui(14), color: colors.foregroundMuted }}>
            {t("subtitle", { host: localHost.label })}
          </Text>
        )}
        <View style={{ flex: 1 }} />
        <Button
          colors={colors}
          variant="ghost"
          size="xs"
          icon="RefreshCw"
          label={t("refresh")}
          loading={refreshing}
          onPress={() => void refresh()}
        />
      </View>
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: compact ? 12 : 20, paddingBottom: (compact ? 16 : 24) + bottomInset, alignItems: "center" }}
      >
        <View style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH }}>
          <ProjectBotsManager
            colors={colors}
            localHost={localHost}
            library={library}
            compact={compact}
            focusProjectId={focusProjectId}
            notice={notice}
            onOpenLibrary={onOpenLibrary}
            onOpenWorkspace={onOpenWorkspace}
            onSettingsRefresh={onSettingsRefresh}
          />
        </View>
      </ScrollView>
    </View>
  );
}
