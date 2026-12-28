import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useProjects, useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { catalogRpc } from "../shared/rpc";
import {
  gitUrlProblem,
  infisicalUrlProblem,
  proxyUrlProblem,
  sessionTtlProblem,
  withoutAssignments,
  type Settings,
} from "../shared/settings";
import {
  afterDiscard,
  afterSave,
  applyDraft,
  changedFields,
  keptOf,
  parseGitUrls,
  restoreDraft,
  toDraft,
  withEdit,
  type Draft,
  type DraftState,
  type Field,
  type KeptDraft,
} from "./draft";
import { useConnectionTest } from "./connection-test";
import {
  asksToConnect,
  hostOf,
  listFor,
  NOT_READ,
  statusRow,
  testFailed,
  withFiles,
  type StatusDoes,
  type StatusRowView,
} from "./connection-state";
import { useSbLists } from "./connections-sheet-reads";
import { count } from "./count";
import {
  ConnectForm,
  CREDENTIALS_KEY,
  CredentialsPart,
  Opened,
  SETTING_TEXTS,
  SettingRow,
  storedAtText,
  usePair,
  type Pair,
} from "./credentials";
import { CATALOG_KEY } from "./keys";
import { InfoSection, List, ReadingSection, RowMore, Section, type ListRow } from "./list";
import { SettingsRow, SettingsSelect, SettingsSwitch } from "./paseo-rows";
import { ProjectsSection } from "./project-services";
import { ProjectSheetHere, useProjectSheet } from "./project-sheet";
import { PROXY_CA_KEY, useProxyCaRows } from "./proxy-ca";
import { readAgainHead, readCatalogAnew, useReadAgain } from "./read-again";
import { useCatalog } from "./service-list";
import { RemoveRow, type RemoveDialog } from "./remove-row";
import { goneProjects, removedProjectsView } from "./removed-projects";
import { useSettingsUpdater, useVaultSettings } from "./settings-store";
import { resetAndSay, resetOffered, SETTINGS_TEXTS } from "./settings-update";
import { SPACE } from "./shapes";
import { AttentionCard, Button, Facts, SaveLine, StatusPill } from "./visuals";
import { messageOf } from "../shared/one-line";

/** Fields of the Infisical connection; saving one revokes every session of the host. */
const CONNECTION_FIELDS: readonly Field[] = ["infisicalUrl", "projectId", "clientIdFile", "clientSecretFile"];

/** The settings' rows once connected, each with the typed fields it holds. */
const PARTS = {
  connection: ["infisicalUrl", "projectId", "proxyUrl"],
  credentials: ["clientIdFile", "clientSecretFile"],
  ca: ["caFile"],
  behavior: ["sessionTtlHours", "gitUrls"],
} as const satisfies Record<string, readonly Field[]>;

type Part = keyof typeof PARTS;

/** The fields the connection test reads: once one is saved it runs, so the status is about what is saved now. */
const TESTED_FIELDS: readonly Field[] = [...PARTS.connection, ...PARTS.credentials];

/** The fields of the form's second card; those of the connection stand in the form itself. */
const MORE_FIELDS: readonly Field[] = [...PARTS.behavior, ...PARTS.ca, ...PARTS.credentials];

/** Settings that are chosen, not typed: saved at once when connected, else with everything typed by the form. */
type Choices = Partial<Pick<Settings, "onFailure" | "generalProxy" | "includeProjectName">>;

/** What the tab reads again after each connection test, beside the services, which a test that passed reads itself. */
const TEST_READS = [CREDENTIALS_KEY, PROXY_CA_KEY];

/** What the status row and Check Again are about: all the plugin was asked for, so nothing stays unread after them. */
const STATUS_KEYS = [CATALOG_KEY, ...TEST_READS];

const PROJECTS_INFO = ["Projects are kept apart only if their agents run in separate boxes or as separate users."];
const LIST_NOT_READ = "The service list hasn't been read yet; read it again under Status";

