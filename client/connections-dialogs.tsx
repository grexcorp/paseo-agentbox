import { useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { useToast } from "@getpaseo/plugin/client/ui";
import { accountLabel, setProjectAccount, type ClaudeSettings } from "../shared/claude-settings";
import type { CatalogService } from "../shared/rpc";
import type { Settings as VaultSettings } from "../shared/settings";
import { projectWrite } from "./box-kept";
import { CONNECTION_TEXTS } from "./connections-texts";
import { useDialogWrite } from "./dialog-write";
import type { Known } from "./known";
import { ProjectServicesEditor } from "./project-services";
import { SETTINGS_TEXTS, updateChanged } from "./settings-update";
import { Choice, Dialog, DialogButtons, DialogText } from "./visuals";

/*
 * The dialogs of the Connections page that change something: a project's services (the Agent Vault tab's own editor) and
 * its Claude account. Its routes and schedules are changed in the sheet (`client/connections-sheet.tsx`).
 */

const T = CONNECTION_TEXTS.page;

/**
 * A dialog about one project, with the settings document it changes: what it says, and its one updater. The page holds
 * both: a save that meets a newer document is made again once that is drawn, which a dialog closed meanwhile never sees.
 */
export interface ProjectDialog<Values> {
  hostId: string;
  project: { id: string; title: string };
  values: Known<Values>;
  update(change: (values: Values) => Values): Promise<boolean>;
  theme: PluginTheme;
  close(): void;
}

/** The project's services, in the editor of the Agent Vault tab; `listed` are those Infisical gave (`listedServices`). */
export function ServicesDialog({
  hostId,
  project,
  values,
  update,
  listed,
  theme,
  close,
}: ProjectDialog<VaultSettings> & { listed: Known<readonly CatalogService[]> }) {
  const reading = values.state === "reading" || listed.state === "reading";
  return (
    <Dialog title={T.servicesTitle(project.title)} close={close}>
      {values.state === "read" && !reading ? (
        <ProjectServicesEditor
          hostId={hostId}
          projectId={project.id}
          values={values.value}
          update={update}
          services={listed.state === "read" ? listed.value : []}
          catalogError={listed.state === "read" ? null : T.notRead}
          lines="strong"
          theme={theme}
        />
      ) : (
        <DialogText text={reading ? CONNECTION_TEXTS.checking : T.notRead} tone="quiet" theme={theme} />
      )}
    </Dialog>
  );
}

/** The project's Claude account: one of its own, or the active one. */
export function AccountDialog({ hostId, project, values, update, theme, close }: ProjectDialog<ClaudeSettings>) {
  const toast = useToast();
  const { busy, send } = useDialogWrite(close);
  const now = values.state === "read" ? (values.value.projectAccounts[project.id] ?? null) : null;
  const choices = values.state === "read" ? [null, ...values.value.accounts.map(({ name }) => name)] : [];
  // Undefined until something is chosen, so a change made elsewhere meanwhile still shows; so does one that took away
  // the account chosen here.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const chosen = picked !== undefined && choices.includes(picked) ? picked : now;
  const save = async () => {
    const said = await projectWrite(hostId, "account", project.id, () =>
      updateChanged(update, (v) => setProjectAccount(v, project.id, chosen), SETTINGS_TEXTS.notSaved),
    );
    if (said !== null) toast.error(said);
    return said === null;
  };
  return (
    <Dialog title={T.accountTitle(project.title)} close={close}>
      <DialogText text={T.accountHint} theme={theme} />
      {values.state === "read" ? (
        choices.map((account) => (
          <Choice
            key={account ?? ""}
            label={account === null ? T.accountActive : accountLabel(values.value, account)}
            chosen={chosen === account}
            disabled={busy}
            onChoose={() => setPicked(account)}
            theme={theme}
          />
        ))
      ) : (
        <DialogText
          text={values.state === "reading" ? CONNECTION_TEXTS.checking : T.accountsUnread}
          tone="quiet"
          theme={theme}
        />
      )}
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
