import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { messageOf } from "../shared/one-line";
import { catalogRpc, renewRpc, restartRpc, revokeRpc, statusRpc, trustRpc, type ProjectStatus } from "../shared/rpc";
import { connectionProblems, UNTRUSTED_KEY, type Settings } from "../shared/settings";
import { panelRows, type PanelRow } from "./claude-view";
import { useProjectWriting } from "./box-kept";
import { yearClock } from "./clock";
import { quietTextColor } from "./colors";
import { count } from "./count";
import { CATALOG_KEY, statusKey } from "./keys";
import type { Known } from "./known";
import { listFor } from "./connection-state";
import { List, ReadingSection, RowMore, Section, type ListRow, type RowNote } from "./list";
import { ProjectServicesEditor } from "./project-services";
import { readCatalogAnew } from "./read-again";
import { known } from "./sb-route-reads";
import { useSettingsUpdater, useVaultSettings } from "./settings-store";
import { askAgainMs } from "./service-list";
import { resetOffered } from "./settings-update";
import { ROW_PADDING, SPACE } from "./shapes";
import { Notice } from "./visuals";
import { Words } from "./words";

export function VaultPanel({
  host,
  workspaceId,
  theme,
  layout,
  openSettings,
}: PluginWorkspacePanelProps & { openSettings(): void }) {
  const workspace = useWorkspace(workspaceId, (w) => ({
    projectId: w.projectId,
    name: w.projectDisplayName,
    untrusted: w.metadata[UNTRUSTED_KEY] === true,
  }));
  if (!workspace) return <PanelReading compact={layout.compact} theme={theme} />;
  if (workspace.projectId === null) return <NoProject compact={layout.compact} theme={theme} />;
  return (
    <ProjectPanel
      key={workspace.projectId}
      hostId={host.id}
      workspaceId={workspaceId}
      projectId={workspace.projectId}
      name={workspace.name}
      untrusted={workspace.untrusted}
      compact={layout.compact}
      openSettings={openSettings}
      theme={theme}
    />
  );
}

/** The panel's page, which scrolls. */
function PanelPage({ compact, children }: { compact: boolean; children: ReactNode }) {
  return <ScrollView contentContainerStyle={{ padding: compact ? SPACE.l : SPACE.xl }}>{children}</ScrollView>;
}

/** The panel before its workspace or the settings were read: the first section it will have. */
function PanelReading({ title, compact, theme }: { title?: string | null; compact: boolean; theme: PluginTheme }) {
  return (
    <PanelPage compact={compact}>
      <ReadingSection title={title ?? "This project"} rows={1} lines="paseo" theme={theme} />
    </PanelPage>
  );
}

/** A workspace without a project, which Paseo has from 0.22 on: no services to assign, no session to show or revoke. */
function NoProject({ compact, theme }: { compact: boolean; theme: PluginTheme }) {
  return (
    <PanelPage compact={compact}>
      <Section title="This workspace" theme={theme}>
        <List
          rows={[
            {
              key: "project",
              title: "No project",
              // Longer than a row's quiet line (L27), so it stands in full under the row.
              below: (
                <Words
                  theme={theme}
                  size="small"
                  line="small"
                  style={{
                    marginTop: -SPACE.m,
                    paddingHorizontal: ROW_PADDING,
                    paddingBottom: SPACE.l,
                    color: quietTextColor(theme.colors),
                  }}
                >
                  This workspace belongs to no project, so its starts get no session. In box mode they don't start.
                </Words>
              ),
            },
          ]}
          lines="paseo"
          theme={theme}
        />
      </Section>
    </PanelPage>
  );
}

/** What a press left to say; null where the rows show it by themselves. */
type Said = Pick<RowNote, "tone" | "text"> | null;

