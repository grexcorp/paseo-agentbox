import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { CatalogIndex, changeProjectList, describeAssignment, entryLabel, type Catalog } from "../shared/assignment";
import type { CatalogService } from "../shared/rpc";
import { assignedServices, ownListWorded, setDefaultServices, type Changed, type Settings } from "../shared/settings";
import { statusKey } from "./keys";
import { updateChanged } from "./settings-update";
import { BundlePicker } from "./bundle-picker";
import { followDefaults, names, ownListLoss, serviceLines, type OwnListLoss } from "./bundle-picker-view";
import { mutedTextColor, type CardLines } from "./colors";
import { useDialogWrite } from "./dialog-write";
import { List, type ListRow } from "./list";
import { SPACE } from "./shapes";
import { useTabProjects } from "./tab-projects";
import { Dialog, DialogButtons, DialogFacts, DialogText } from "./visuals";
import { grow } from "./words";
import { asWritten, titleCase } from "./ui-texts";

/** The defaults' row and their dialog's title (in Title Case there). */
const DEFAULTS = "Defaults for new projects";

type Update = (change: (values: Settings) => Settings) => Promise<boolean>;

const BUNDLES_INFO =
  "Switch on a bundle to give the whole bundle, including services added to it in Infisical later. " +
  "Under Single services you can pick parts of a bundle instead. The bar on each card's top edge fills with the share of the bundle that is assigned.";

const REVOKE_INFO =
  "Changes apply right away. Agents and terminals that run keep their access when you add a service; they get it once " +
  "reopened, new starts at once. Taking out a service they have revokes their session: they lose access within about a " +
  "minute. Agents get another session once idle, terminals once reopened.";

const DEFAULTS_INFO =
  "Changes apply right away in every project that follows the defaults. Agents and terminals that run there keep their " +
  "access when you add a service; they get it once reopened, new starts at once. Taking out a service they have revokes " +
  "their session: they lose access within about a minute. Agents get another session once idle, terminals once reopened.";

/**
 * The one-line summary; without a readable catalog it lists the entries as they are stored. A list of summaries passes
 * the catalog's index, made once for the list.
 */
export function summaryText(entries: readonly string[], catalog: Catalog, catalogError: string | null): string {
  if (catalogError) return entries.length > 0 ? entries.map(entryLabel).join(", ") : "No services";
  return describeAssignment(entries, catalog);
}

function Bundles({
  services,
  entries,
  catalogError,
  onChange,
  disabled,
  theme,
}: {
  services: readonly CatalogService[];
  entries: readonly string[];
  catalogError: string | null;
  onChange(change: (entries: readonly string[]) => string[]): Promise<unknown> | void;
  disabled: boolean;
  theme: PluginTheme;
}) {
  return (
    <SettingsSection title="Access bundles" info={BUNDLES_INFO}>
      {catalogError ? (
        <SettingsCard>
          <SettingsRow label="Can't read the services" error={catalogError} />
        </SettingsCard>
      ) : (
        <BundlePicker services={services} entries={entries} onChange={onChange} disabled={disabled} theme={theme} />
      )}
    </SettingsSection>
  );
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
 * The switches for one project: follow the host defaults, or an own list of bundles and services.
 * Every change is worked out from the latest saved values, so quick clicks do not undo each other.
 */
export function ProjectServicesEditor({
  projectId,
  path,
  values,
  update,
  services,
  theme,
  disabled,
  catalogError,
  onBusyChange,
}: {
  projectId: string;
  /** The project's folder, shown under the summary. */
  path?: string;
  values: Settings;
  update: Update;
  services: readonly CatalogService[];
  theme: PluginTheme;
  disabled?: boolean;
  /** The service list could not be read; the defaults switch still works. */
  catalogError?: string | null;
  /** Lets the surrounding screen hold back other actions while a change is saved. */
  onBusyChange?(busy: boolean): void;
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
      // The server applies the change a moment later; then the status shows the revocation.
      setTimeout(() => void queryClient.invalidateQueries({ queryKey: statusKey(projectId) }), 800);
      return said === null;
    },
    [update, projectId, toast, setBusy, queryClient],
  );

  const off = busy || !!disabled;
  const summary = summaryText(entries, services, catalogError ?? null);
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
  return (
    <>
      <SettingsSection title="Assignment" info={REVOKE_INFO}>
        <SettingsCard>
          <SettingsRow
            label="Assigned"
            hint={[summary, path, "Taking a service out ends the access of running agents, adding one doesn't"]
              .filter(Boolean)
              .join("\n")}
          />
          <SettingsSwitch
            label="Use the defaults for new projects"
            hint={
              ownEntry === undefined
                ? "Switch off to give this project its own bundles"
                : "This project has its own list; switch on to follow the defaults again"
            }
            value={ownEntry === undefined}
            disabled={off || (asking && loss !== null)}
            onValueChange={onSwitch}
          />
          {asking && loss !== null ? (
            <DefaultsQuestion loss={loss} write={() => follow(loss)} close={() => setAsking(false)} theme={theme} />
          ) : null}
        </SettingsCard>
      </SettingsSection>
      <Bundles
        services={services}
        entries={entries}
        catalogError={catalogError ?? null}
        onChange={(next) => change((v) => ownListWorded(changeProjectList(v, projectId, next)))}
        disabled={off}
        theme={theme}
      />
    </>
  );
}

