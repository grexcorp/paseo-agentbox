import { useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { BoxFiles, FilesPage } from "./box-files-screen";
import { boxToShow, FILES_TEXTS } from "./box-files-view";
import { ReadingSection, Section } from "./list";
import { useTabProjects } from "./tab-projects";
import { AttentionCard, Notice } from "./visuals";

/*
 * The Files screen as a tab of a workspace, beside Paseo's own Files and Changes (invariant B43): the files in the box
 * of the workspace's project, beginning in the workspace's own folder. Which box that is comes from the projects alone
 * (`boxToShow`); whether it is there and runs is what the box's places answer, so no box list is read for it.
 */

export function BoxFilesPanel(props: PluginWorkspacePanelProps) {
  const { host, workspaceId, tab, theme, layout } = props;
  const workspace = useWorkspace(workspaceId, (w) => ({ projectId: w.projectId, directory: w.directory }));
  const { projects } = useTabProjects(host.id);
  const shows = workspace === null ? null : boxToShow(projects, workspace.projectId);
  if (workspace === null || shows === null) {
    return (
      <FilesPage layout={layout}>
        <ReadingSection title={FILES_TEXTS.folders} rows={3} lines="strong" theme={theme} />
      </FilesPage>
    );
  }
  if (shows.box === null) {
    return (
      <FilesPage layout={layout}>
        <Section title={FILES_TEXTS.folders} theme={theme}>
          <AttentionCard theme={theme} lines="strong">
            <Notice text={shows.why} theme={theme} />
          </AttentionCard>
        </Section>
      </FilesPage>
    );
  }
  return (
    <BoxFiles
      key={`${host.id} ${shows.box} ${workspace.directory}`}
      box={shows.box}
      beginsIn={workspace.directory}
      // A tab that reports unsaved work stays as it is behind another one, and Paseo asks before it closes.
      onBusy={tab.setModified}
      theme={theme}
      layout={layout}
    />
  );
}
