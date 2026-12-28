import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { CatalogIndex, changeProjectList, describeSwitchOnClash, type SwitchOnClash } from "../shared/assignment";
import type { CatalogService } from "../shared/rpc";
import { assignedServices, ownListWorded, setDefaultServices, type Changed, type Settings } from "../shared/settings";
import { statusKey } from "./keys";
import { updateChanged } from "./settings-update";
import { Framed, serviceRows, useAssigned } from "./assigned-services";
import { changeServices, chosenLine, type ServiceChange } from "./assigned-services-view";
import { followDefaults, names, ownListLoss, serviceLines, type OwnListLoss } from "./bundle-picker-view";
import { mutedTextColor, type CardLines } from "./colors";
import { useDialogWrite } from "./dialog-write";
import { count } from "./count";
import { InfoSection, List, type ListRow } from "./list";
import { SPACE } from "./shapes";
import { useTabProjects } from "./tab-projects";
import { Dialog, DialogButtons, DialogFacts, DialogText } from "./visuals";
import { grow } from "./words";
import { titleCase } from "./ui-texts";

/** The defaults' row and their dialog's title (in Title Case there). */
const DEFAULTS = "Defaults for new projects";

type Update = (change: (values: Settings) => Settings) => Promise<boolean>;

const BUNDLES_INFO =
  "A switch gives one service. A whole bundle also gives the services added to it in Infisical later; switching one of " +
  "its services off picks the rest of it one by one.";

const REVOKE_INFO =
  "Changes apply right away. Agents and terminals that run keep their access when you add a service; they get it once " +
  "reopened, new starts at once. Taking out a service they have revokes their session: they lose access within about a " +
  "minute. Agents get another session once idle, terminals once reopened.";

const DEFAULTS_INFO =
  "Changes apply right away in every project that follows the defaults. Agents and terminals that run there keep their " +
  "access when you add a service; they get it once reopened, new starts at once. Taking out a service they have revokes " +
  "their session: they lose access within about a minute. Agents get another session once idle, terminals once reopened.";

/** What a change does to agents that run, over the switches. */
export const RUNNING_NOTE =
  "Taking a service out cuts off agents at work until their turn ends; a new one reaches the next start";

/** The list of services could not be read: the switches can't be drawn, what is saved stays. */
const unread = (error: string): ListRow => ({
  key: "unread",
  lead: { tone: "warning" },
  title: "Can't read the services",
  line: { look: error },
});

/** Makes a press of the flat list (`change`) with `write`, and says why a service was not switched on. */
async function press(
  change: ServiceChange,
  index: CatalogIndex,
  write: (next: (entries: readonly string[]) => string[]) => Promise<unknown>,
  toast: { error(text: string): void },
): Promise<void> {
  // The switch was offered for the list on screen; the saved list may by now use a service this one clashes with. Then
  // the list stays as it is and the toast says why.
  let clash: SwitchOnClash | null = null;
  await write((latest) => {
    const made = changeServices(latest, change, index);
    clash = made.clash;
    return made.entries;
  });
  if (clash !== null) toast.error(describeSwitchOnClash(clash));
}

/** The most services the question names of those the defaults bring; the rest is counted. */
const NAMED = 20;

/**
 * What *Use the defaults for new projects* asks before a list of the project's own goes: every service it loses with it,
 * and those the defaults bring. Under the switch, since the switch mostly stands in a dialog already.
 */
function DefaultsQuestion({
  loss,
  write,
  close,
  theme,
}: {
  loss: OwnListLoss;
  /** Deletes the list as named here; true once it is gone, else it said why in a toast and the question stays. */
  write(): Promise<boolean>;
  close(): void;
  theme: PluginTheme;
}) {
  const { goes, comes } = loss;
  const { busy, send } = useDialogWrite(close);
  return (
    <View style={{ padding: SPACE.l, gap: SPACE.m }}>
      <DialogText text="This project's own list is deleted, and it gets what every new project gets." theme={theme} />
      <DialogFacts
        facts={[
          { label: "No longer gets", value: goes.join(", ") || "Nothing falls away" },
          ...(comes.length === 0 ? [] : [{ label: "Gets instead", value: names(comes, NAMED) }]),
        ]}
        theme={theme}
      />
      <DialogButtons
        kind="delete"
        confirm="Use the Defaults"
        work={{ word: "Saving…", now: busy }}
        onConfirm={() => send(write)}
        close={close}
        theme={theme}
      />
    </View>
  );
}