/** The bundles every project without its own list gets. */
function DefaultsEditor({
  values,
  update,
  services,
  catalogError,
  theme,
  projectIds,
}: {
  /** The host's current projects; assignments of removed ones do not count. */
  projectIds: ReadonlySet<string>;
  values: Settings;
  update: Update;
  services: readonly CatalogService[];
  catalogError: string | null;
  theme: PluginTheme;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const own = Object.keys(values.assignments).filter((id) => projectIds.has(id)).length;
  return (
    <>
      <SettingsSection title="Assignment" info={DEFAULTS_INFO}>
        <SettingsCard>
          <SettingsRow
            label="Projects without their own list get"
            hint={`${summaryText(values.defaultServices, services, catalogError)}. ${own === 1 ? "1 project has its own list and does" : `${own} projects have their own list and do`} not follow these.`}
          />
        </SettingsCard>
      </SettingsSection>
      <Bundles
        services={services}
        entries={values.defaultServices}
        catalogError={catalogError}
        onChange={(next) => {
          setBusy(true);
          return updateChanged(
            update,
            (v) => setDefaultServices(v, next(v.defaultServices)),
            "Could not save the defaults",
          ).then((said) => {
            setBusy(false);
            if (said !== null) toast.error(said);
          });
        }}
        disabled={busy}
        theme={theme}
      />
    </>
  );
}

interface Shared {
  values: Settings;
  update: Update;
  services: readonly CatalogService[];
  catalogError: string | null;
  theme: PluginTheme;
}

type Editing = { kind: "defaults" } | { kind: "project"; id: string; name: string; path: string };

/**
 * Every project of this host in one list, each with the names of the services it gets and nothing else; a press on its
 * row opens its services in a dialog. The first row is what a project without a list of its own gets.
 */
export function ProjectsSection({
  hostId,
  known,
  lines,
  ...shared
}: Shared & {
  hostId: string;
  /** Infisical has given the service list, now or before: else the rows name the entries as they are stored. */
  known: boolean;
  /** The tab's card line (L7): this file is shared, as the Connections page draws the editor in it. */
  lines: CardLines;
}) {
  const { projects, refs } = useTabProjects(hostId);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [open, setOpen] = useState(false);
  const edit = (target: Editing) => {
    setEditing(target);
    setOpen(true);
  };
  const { services, values, theme } = shared;
  // One index of the catalog, and one line per list of entries, for every row.
  const lineOf = useMemo(() => serviceLines(known ? new CatalogIndex(services) : null), [known, services]);
  const rows: ListRow[] = [
    {
      key: "defaults",
      lead: { icon: "KeyRound" },
      title: DEFAULTS,
      line: lineOf(values.defaultServices),
      go: () => edit({ kind: "defaults" }),
    },
    ...projects.map(({ id, title, rootPath }): ListRow => ({
      key: id,
      lead: { project: id, refs },
      title,
      line: lineOf(assignedServices(values, id)),
      go: () => edit({ kind: "project", id, name: title, path: rootPath }),
    })),
    ...(projects.length === 0 ? [NO_PROJECTS] : []),
  ];
  return (
    <>
      <List rows={rows} lines={lines} theme={theme} />
      {editing ? (
        <Dialog
          title={editing.kind === "defaults" ? titleCase(DEFAULTS) : asWritten(editing.name)}
          icon={<Icon name="KeyRound" size={grow(theme).px(16)} color={mutedTextColor(theme.colors)} />}
          open={open}
          close={() => setOpen(false)}
        >
          {editing.kind === "defaults" ? (
            <DefaultsEditor projectIds={new Set(projects.map((p) => p.id))} {...shared} />
          ) : (
            <ProjectServicesEditor key={editing.id} projectId={editing.id} path={editing.path} {...shared} />
          )}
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