function draftProblems(d: Draft): Partial<Record<Field, string | null>> {
  const git = parseGitUrls(d.gitUrls)
    .map((u) => {
      const p = gitUrlProblem(u);
      return p ? `${u}: ${p}` : null;
    })
    .filter(Boolean);
  return {
    infisicalUrl: d.infisicalUrl ? infisicalUrlProblem(d.infisicalUrl) : "Enter the Infisical URL",
    proxyUrl: proxyUrlProblem(d.proxyUrl),
    sessionTtlHours: sessionTtlProblem(d.sessionTtlHours),
    gitUrls: git.length > 0 ? git.join("; ") : null,
  };
}

/** Unsaved edits per host, kept while the plugin is loaded, for when the page opens again. */
const keptDrafts = new Map<string, KeptDraft>();

function keepDraft(hostId: string, state: DraftState | null): void {
  const kept = keptOf(state);
  if (kept) keptDrafts.set(hostId, kept);
  else keptDrafts.delete(hostId);
}

/** What was chosen in the form per host, kept as its typed values are until it saves them all. */
const keptChoices = new Map<string, Choices>();

/**
 * What writes under way per host. Every control that writes stays locked while one runs, also on a page opened again
 * meanwhile, which takes up the kept draft only once it has ended and updated it.
 */
const savesUnderWay = new Map<string, Promise<void>>();

/** What Reset asks, offered while the saved settings cannot be read. */
const RESET_SETTINGS: RemoveDialog = {
  open: "Reset…",
  title: "Restore the Default Settings?",
  text: [
    "The connection to Infisical, the services chosen for each project and the defaults are cleared on this host. The stored client ID and secret stay.",
    "This host's sessions are revoked, so running agents get no services until the connection is set up again.",
  ],
  confirm: "Restore Defaults",
  working: "Restoring…",
};

/** What both views of the tab work with: the saved settings, what is typed over them, and how both are written. */
interface Tab {
  values: Settings;
  /** What the fields show: the saved values with what is typed over them. */
  current: Draft;
  edits: DraftState | null;
  /** The fields whose typed value is not saved. */
  changed: readonly Field[];
  edit(field: Field): (text: string) => void;
  /** Drops every edit; the fields show the saved values again. */
  discard(): void;
  /** Something is written: every control that writes is locked. */
  saving: boolean;
  /** Runs what writes, with `saving` on until it has ended. */
  lock(work: () => Promise<void>): Promise<void>;
  update(change: (values: Settings) => Settings): Promise<boolean>;
  /** Writes a change that settles edits, then reads the services again; `left` are the edits it leaves. True once it took. */
  write(change: (values: Settings) => Settings, left: DraftState | null): Promise<boolean>;
  hostId: string;
  theme: PluginTheme;
}

export function SettingsScreen(props: PluginSurfaceProps) {
  // One instance per host, so a kept draft never moves to another host's page.
  return <HostSettings key={props.host.id} {...props} />;
}