/**
 * The services of one project: follow the host defaults, or a list of its own with a switch per service and per bundle.
 * Every change is worked out from the latest saved values, so quick clicks do not undo each other.
 */
export function ProjectServicesEditor({
  projectId,
  values,
  update,
  services,
  theme,
  disabled,
  catalogError,
  onBusyChange,
  onWritten,
  lines,
}: {
  projectId: string;
  values: Settings;
  update: Update;
  services: readonly CatalogService[];
  theme: PluginTheme;
  disabled?: boolean;
  /** The service list could not be read; the defaults switch still works. */
  catalogError?: string | null;
  /** Lets the surrounding screen hold back other actions while a change is saved. */
  onBusyChange?(busy: boolean): void;
  /** After each write: null once it is saved, else the sentence that says why not. Also once this is gone. */
  onWritten?(said: string | null): void;
  /** The card line of the tab (L7), or null in what a row of the project's sheet opens. */
  lines: CardLines | null;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusyState] = useState(false);
  const setBusy = useCallback(
    (value: boolean) => {
      setBusyState(value);
      onBusyChange?.(value);
    },
    [onBusyChange],
  );
  const ownEntry = values.assignments[projectId];
  const entries = assignedServices(values, projectId);

  const change = useCallback(
    async (write: (v: Settings) => Changed<Settings>): Promise<boolean> => {
      setBusy(true);
      const said = await updateChanged(update, write, "Could not save the assignment");
      setBusy(false);
      if (said !== null) toast.error(said);
      onWritten?.(said);
      // The server applies the change a moment later; then the status shows the revocation.
      setTimeout(() => void queryClient.invalidateQueries({ queryKey: statusKey(projectId) }), 800);
      return said === null;
    },
    [update, projectId, toast, setBusy, queryClient, onWritten],
  );

  const off = busy || !!disabled;
  // The last list Infisical gave, also while it can't be read. Without one the question names the entries as stored.
  const catalog = services.length === 0 ? null : services;
  const loss = ownListLoss(values, projectId, catalog);
  const [asking, setAsking] = useState(false);
  const follow = (seen: OwnListLoss | null) => change((v) => followDefaults(v, projectId, seen, catalog));
  const onSwitch = (defaults: boolean) => {
    setAsking(defaults && loss !== null);
    if (!defaults) void change((v) => ownListWorded(changeProjectList(v, projectId, (own) => own)));
    else if (loss === null) void follow(null);
  };
  const { index, view } = useAssigned(services, entries);
  const defaults: ListRow = {
    key: "defaults",
    title: "Use the defaults for new projects",
    line: {
      text: ownEntry === undefined ? "Off gives this project a list of its own" : "This project has its own list",
    },
    toggle: {
      on: ownEntry === undefined,
      label: "Use the defaults for new projects",
      disabled: off || (asking && loss !== null),
      onChange: onSwitch,
    },
    below:
      asking && loss !== null ? (
        <DefaultsQuestion loss={loss} write={() => follow(loss)} close={() => setAsking(false)} theme={theme} />
      ) : null,
  };
  const rows = catalogError
    ? [unread(catalogError)]
    : serviceRows({
        view,
        change: (made) =>
          void press(made, index, (next) => change((v) => ownListWorded(changeProjectList(v, projectId, next))), toast),
        disabled: off,
        theme,
      });
  const list = <Framed lines={lines} note={RUNNING_NOTE} rows={[defaults, ...rows]} theme={theme} />;
  return lines === null ? (
    list
  ) : (
    <InfoSection title="Services" info={[BUNDLES_INFO, REVOKE_INFO]} lines={lines} theme={theme}>
      {list}
    </InfoSection>
  );
}

