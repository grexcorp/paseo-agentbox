import { useCallback, useState } from "react";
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
  const found = workspace === null || !shows?.box ? null : { box: shows.box, directory: workspace.directory };
  // While the files hold something they stay, also when the project's box can't be told any more (a second project with its
  // folder name, a workspace not known for a moment): what runs in them would end unseen.
  const [holds, setHolds] = useState(false);
  const [last, setLast] = useState(found);
  if (!holds && (last?.box !== found?.box || last?.directory !== found?.directory)) setLast(found);
  const files = holds ? last : found;
  const { setModified } = tab;
  const onHolds = useCallback(
    (is: boolean) => {
      // A tab that reports unsaved work stays as it is behind another one, and Paseo asks before it closes.
      setModified(is);
      setHolds(is);
    },
    [setModified],
  );
  if (files !== null) {
    return (
      <BoxFiles
        key={`${host.id} ${files.box} ${files.directory}`}
        box={files.box}
        beginsIn={files.directory}
        onHolds={onHolds}
        theme={theme}
        layout={layout}
      />
    );
  }
  if (!shows?.why) {
    return (
      <FilesPage layout={layout}>
        <ReadingSection title={FILES_TEXTS.folders} rows={3} lines="strong" theme={theme} />
      </FilesPage>
    );
  }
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