function HostSettings({ theme, host }: PluginSurfaceProps) {
  const settings = useVaultSettings();
  const update = useSettingsUpdater(settings);
  const toast = useToast();
  const queryClient = useQueryClient();
  const getCatalog = useRpc(catalogRpc);
  // The edits and the saved values they started from: a save writes only the fields edited since,
  // so it does not undo what the credentials or another client saved in the meantime.
  const [edits, setEdits] = useState<DraftState | null>(null);
  // The draft cannot change before a write under way has ended.
  const [saving, setSaving] = useState(() => savesUnderWay.has(host.id));

  // Opened again while a write of the page closed before runs: locked until it has ended.
  useEffect(() => {
    let live = true;
    void savesUnderWay.get(host.id)?.then(() => {
      if (live) setSaving(false);
    });
    return () => {
      live = false;
    };
  }, [host.id]);

  const values = settings.status === "ready" ? (settings.values as Settings) : null;
  // The view changes only once a write has ended, so the form that began it stands until it can say how it went.
  const asks = values !== null && asksToConnect(values);
  const [form, setForm] = useState(asks);
  if (!saving && form !== asks) setForm(asks);
  // Settings screens get no "leave anyway?" prompt from Paseo, so unsaved edits are kept when the
  // page closes and put back over the current saved values when it opens again.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !values || saving) return;
    restored.current = true;
    const kept = keptDrafts.get(host.id);
    if (kept) setEdits(restoreDraft(toDraft(values), kept));
  }, [values, saving, host.id]);
  useEffect(() => {
    if (restored.current) keepDraft(host.id, edits);
  }, [edits, host.id]);

  if (settings.status === "loading") return <ReadingSection title="Status" rows={1} lines="paseo" theme={theme} />;
  if (settings.status !== "ready" || !values) {
    // The reset is shown exactly where the document is offered one (D5).
    const resetOffer = resetOffered(settings);
    return (
      <Section title="Status" theme={theme}>
        <AttentionCard lines="paseo" theme={theme}>
          <SettingsRow
            label="The settings can't be read"
            error={"error" in settings ? String(settings.error) : "Settings unavailable"}
          >
            <StatusPill tone="danger" label="Not working" theme={theme} />
          </SettingsRow>
          <SettingsRow label="Read them again">
            <Button size="small" label="Reload" onPress={() => void settings.reload()} theme={theme} />
          </SettingsRow>
          {resetOffer !== null ? (
            <RemoveRow
              label="Restore the default settings"
              hint="Clears the Agent Vault settings; Claude accounts, messages and groups stay"
              dialog={RESET_SETTINGS}
              write={() => resetAndSay(resetOffer, toast)}
              theme={theme}
            />
          ) : null}
        </AttentionCard>
      </Section>
    );
  }

  const saved = toDraft(values);
  const changed = changedFields(edits);
  /** Reads the services again once the server has applied what was written. */
  const servicesChanged = () => {
    const read = async () => {
      const failed = await readCatalogAnew(queryClient, () => getCatalog({ refresh: true }));
      if (failed !== null) toast.error(messageOf(failed));
    };
    setTimeout(() => void read(), 500);
  };
  const tab: Tab = {
    values,
    // A field nobody edited shows what is saved now, also when that was saved after the edits began.
    current: { ...saved, ...keptOf(edits)?.edits },
    edits,
    changed,
    // A draft with nothing changed is dropped, so saved values from elsewhere show up again.
    edit: (field) => (text) => setEdits((was) => withEdit(was, saved, field, text)),
    discard: () => setEdits((was) => was && afterDiscard(was, saved, changedFields(was))),
    saving,
    lock: async (work) => {
      setSaving(true);
      const done = work().finally(() => savesUnderWay.delete(host.id));
      savesUnderWay.set(host.id, done);
      await done.finally(() => setSaving(false));
    },
    update,
    write: async (change, left) => {
      if (!(await update(change))) return false;
      // The page may be closed by now; the kept draft must not bring saved edits back.
      keepDraft(host.id, left);
      setEdits(left);
      servicesChanged();
      return true;
    },
    hostId: host.id,
    theme,
  };
  return form ? <NotConnected {...tab} /> : <Connected {...tab} />;
}

/** The tab while something the connection needs is missing: the form, and what else can be set behind one row. */
function NotConnected(tab: Tab) {
  const { values, current, changed, edit, saving, lock, write, hostId, theme } = tab;
  const pair = usePair(values, current);
  const [open, setOpen] = useState(false);
  const [choices, setChoices] = useState<Choices>(() => keptChoices.get(hostId) ?? {});
  const choose = (change: Choices) => {
    const next = { ...choices, ...change };
    keptChoices.set(hostId, next);
    setChoices(next);
  };
  const shown = { ...values, ...choices };
  const unsaved =
    changed.some((field) => MORE_FIELDS.includes(field)) ||
    (Object.keys(choices) as (keyof Choices)[]).some((key) => choices[key] !== values[key]);
  const problems = draftProblems(current);
  return (
    <>
      <ConnectForm
        addresses={current}
        edit={edit}
        pair={pair}
        wrongElsewhere={
          problems.gitUrls != null || problems.sessionTtlHours != null
            ? "Fix the marked value under More settings"
            : null
        }
        write={async (files) => {
          // Also the addresses nobody edited: the test passed with these, whatever another client saved meanwhile.
          const fields = [...new Set([...changed, ...PARTS.connection])];
          const ok = await write((v) => ({ ...applyDraft(v, current, fields), ...choices, ...files }), null);
          if (ok) keptChoices.delete(hostId);
          return ok;
        }}
        lock={lock}
        locked={saving}
        theme={theme}
      />
      <View style={{ marginBottom: SPACE.xl }}>
        <List
          rows={[
            openingRow({
              key: "more",
              title: "More settings",
              line: { text: "Session lifetime, Git addresses, certificate, behavior" },
              open,
              held: unsaved ? "Connect saves what you changed here too" : null,
              onToggle: () => setOpen(!open),
              part: (
                <Opened theme={theme}>
                  {typedLine(tab, "sessionTtlHours")}
                  {typedLine(tab, "gitUrls")}
                  {typedLine(tab, "caFile")}
                  {chosenLines(shown, choose, saving)}
                  {typedLine(tab, "clientIdFile")}
                  {typedLine(tab, "clientSecretFile")}
                </Opened>
              ),
            }),
          ]}
          lines="paseo"
          theme={theme}
        />
      </View>
    </>
  );
}