/** The services every project without its own list gets. */
function DefaultsEditor({
  values,
  update,
  services,
  catalogError,
  theme,
  projectIds,
  lines,
}: Shared & {
  /** The host's current projects; assignments of removed ones do not count. */
  projectIds: ReadonlySet<string>;
  lines: CardLines;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const own = Object.keys(values.assignments).filter((id) => projectIds.has(id)).length;
  const { index, view } = useAssigned(services, values.defaultServices);
  const write = async (next: (entries: readonly string[]) => string[]) => {
    setBusy(true);
    const said = await updateChanged(
      update,
      (v) => setDefaultServices(v, next(v.defaultServices)),
      "Could not save the defaults",
    );
    setBusy(false);
    if (said !== null) toast.error(said);
  };
  const chosen = chosenLine(catalogError === null ? view : null, values.defaultServices, false);
  const rows: ListRow[] = [
    {
      key: "chosen",
      title: "Every project without its own list",
      line: {
        ...chosen,
        text: [chosen.text, own === 0 ? null : `${count(own, "project")} with a list of its own`]
          .filter(Boolean)
          .join(" · "),
      },
    },
    ...(catalogError !== null
      ? [unread(catalogError)]
      : serviceRows({
          view,
          change: (made) => void press(made, index, write, toast),
          disabled: busy,
          theme,
        })),
  ];
  return (
    <InfoSection title="Services" info={[BUNDLES_INFO, DEFAULTS_INFO]} lines={lines} theme={theme}>
      <Framed lines={lines} note={RUNNING_NOTE} rows={rows} theme={theme} />
    </InfoSection>
  );
}

interface Shared {
  values: Settings;
  update: Update;
  services: readonly CatalogService[];
  catalogError: string | null;
  theme: PluginTheme;
}

/**
 * Every project of this host in one list, each with the names of the services it gets and nothing else; a press on its
 * row opens its sheet at its services. The first row is what a project without a list of its own gets, in a dialog.
 */
export function ProjectsSection({
  hostId,
  known,
  lines,
  sheet,
  ...shared
}: Shared & {
  hostId: string;
  /** Infisical has given the service list, now or before: else the rows name the entries as they are stored. */
  known: boolean;
  /** The tab's card line (L7): this file is shared, as the Connections page draws the editor in it. */
  lines: CardLines;
  /** The sheets of the tab's projects, which the tab draws. */
  sheet: { open(id: string, part: "services"): void; pressOf(id: string): (row: View | null) => void };
}) {
  const { projects, refs } = useTabProjects(hostId);
  const [open, setOpen] = useState(false);
  const { services, values, theme } = shared;
  // One index of the catalog, and one line per list of entries, for every row.
  const lineOf = useMemo(() => serviceLines(known ? new CatalogIndex(services) : null), [known, services]);
  const rows: ListRow[] = [
    {
      key: "defaults",
      lead: { icon: "KeyRound" },
      title: DEFAULTS,
      line: lineOf(values.defaultServices),
      go: () => setOpen(true),
    },
    ...projects.map(({ id, title }): ListRow => ({
      key: id,
      lead: { project: id, refs },
      title,
      line: lineOf(assignedServices(values, id)),
      press: sheet.pressOf(id),
      go: () => sheet.open(id, "services"),
    })),
    ...(projects.length === 0 ? [NO_PROJECTS] : []),
  ];
  return (
    <>
      <List rows={rows} lines={lines} theme={theme} />
      {open ? (
        <Dialog
          title={titleCase(DEFAULTS)}
          icon={<Icon name="KeyRound" size={grow(theme).px(16)} color={mutedTextColor(theme.colors)} />}
          close={() => setOpen(false)}
        >
          <DefaultsEditor projectIds={new Set(projects.map((p) => p.id))} lines={lines} {...shared} />
        </Dialog>
      ) : null}
    </>
  );
}

const NO_PROJECTS: ListRow = {
  key: "none",
  lead: { tone: "muted" },
  title: "No projects on this host yet",
  line: { text: "Open a folder as a project in Paseo; it shows up here" },
};
