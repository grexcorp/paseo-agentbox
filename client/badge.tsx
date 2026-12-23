import { useWorkspace, type PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { UNTRUSTED_KEY, type Settings } from "../shared/settings";
import { badgeView } from "./claude-view";
import { useVaultSettings } from "./settings-store";

/**
 * On a workspace's row in Paseo's sidebar: that it is blocked, so its agents get no session (`badgeView`); on every
 * other one nothing. Reads only the saved settings and the workspace's metadata, since every row has one.
 */
export function VaultBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const workspace = useWorkspace(workspaceId, (w) => ({
    projectId: w.projectId,
    untrusted: w.metadata[UNTRUSTED_KEY] === true,
  }));
  const settings = useVaultSettings();
  if (!workspace || settings.status !== "ready") return null;
  const badge = badgeView(settings.values as Settings, workspace.projectId, workspace.untrusted);
  if (badge === null) return null;
  return <WorkspaceRowBadge icon="KeyRound" label={badge.label} tone="warning" accessibilityLabel={badge.spoken} />;
}