/** A workspace's project: what there is to do and its session, its services, and its sessions as a whole. */
function ProjectPanel({
  hostId,
  workspaceId,
  projectId,
  name,
  untrusted,
  compact,
  openSettings,
  theme,
}: {
  hostId: string;
  workspaceId: string;
  projectId: string;
  name: string | null;
  untrusted: boolean;
  compact: boolean;
  openSettings(): void;
  theme: PluginTheme;
}) {
  const settings = useVaultSettings();
  const values = settings.status === "ready" ? (settings.values as Settings) : null;
  const update = useSettingsUpdater(settings);
  const queryClient = useQueryClient();
  const getCatalog = useRpc(catalogRpc);
  const getStatus = useRpc(statusRpc);
  const revoke = useRpc(revokeRpc);
  const restart = useRpc(restartRpc);
  const renew = useRpc(renewRpc);
  const trust = useRpc(trustRpc);
  /** A change of the services is being saved, which holds the other presses back. */
  const saving = useProjectWriting(hostId, "services", projectId);
  /** The press under way: the row it was made in, and what that says meanwhile. */
  const [work, setWork] = useState<{ key: string; word: string } | null>(null);
  /** What became of the last press, until it is dismissed. */
  const [said, setSaid] = useState<{ key: string; tone: RowNote["tone"]; text: string } | null>(null);

  const catalog = useQuery({
    queryKey: CATALOG_KEY,
    queryFn: () => getCatalog({}),
    refetchInterval: ({ state }) => askAgainMs(state.data, values) || 60_000,
  });
  const status = useQuery({
    queryKey: [...statusKey(projectId), workspaceId],
    queryFn: () => getStatus({ projectId, workspaceId }),
    refetchInterval: 15_000,
  });

  if (settings.status === "loading") return <PanelReading title={name} compact={compact} theme={theme} />;
  // One read with other settings than those saved counts as still being read.
  const listed = listFor(catalog.data, values);

  const press = async (key: string, word: string, run: () => Promise<Said>) => {
    setWork({ key, word });
    setSaid(null);
    try {
      const outcome = await run();
      setSaid(outcome && { key, ...outcome });
    } catch (error) {
      setSaid({ key, tone: "danger", text: messageOf(error) });
    } finally {
      setWork(null);
      void queryClient.invalidateQueries({ queryKey: statusKey(projectId) });
    }
  };
  const allow = async (): Promise<Said> => {
    await trust({ workspaceId });
    return { tone: "success", text: "This workspace can get sessions again." };
  };
  const reopen = async (which: "ended" | "behind"): Promise<Said> => {
    const { reloaded, failed } = await restart({ projectId, which });
    if (failed > 0) return { tone: "warning", text: `Reopened ${count(reloaded, "agent")}, ${failed} failed.` };
    return reloaded === 0 ? null : { tone: "success", text: `Reopened ${count(reloaded, "agent")}.` };
  };
  const newSession = async (): Promise<Said> => {
    const { agents } = await renew({ projectId });
    // The plugin read the service list anew for it.
    void queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
    if (agents === 0) return { tone: "success", text: "Fetched a new session." };
    const change = `${count(agents, "agent")} ${agents === 1 ? "changes" : "change"}`;
    return { tone: "success", text: `Fetched a new session. ${change} over once idle.` };
  };
  const revokeAll = async (): Promise<Said> => {
    const { revoked, failed } = await revoke({ projectId });
    if (failed > 0) return { tone: "warning", text: `Revoked ${count(revoked, "session")}, ${failed} failed.` };
    return { tone: "success", text: `Revoked ${count(revoked, "session")}.` };
  };
  const refresh = async (): Promise<Said> => {
    const failed = await readCatalogAnew(queryClient, () => getCatalog({ refresh: true }));
    return failed === null ? null : { tone: "danger", text: messageOf(failed) };
  };
  const acts = {
    trust: () => press("untrusted", "Allowing…", allow),
    reopen: () => press("restart", "Reopening…", () => reopen("ended")),
    update: () => press("behind", "Reopening…", () => reopen("behind")),
  };

  // An answer stays shown while it can't be read again; without one the row says why (L25).
  const read: Known<ProjectStatus> =
    status.data === undefined && status.isError ? { state: "failed", error: messageOf(status.error) } : known(status);
  // The metadata, or the plugin's own record when the metadata write failed.
  const blocked = untrusted || status.data?.untrusted === true;
  const listFails = catalog.isError || (listed?.error ?? null) !== null;
  const rows = panelRows(read, blocked, values === null ? [] : connectionProblems(values), listFails);
  const off = saving || work !== null;
  const fetchedAt = listed?.fetchedAt ?? null;
  const sessions: ListRow[] = [
    {
      key: "renew",
      title: "Session in use",
      line: { text: "Renewing fetches one with the latest services; agents change over once idle" },
      action: {
        label: "Renew",
        disabled: off || !status.data || status.data.assigned.length === 0,
        onPress: () => void press("renew", "Renewing…", newSession),
      },
    },
    {
      key: "revoke",
      title: "All sessions of this project",
      line: { text: "Revoking ends access for its running agents and terminals" },
      action: {
        label: "Revoke",
        disabled: off || !status.data || status.data.liveSessions === 0,
        onPress: () => void press("revoke", "Revoking…", revokeAll),
      },
    },
    {
      key: "services",
      title: "Service list",
      line: fetchedAt === null ? null : { text: `Read ${yearClock(Date.parse(fetchedAt))}` },
      action: { label: "Refresh", disabled: off, onPress: () => void press("services", "Reading…", refresh) },
    },
  ];
  // A row that a press took away (the workspace is allowed now) leaves its note to the session's, which always stands.
  const noteAt = [...rows, ...sessions].some(({ key }) => key === said?.key) ? said?.key : "session";
  const drawn = (row: ListRow): ListRow => ({
    ...row,
    line: work?.key === row.key ? { state: { word: work.word, dot: "busy" } } : row.line,
    notes: said !== null && noteAt === row.key ? [{ ...said, onDismiss: () => setSaid(null) }] : [],
  });
  const rowOf = ({ key, title, line, pill, notice, button, opens }: PanelRow): ListRow => ({
    key,
    title,
    line,
    pill,
    below: notice ? <Notice text={notice.text} tone={notice.tone} theme={theme} /> : null,
    action:
      button === undefined ? null : { label: button.label, disabled: off, onPress: () => void acts[button.act]() },
    ...(opens === undefined
      ? {}
      : opens === "settings"
        ? { go: openSettings }
        : { more: <RowMore notes={opens} actions={[]} theme={theme} /> }),
  });

  return (
    <PanelPage compact={compact}>
      <Section title={name ?? "This project"} theme={theme}>
        <List rows={rows.map(rowOf).map(drawn)} lines="paseo" theme={theme} />
      </Section>

      {values === null ? (
        <Section title="Services" theme={theme}>
          <List
            rows={[
              {
                key: "settings",
                title: "The settings can't be read",
                line: {
                  look: resetOffered(settings) !== null ? "Invalid settings" : "Not available",
                  text: "The Agent Vault settings say what to do",
                },
                below:
                  "error" in settings ? <Notice text={String(settings.error)} tone="danger" theme={theme} /> : null,
                go: openSettings,
              },
            ]}
            lines="paseo"
            theme={theme}
          />
        </Section>
      ) : listed === undefined && !catalog.isError ? (
        <ReadingSection title="Services" rows={2} lines="paseo" theme={theme} />
      ) : (
        <ProjectServicesEditor
          hostId={hostId}
          projectId={projectId}
          values={values}
          update={update}
          services={listed?.services ?? []}
          catalogError={
            listed?.error ??
            (catalog.isError
              ? messageOf(catalog.error)
              : listed && !listed.fetchedAt
                ? "The service list hasn't been read yet; refresh it below"
                : null)
          }
          theme={theme}
          disabled={off}
          lines="paseo"
        />
      )}

      <Section title="Sessions" theme={theme}>
        <List rows={sessions.map(drawn)} lines="paseo" theme={theme} />
      </Section>
    </PanelPage>
  );
}
