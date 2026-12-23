import { useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { accountLabel, claudeSettingsDefinition, setProjectAccount } from "../shared/claude-settings";
import { CONNECTION_TEXTS } from "./connections-texts";
import { useDialogWrite } from "./dialog-write";
import { loaded } from "./known";
import { List } from "./list";
import { ProjectServicesEditor } from "./project-services";
import { useCatalog } from "./service-list";
import { useSettingsUpdater, useVaultSettings } from "./settings-store";
import { SETTINGS_TEXTS, updateChanged } from "./settings-update";
import type { Trouble } from "./connections-focus";
import { Choice, Dialog, DialogButtons, DialogText } from "./visuals";

/*
 * The dialogs of the Connections page that change something: a project's services (the Agent Vault tab's own editor) and
 * its Claude account. Its routes and schedules are changed in the sheet (`client/connections-sheet.tsx`). Also what
 * needs a look, each a row that leads to its project.
 */

const T = CONNECTION_TEXTS.page;

export interface ProjectDialog {
  project: { id: string; title: string };
  theme: PluginTheme;
  close(): void;
}

/** The project's services, in the editor of the Agent Vault tab. */
export function ServicesDialog({ project, theme, close }: ProjectDialog) {
  const settings = useVaultSettings();
  const update = useSettingsUpdater(settings);
  const catalog = useCatalog();
  const values = loaded(settings);
  return (
    <Dialog title={T.servicesTitle(project.title)} close={close}>
      {values.state === "read" ? (
        <ProjectServicesEditor
          projectId={project.id}
          values={values.value}
          update={update}
          services={catalog.data?.services ?? []}
          catalogError={catalog.isError ? T.notRead : (catalog.data?.error ?? null)}
          theme={theme}
        />
      ) : (
        <DialogText
          text={values.state === "reading" ? CONNECTION_TEXTS.checking : T.notRead}
          tone="quiet"
          theme={theme}
        />
      )}
    </Dialog>
  );
}

/** The project's Claude account: one of its own, or the active one. */
export function AccountDialog({ project, theme, close }: ProjectDialog) {
  const document = useSettings(claudeSettingsDefinition);
  const update = useSettingsUpdater(document);
  const toast = useToast();
  const { busy, send } = useDialogWrite(close);
  const values = loaded(document);
  const now = values.state === "read" ? (values.value.projectAccounts[project.id] ?? null) : null;
  // Undefined until something is chosen, so a change made elsewhere meanwhile still shows.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const chosen = picked === undefined ? now : picked;
  const save = async () => {
    const said = await updateChanged(update, (v) => setProjectAccount(v, project.id, chosen), SETTINGS_TEXTS.notSaved);
    if (said !== null) toast.error(said);
    return said === null;
  };
  const accounts = values.state === "read" ? values.value.accounts : [];
  return (
    <Dialog title={T.accountTitle(project.title)} close={close}>
      <DialogText text={T.accountHint} theme={theme} />
      <Choice
        label={T.accountActive}
        chosen={chosen === null}
        disabled={busy}
        onChoose={() => setPicked(null)}
        theme={theme}
      />
      {values.state !== "read"
        ? null
        : accounts.map((account) => (
            <Choice
              key={account.name}
              label={accountLabel(values.value, account.name)}
              chosen={chosen === account.name}
              disabled={busy}
              onChoose={() => setPicked(account.name)}
              theme={theme}
            />
          ))}
      <DialogButtons
        confirm={T.choose}
        disabled={values.state !== "read" || chosen === now}
        work={{ word: T.choosing, now: busy }}
        onConfirm={() => send(save)}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** What needs a look, each with its reason; a press leads to its project. */
export function TroublesDialog({
  troubles,
  onPick,
  theme,
  close,
}: {
  troubles: readonly Trouble[];
  onPick(project: string): void;
  theme: PluginTheme;
  close(): void;
}) {
  return (
    <Dialog title={T.needLookTitle} close={close}>
      <List
        rows={troubles.map(({ key, project, title, reason }) => ({
          key,
          lead: { tone: "warning" as const },
          title,
          line: { look: reason },
          go: () => onPick(project),
        }))}
        lines="paseo"
        theme={theme}
      />
    </Dialog>
  );
}