/** The tab once connected: how the connection is, each project's services, then the settings, folded away. */
function Connected(tab: Tab) {
  const { values, current, edits, changed, discard, saving, lock, update, write, hostId, theme } = tab;
  const sheet = useProjectSheet();
  const toast = useToast();
  const queryClient = useQueryClient();
  const catalog = useCatalog(values);
  const again = useReadAgain(STATUS_KEYS);
  const test = useConnectionTest();
  // A test reads the credentials and asks the proxy too, so what the tab says of both is read again after one.
  const runTest = () =>
    void test.run().then(() => Promise.all(TEST_READS.map((queryKey) => queryClient.invalidateQueries({ queryKey }))));
  const pair = usePair(values, values);
  const unsaved = changed.length > 0;
  const pathsTyped = changed.some((field) => (PARTS.credentials as readonly Field[]).includes(field));
  const proxyCa = useProxyCaRows(values.proxyUrl, values.caFile, theme, saving);
  const status = statusRow({
    cat: catalog.data,
    failed: catalog.isError ? messageOf(catalog.error) : null,
    last: test.result,
    settings: values,
    proxyWorked: proxyCa.worked,
    proxyError: proxyCa.error,
    testing: test.running,
    reading: again.disabled,
    unsaved,
  });
  const ca = proxyCa.row(status.saysProxy);
  // Which saved projects are gone is for Paseo's own list to say, asked only when the app does not hold one of them.
  const projectRefs = useProjects({ hosts: [hostId] }) as ReadonlyArray<{ id: string }>;
  const ownLists = Object.keys(values.assignments);
  const loaded = new Set(projectRefs.map((r) => r.id));
  const paseoLists = useSbLists(
    ownLists.some((id) => !loaded.has(id)),
    true,
  );
  const stale = goneProjects(ownLists, paseoLists.latest, projectRefs);
  // The rows opened by a press; one that holds something not saved is open too.
  const [opened, setOpened] = useState<ReadonlySet<Part>>(new Set());
  const open = (part: Part, on: boolean) =>
    setOpened((was) => new Set(on ? [...was, part] : [...was].filter((other) => other !== part)));
  // The field the status row asked for, counted, so another press asks again.
  const [asked, setAsked] = useState<{ field: Field; round: number } | null>(null);

  const press = (what: StatusDoes) => {
    switch (what.kind) {
      case "test":
        return runTest();
      case "read":
        return again.press();
      case "credentials":
        // Pressed again it only leads there: what is typed by then stays. For files of the user's own both ways stand
        // there, their paths and new ones in their place.
        if (pair.source === "stored" && !pathsTyped) pair.replace(true);
        return open("credentials", true);
      case "change":
        setAsked((was) => ({ field: what.field, round: (was?.round ?? 0) + 1 }));
        return open(what.field === "gitUrls" ? "behavior" : "connection", true);
    }
  };
  const readAll = () => {
    again.press();
    // A test that failed runs again too: what it found may have been put right outside Paseo.
    if (testFailed(test.result, values)) runTest();
  };
  const choose = (change: Choices) =>
    void update((v) => ({ ...v, ...change })).then((ok) => {
      if (!ok) toast.error(SETTINGS_TEXTS.notSaved);
    });
  const save = () =>
    void lock(async () => {
      if (edits === null) return;
      const ok = await write((v) => applyDraft(v, current, changed), afterSave(edits, changed));
      if (!ok) return void toast.error(SETTINGS_TEXTS.notSaved);
      const complete = !asksToConnect(applyDraft(values, current, changed));
      if (complete && changed.some((field) => TESTED_FIELDS.includes(field))) runTest();
    });

  const typed = (field: Field) => typedLine(tab, field, asked?.field === field ? asked.round : 0);
  /** The settings' row `part`, held open while something typed in it is not saved. */
  const row = (
    part: Part,
    says: Pick<ListRow, "title" | "line" | "notes">,
    opens: ReactElement,
    heldBy: string | null = null,
  ) =>
    openingRow({
      key: part,
      ...says,
      open: opened.has(part),
      held: changed.some((field) => (PARTS[part] as readonly Field[]).includes(field))
        ? "Save or discard your changes before you close this"
        : heldBy,
      onToggle: () => {
        setAsked(null);
        open(part, !opened.has(part));
      },
      part: opens,
    });
  // A list read with other settings than those saved counts as none, as in the status row above.
  const cat = listFor(catalog.data, values);
  const problems = draftProblems(current);
  const rows = [
    row(
      "connection",
      { title: "Connection", line: { text: `${hostOf(values.infisicalUrl)}, proxy ${hostOf(values.proxyUrl)}` } },
      <Opened theme={theme}>
        {typed("infisicalUrl")}
        {typed("projectId")}
        {typed("proxyUrl")}
        <Facts
          facts={[
            { label: "Host ID", value: `${catalog.data?.hostId ?? "…"}, in each session's metadata in Infisical` },
          ]}
          theme={theme}
        />
      </Opened>,
    ),
    row(
      "credentials",
      { title: "Credentials", line: { text: credentialsLine(pair) } },
      <CredentialsPart
        values={values}
        pair={pair}
        update={update}
        // What was typed for files of the user's own goes with them: saved later, it would clear the new ones.
        write={(files) =>
          write((v) => withFiles(v, files), edits && afterDiscard(edits, toDraft(values), PARTS.credentials))
        }
        lock={lock}
        locked={saving}
        paths={[typed("clientIdFile"), typed("clientSecretFile")]}
        pathsTyped={pathsTyped}
        theme={theme}
      />,
      pair.filled.clientId || pair.filled.clientSecret
        ? "Store the new ones or empty both fields before you close this"
        : null,
    ),
    row(
      "ca",
      { title: "Proxy CA", line: ca.line, notes: ca.notes },
      <Opened theme={theme}>
        {ca.part}
        {typed("caFile")}
      </Opened>,
    ),
    row(
      "behavior",
      { title: "Behavior", line: { text: behaviorLine(values) } },
      <Opened theme={theme}>
        {typed("sessionTtlHours")}
        {typed("gitUrls")}
        {chosenLines(values, choose, saving)}
      </Opened>,
    ),
  ];
  return (
    <>
      <Section title="Status" action={readAgainHead({ ...again, press: readAll })} theme={theme}>
        <List
          rows={[statusListRow(status, press, theme)]}
          // What is typed and not saved comes first: its Save is the main button then.
          next={status.tone === "danger" && !unsaved ? "status" : null}
          lines="paseo"
          theme={theme}
        />
      </Section>

      <InfoSection title="Projects" info={PROJECTS_INFO} lines="paseo" theme={theme}>
        <ProjectsSection
          hostId={hostId}
          values={values}
          update={update}
          services={cat?.services ?? []}
          known={cat?.fetchedAt != null}
          catalogError={cat ? (cat.error ?? (cat.fetchedAt ? null : LIST_NOT_READ)) : LIST_NOT_READ}
          lines="paseo"
          sheet={sheet}
          theme={theme}
        />
        <ProjectSheetHere hostId={hostId} sheet={sheet} lines="paseo" theme={theme} />
        {stale.length > 0 ? (
          <AttentionCard lines="paseo" theme={theme}>
            <RemoveRow
              {...removedProjectsView(values, stale)}
              // Which projects are gone is asked again on each visit; nothing is deleted on the answer before it.
              disabled={paseoLists.settled.state !== "read"}
              write={async () => {
                const ok = await update((v) => withoutAssignments(v, stale));
                if (!ok) toast.error(SETTINGS_TEXTS.notSaved);
                return ok;
              }}
              theme={theme}
            />
          </AttentionCard>
        ) : null}
      </InfoSection>

      <Section title="Settings" theme={theme}>
        <List
          rows={rows}
          // Under whichever row holds the fields.
          last={
            unsaved ? (
              <Opened theme={theme}>
                <SaveLine
                  unsaved={changed.map((field) => SETTING_TEXTS[field].title).join(", ")}
                  hint={
                    changed.some((field) => CONNECTION_FIELDS.includes(field))
                      ? "Saving revokes every session of this host"
                      : undefined
                  }
                  saving={saving}
                  locked={changed.some((field) => problems[field] != null)}
                  onSave={save}
                  onDiscard={discard}
                  theme={theme}
                />
              </Opened>
            ) : null
          }
          lines="paseo"
          theme={theme}
        />
      </Section>
    </>
  );
}

