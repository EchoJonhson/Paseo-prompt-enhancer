import { useNewWorkspace, type PluginNewWorkspaceItemProps } from "@getpaseo/plugin/client";
import { Toggle } from "@getpaseo/plugin/client/ui";
import { useStrings } from "./i18n";
import { navStrings } from "./i18n/nav";
import { ENABLE_PROJECT_METADATA_KEY, useProjectState } from "./project-bots";

/**
 * Opt-in New Workspace field: lets users enable Prompt Architect for the workspace's project
 * on the local host by attaching `ENABLE_PROJECT_METADATA_KEY: true` to workspace metadata.
 */
export function NewWorkspaceProjectToggle({ host }: PluginNewWorkspaceItemProps) {
  const newWorkspace = useNewWorkspace();
  const t = useStrings(navStrings);
  const isLocal = newWorkspace.host.id === host.id;
  const projectState = useProjectState(isLocal);

  if (!isLocal) return null;

  const projectId = newWorkspace.project?.id ?? null;
  const alreadyEnabled = !!projectId && !!projectState.data?.projects.find((entry) => entry.projectId === projectId)?.enabled;
  const optedIn = newWorkspace.metadata[ENABLE_PROJECT_METADATA_KEY] === true;

  if (alreadyEnabled) {
    return (
      <Toggle
        icon="Sparkles"
        title={t("newWorkspace.projectArchitectEnabled")}
        value={true}
        disabled
        onValueChange={() => {}}
      />
    );
  }

  return (
    <Toggle
      icon="Sparkles"
      title={t("newWorkspace.enableProjectArchitect")}
      value={optedIn}
      onValueChange={({ value }) =>
        newWorkspace.setMetadata({
          [ENABLE_PROJECT_METADATA_KEY]: value ? true : null,
        })
      }
    />
  );
}
