import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { useProject, useProjects, type ProjectRef } from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { CatalogIndex, changeProjectList, describeAssignment, entryLabel, type Catalog } from "../shared/assignment";
import type { CatalogService } from "../shared/rpc";
import {
  assignedServices,
  ownListWorded,
  setAssignment,
  setDefaultServices,
  type Changed,
  type Settings,
} from "../shared/settings";
import { statusKey } from "./keys";
import { updateChanged } from "./settings-update";
import { BundlePicker } from "./bundle-picker";
import { grow, Words } from "./words";
import { mutedTextColor, quietTextColor } from "./colors";
import { Button, Dialog, ProjectName } from "./visuals";
import { asWritten, titleCase } from "./ui-texts";

/** The defaults' row and their dialog's title (in Title Case there). */
const DEFAULTS = "Defaults for new projects";

type Update = (change: (values: Settings) => Settings) => Promise<boolean>;

const BUNDLES_INFO =
  "Switch on a bundle to give the whole bundle, including services added to it in Infisical later. " +
  "Under Single services you can pick parts of a bundle instead. The bar on each card's top edge fills with the share of the bundle that is assigned.";

const REVOKE_INFO =
  "Changes apply right away and revoke the project's sessions. Running agents and terminals lose access " +
  "within about a minute and need a restart; new starts get the new services.";

const DEFAULTS_INFO =
  "Changes apply right away and revoke the sessions of every project that follows the defaults. Their running " +
  "agents and terminals lose access within about a minute and need a restart.";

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
          <SettingsRow label="Cannot read the services" error={catalogError} />
        </SettingsCard>
      ) : (
        <BundlePicker services={services} entries={entries} onChange={onChange} disabled={disabled} theme={theme} />
      )}
    </SettingsSection>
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
    async (write: (v: Settings) => Changed<Settings>) => {
      setBusy(true);
      const said = await updateChanged(update, write, "Could not save the assignment");
      setBusy(false);
      if (said !== null) toast.error(said);
      // The server applies the change a moment later; then the status shows the revocation.
      setTimeout(() => void queryClient.invalidateQueries({ queryKey: statusKey(projectId) }), 800);
    },
    [update, projectId, toast, setBusy, queryClient],
  );

  const off = busy || !!disabled;
  const summary = summaryText(entries, services, catalogError ?? null);
  return (
    <>
      <SettingsSection title="Assignment" info={REVOKE_INFO}>
        <SettingsCard>
          <SettingsRow
            label="Assigned"
            hint={[summary, path, "Changes revoke this project's sessions; running agents then need a restart."]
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
            disabled={off}
            onValueChange={(defaults) =>
              void change((v) =>
                ownListWorded(
                  defaults ? setAssignment(v, projectId, null) : changeProjectList(v, projectId, (entries) => entries),
                ),
              )
            }
          />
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

/** A project of the list: its mark and name (L9), what it gets, and Edit at the row's right end. */
function ProjectRow({
  projectRef,
  refs,
  onEdit,
  index,
  ...shared
}: Shared & {
  projectRef: ProjectRef;
  refs: ReadonlyMap<string, ProjectRef>;
  onEdit(name: string): void;
  index: CatalogIndex;
}) {
  const name = useProject(projectRef, (p) => p.displayName);
  const id = projectRef.id;
  const text = summaryText(assignedServices(shared.values, id), index, shared.catalogError);
  const { theme } = shared;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
        minHeight: 56,
      }}
    >
      <View style={{ flex: 1, gap: 3, minWidth: 0 }}>
        <ProjectName project={{ id, name: name ?? id }} refs={refs} title theme={theme} />
        <Words theme={theme} size="small" line="small" style={{ color: quietTextColor(theme.colors) }}>
          {shared.values.assignments[id] === undefined ? `Defaults: ${text}` : text}
        </Words>
      </View>
      <Button label="Edit" onPress={() => onEdit(name ?? id)} theme={theme} />
    </View>
  );
}

function ProjectModalContent({ projectRef, ...shared }: Shared & { projectRef: ProjectRef }) {
  const project = useProject(projectRef, (p) => ({ name: p.displayName, path: p.rootPath }));
  return <ProjectServicesEditor projectId={projectRef.id} path={project?.path} {...shared} />;
}

type Editing = { kind: "defaults" } | { kind: "project"; ref: ProjectRef; name: string };

/**
 * Every project of this host in one list, each with what it gets; Edit opens the project's
 * bundles in a dialog, so the list stays short and calm.
 */
export function ProjectsSection({ hostId, ...shared }: Shared & { hostId: string }) {
  const refs = useProjects({ hosts: [hostId], orderBy: "displayName" });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [open, setOpen] = useState(false);
  const edit = (target: Editing) => {
    setEditing(target);
    setOpen(true);
  };
  // One index of the catalog for every row of the list.
  const index = useMemo(() => new CatalogIndex(shared.services), [shared.services]);
  const byId = useMemo(() => new Map(refs.map((ref) => [ref.id, ref])), [refs]);
  const defaults = summaryText(shared.values.defaultServices, index, shared.catalogError);
  return (
    <>
      <SettingsCard>
        <SettingsAction
          label={DEFAULTS}
          hint={`${defaults}. For every project without its own list.`}
          actionLabel="Edit"
          onPress={() => edit({ kind: "defaults" })}
        />
        {refs.length === 0 ? (
          <SettingsRow
            label="No projects on this host yet"
            hint="Open a folder as a project in Paseo; it shows up here."
          />
        ) : null}
        {refs.map((ref) => (
          <ProjectRow
            key={ref.id}
            projectRef={ref}
            refs={byId}
            onEdit={(name) => edit({ kind: "project", ref, name })}
            index={index}
            {...shared}
          />
        ))}
      </SettingsCard>
      <SettingsCard>
        <SettingsRow
          label="Separation needs isolated agents"
          hint="Projects are only kept apart when their agents cannot read each other, such as in separate containers or as separate users. Otherwise every agent can read the others' sessions, these settings and the credential files."
        />
      </SettingsCard>
      {editing ? (
        <Dialog
          title={editing.kind === "defaults" ? titleCase(DEFAULTS) : asWritten(editing.name)}
          icon={<Icon name="KeyRound" size={grow(shared.theme).px(16)} color={mutedTextColor(shared.theme.colors)} />}
          open={open}
          close={() => setOpen(false)}
        >
          {editing.kind === "defaults" ? (
            <DefaultsEditor projectIds={new Set(refs.map((r) => r.id))} {...shared} />
          ) : (
            <ProjectModalContent key={editing.ref.id} projectRef={editing.ref} {...shared} />
          )}
        </Dialog>
      ) : null}
    </>
  );
}