/**
 * A row that opens a part under itself. While that part holds something not saved it is shown and can't be closed, and
 * the row's quiet line says what settles it (`held`); so nothing typed is ever out of sight.
 */
function openingRow({
  key,
  title,
  line,
  notes,
  open,
  held,
  onToggle,
  part,
}: Pick<ListRow, "key" | "title" | "line" | "notes"> & {
  open: boolean;
  held: string | null;
  onToggle(): void;
  part: ReactElement;
}): ListRow {
  return {
    key,
    title,
    line: held === null ? line : { text: held },
    notes,
    more: part,
    opened: { open, held: held !== null, onToggle },
  };
}

/** The line of a typed setting in what a row opens. `asked`: how often the status row asked for it, 0 for never. */
function typedLine({ current, edit, saving, theme }: Tab, field: Field, asked = 0): ReactElement {
  return (
    <SettingRow
      // Asked for it is a new one each time, so it is ready to type in again.
      key={`${field}-${asked}`}
      field={field}
      value={current[field]}
      onChange={edit(field)}
      error={draftProblems(current)[field] ?? null}
      disabled={saving}
      focus={asked > 0}
      theme={theme}
    />
  );
}

/** The lines of the settings that are chosen, not typed. */
function chosenLines(values: Settings, choose: (change: Choices) => void, disabled: boolean): ReactElement[] {
  return [
    <SettingsSelect
      key="onFailure"
      label="When no session can be fetched"
      value={values.onFailure}
      options={[
        { label: "Start without services", value: "start-without" },
        { label: "Refuse the start", value: "block" },
      ]}
      onValueChange={(onFailure) => choose({ onFailure })}
      disabled={disabled}
      hint="Without services is the safe default: no access, and the panel says why"
    />,
    <SettingsSwitch
      key="generalProxy"
      label="Also set as general proxy"
      hint="Agents may lose their own model if the proxy lets only service hosts through"
      value={values.generalProxy}
      onValueChange={(generalProxy) => choose({ generalProxy })}
      disabled={disabled}
    />,
    <SettingsSwitch
      key="includeProjectName"
      label="Project name in Infisical"
      hint="Writes it into each session's label and metadata, which stay in Infisical's logs"
      value={values.includeProjectName}
      onValueChange={(includeProjectName) => choose({ includeProjectName })}
      disabled={disabled}
    />,
  ];
}

