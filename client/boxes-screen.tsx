import { useQuery, useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  openExternalUrl,
  useProject,
  useProjects,
  useRpc,
  useSettings,
  type PluginSurfaceProps,
  type ProjectRef,
} from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import type { ClaudeStatus } from "../shared/claude-rpc";
import { claudeSettingsDefinition, type ClaudeSettings } from "../shared/claude-settings";
import { boxesRpc, statusRpc } from "../shared/rpc";
import { boxesView, claudeProjectView, openPreview, vaultView, type BoxesAnswer, type BoxNote, type BoxView } from "./boxes-view";
import { useClaudeStatus } from "./claude-screen";
import { BOXES_KEY, CLAUDE_STATUS_KEY, STATUS_KEY, statusKey } from "./keys";
import { AttentionCard, Meter, Notice, Prose, StatusPill } from "./visuals";

/**
 * The Boxes tab: each project of this host with its box (found by the project's folder name), its
 * Agent Vault services and its Claude account. Read only. Every value from the box list is shown as
 * plain text; a preview opens only through `openPreview`, which checks it again first.
 */
export function BoxesScreen(props: PluginSurfaceProps) {
  return <Boxes key={props.host.id} {...props} />;
}

function Boxes({ theme, host }: PluginSurfaceProps) {
  const queryClient = useQueryClient();
  const getBoxes = useRpc(boxesRpc);
  const boxes = useQuery({ queryKey: BOXES_KEY, queryFn: () => getBoxes({}), refetchInterval: 60_000 });
  const claudeSettings = useSettings(claudeSettingsDefinition);
  const claudeStatus = useClaudeStatus();
  const refs = useProjects({ hosts: [host.id], orderBy: "displayName" });
  const byFolder = useProjects({ hosts: [host.id], groupBy: (p) => p.rootPath });

  const folders = new Map(byFolder.flatMap((group) => group.items.map((ref) => [ref.id, group.key] as const)));
  const answer: BoxesAnswer = boxes.isPending ? "loading" : boxes.isError ? "failed" : boxes.data;
  const now = Date.now();
  const view = boxesView(
    refs.map((ref) => ({ id: ref.id, rootPath: folders.get(ref.id) ?? "" })),
    answer,
    now,
  );
  const settings = claudeSettings.status === "ready" && claudeSettings.values ? claudeSettings.values : null;
  const usage = claudeStatus.data ?? null;
  const shared = { theme, settings, usage, now: usage?.now ?? now };

  return (
    <>
      <SettingsSection
        title="Boxes"
        info="Each project's box is the one named like the project's folder. This tab only shows them: start and stop boxes where you made them."
      >
        <SettingsCard>
          {answer === "loading" ? (
            <SettingsRow label="Reading the box list" />
          ) : view.note !== null ? (
            <SettingsRow label={view.note} hint="The daemon has no box command set, or it did not answer; the daemon log says which." />
          ) : (
            <SettingsRow label={view.summary ?? ""} hint={view.checked ?? undefined} />
          )}
          {view.skipped !== null ? <Prose lines={[view.skipped]} theme={theme} /> : null}
          <SettingsAction
            label="Read the boxes and the projects' state again"
            actionLabel={boxes.isFetching ? "Refreshing..." : "Refresh"}
            disabled={boxes.isFetching}
            onPress={() => {
              void boxes.refetch();
              void queryClient.invalidateQueries({ queryKey: STATUS_KEY });
              void queryClient.invalidateQueries({ queryKey: CLAUDE_STATUS_KEY });
            }}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Projects">
        {refs.length === 0 ? (
          <SettingsCard>
            <SettingsRow label="No projects on this host yet" hint="Open a folder as a project in Paseo; it shows up here." />
          </SettingsCard>
        ) : null}
        {view.projects.map(({ id, box }, index) => (
          <ProjectCard key={id} projectRef={refs[index]!} box={box} {...shared} />
        ))}
      </SettingsSection>
      {view.unmatched.length > 0 ? (
        <SettingsSection title="Boxes without a project">
          <AttentionCard theme={theme} tone="neutral">
            {view.unmatched.flatMap((b) => [
              <BoxRow key={b.name} label={b.name} box={b} theme={theme} />,
              ...(b.preview !== null ? [<PreviewRow key={`${b.name}-preview`} preview={b.preview} />] : []),
            ])}
          </AttentionCard>
        </SettingsSection>
      ) : null}
    </>
  );
}

interface Shared {
  theme: PluginTheme;
  settings: ClaudeSettings | null;
  usage: ClaudeStatus | null;
  now: number;
}

/** A box's name or project as a row, its role under it and its state and image as pills. */
function BoxRow({ label, box, theme }: { label: string; box: BoxView; theme: PluginTheme }) {
  return (
    <SettingsRow label={label} hint={box.role === null ? undefined : `Role: ${box.role}`}>
      <View style={{ flexDirection: "row", gap: 6 }}>
        <StatusPill tone={box.state.tone} label={box.state.word} theme={theme} />
        <StatusPill tone={box.image.tone} label={box.image.word} theme={theme} />
      </View>
    </SettingsRow>
  );
}

function PreviewRow({ preview }: { preview: string }) {
  const toast = useToast();
  return (
    <SettingsAction
      label="Preview"
      hint={preview}
      actionLabel="Open"
      onPress={() => openPreview(preview, openExternalUrl)?.catch((error: Error) => toast.error(`Cannot open the preview: ${error.message}`))}
    />
  );
}

function ProjectCard({ projectRef, box, theme, settings, usage, now }: Shared & { projectRef: ProjectRef; box: BoxView | BoxNote | null }) {
  const name = useProject(projectRef, (p) => p.displayName) ?? projectRef.id;
  const getStatus = useRpc(statusRpc);
  const status = useQuery({
    queryKey: statusKey(projectRef.id),
    queryFn: () => getStatus({ projectId: projectRef.id }),
    refetchInterval: 60_000,
  });
  const vault = vaultView(status.data, status.isError ? (status.error as Error) : null);
  const claude = claudeProjectView(settings, usage, projectRef.id, now);
  return (
    <AttentionCard theme={theme} tone="neutral">
      {box?.kind === "box" ? (
        <BoxRow label={name} box={box} theme={theme} />
      ) : (
        <SettingsRow label={name} hint={box?.text} />
      )}
      {box?.kind === "box" && box.preview !== null ? <PreviewRow preview={box.preview} /> : null}
      <SettingsRow label="Agent Vault" hint={vault.line} />
      {vault.dropped !== null ? <Notice text={vault.dropped} theme={theme} /> : null}
      {claude?.kind === "none" ? <SettingsRow label="Claude account" hint={claude.text} /> : null}
      {claude?.kind === "account" ? (
        <SettingsRow label="Claude account" hint={`${claude.title} · ${claude.how}`}>
          <StatusPill tone={claude.pill.tone} label={claude.pill.word} theme={theme} />
        </SettingsRow>
      ) : null}
      {claude?.kind === "account"
        ? claude.meters.map((m) => <Meter key={m.label} label={m.label} percent={m.percent} line={m.line} tone={m.tone} theme={theme} />)
        : null}
      {claude?.kind === "account" && claude.notice !== null ? (
        <Notice text={claude.notice.text} tone={claude.notice.tone} theme={theme} />
      ) : null}
    </AttentionCard>
  );
}