/** The one row that says how the connection is, why, and what comes next (`statusRow`). */
function statusListRow(
  { tone, title, busy, line, look, button, detail }: StatusRowView,
  press: (does: StatusDoes) => void,
  theme: PluginTheme,
): ListRow {
  return {
    key: "status",
    lead: { tone },
    title,
    line: busy !== null ? { state: { word: busy, dot: "busy" } } : look ? { look: line } : { text: line },
    action: { label: button.label, disabled: button.disabled, onPress: () => press(button.does) },
    ...(detail === null ? {} : { more: <RowMore notes={[detail]} actions={[]} theme={theme} /> }),
  };
}

/** What the Credentials row says while it is closed. */
function credentialsLine({ there, status }: Pair): string {
  if (status === undefined) return "Loading…";
  if (status === null) return NOT_READ;
  if (there === "files") return status.unused ? "Files you manage; a stored pair isn't in use" : "Files you manage";
  return status.storedAt === null ? "Not stored" : `Stored on ${storedAtText(status.storedAt)}`;
}

/** What the Behavior row says while it is closed. */
function behaviorLine({ sessionTtlHours, gitUrls }: Settings): string {
  return `Sessions of ${count(sessionTtlHours, "hour")}, ${count(gitUrls.length, "Git address", "Git addresses")}`;
}
