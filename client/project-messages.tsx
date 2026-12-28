import { useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { ProjectRef } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { addSingleService, type AddServiceProblem } from "../shared/assignment";
import { modelRef } from "../shared/paseo-values";
import type { Changed, Settings as VaultSettings } from "../shared/settings";
import type { Lists } from "../shared/switchboard/rpc";
import {
  AGENT_SCHEDULE_BOUNDS,
  approvalKey,
  approving,
  removeRoute,
  setAgentScheduleRules,
  setRoute,
  setRouteDetails,
  setSameProject,
  unapproving,
  withoutProject,
  type ApprovedProviderMode,
  type MessagesChange,
  type RouteAgent,
  type Settings as MessagesSettings,
} from "../shared/switchboard/settings";
import { projectWrite, useProjectWriting } from "./box-kept";
import type { TabProject } from "./boxes-view";
import type { CardLines } from "./colors";
import { modelRoutes } from "./connections-model";
import { useSbLists, useSheetReads } from "./connections-sheet-reads";
import {
  addServiceWorded,
  agentOptions,
  approvedSays,
  askedAbout,
  currentSays,
  defaultAgent,
  limitsSay,
  limitValue,
  messagesSays,
  removeWaits,
  schedulesSays,
  sheetView,
  tickPress,
  toldSays,
  type RouteDetail,
  type ScheduleLine,
  type SheetView,
  type Tick,
} from "./connections-sheet-view";
import { CONNECTION_TEXTS, thought } from "./connections-texts";
import { useDialogWrite } from "./dialog-write";
import { CORNERS } from "./edges";
import type { Known } from "./known";
import { List, MoreRows, RowMore, type ListRow, type RowLine, type RowOpened } from "./list";
import { useNav } from "./nav";
import { SettingsRow, SettingsSelect } from "./paseo-rows";
import { useJobStatus, type JobRead } from "./sb-job-reads";
import { phaseWorded } from "./sb-phase";
import { known, notesRead, useListenerStatus, usePairNotes } from "./sb-route-reads";
import { SETTINGS_TEXTS, updateChanged } from "./settings-update";
import { SPACE } from "./shapes";
import { Dialog, DialogButtons, DialogFacts, DialogText } from "./visuals";
import { Field, grow, Words } from "./words";

/*
 * What a project's sheet shows and changes of its messages: whom its agents may message, a switch each, and the
 * schedules they may set up. It changes only the project's routes out, its messages within it, its rules for schedules
 * set by agents and, with Add the Service, its service list, each through its named function (`setRoute`,
 * `removeRoute`, `setRouteDetails`, `setSameProject`, `setAgentScheduleRules`, `withoutProject` on the messages
 * document; `addSingleService` on the Agent Vault settings), applied to the document as saved by then; and it deletes
 * one of the project's agent schedules through Paseo. One write at a time, and every control is locked while one runs
 * and while this plugin does not do the job (`useSheetWrites`, D4); a refused or failed write changes nothing, and is
 * said in one toast and at the project's row in Boxes (`projectWrite`). What it shows comes from `sheetView`.
 */

const T = CONNECTION_TEXTS.sheet;

/** The writes of a project's messages, one at a time: `busy` while one runs, wherever it was made; each says a refusal or a failure in one toast. */
interface SheetWrites {
  busy: boolean;
  /** A change of the messages document through one of the route writes. */
  messages(change: (doc: MessagesSettings) => MessagesChange, then?: () => void): void;
  /** A change of the project's rules for schedules set by agents. */
  schedules(change: (doc: MessagesSettings) => MessagesChange, then?: () => void): void;
  /** A change of the Agent Vault settings: only Add the Service, its refusal said in the sheet's words (`addServiceWorded`). */
  vault(change: (doc: VaultSettings) => Changed<VaultSettings, AddServiceProblem>): void;
  /** Deletes one agent schedule through Paseo. */
  remove(scheduleId: string, then: () => void): void;
  /** Remove Its Settings: the project's whole entry, and the dialog closes once it is written. */
  forget(change: (doc: MessagesSettings) => MessagesChange): void;
}

/**
 * The one place a project's messages are written: its two documents, each change applied as saved by then
 * (`updateChanged`), through one dialog write, and each through `projectWrite`, so its row in Boxes says what was not
 * saved, also after the sheet was closed.
 */
function useSheetWrites(
  updates: ProjectMessagesProps["updates"],
  { hostId, projectId }: Pick<ProjectMessagesProps, "hostId" | "projectId">,
  jobStatus: Known<JobRead>,
  close: () => void,
  deleteSchedule: (scheduleId: string) => Promise<string | null>,
): SheetWrites {
  const dialog = useDialogWrite(close);
  const toast = useToast();
  const messages = useProjectWriting(hostId, "messages", projectId);
  const schedules = useProjectWriting(hostId, "schedules", projectId);
  const services = useProjectWriting(hostId, "services", projectId);
  const write = async (part: "messages" | "schedules" | "services", run: () => Promise<string | null>) => {
    const sentence = await projectWrite(hostId, part, projectId, run);
    if (sentence !== null) toast.error(sentence);
    return sentence === null;
  };
  const document = (change: (doc: MessagesSettings) => MessagesChange) =>
    updateChanged(updates.messages, phaseWorded(change, jobStatus), SETTINGS_TEXTS.notSaved);
  return {
    busy: dialog.busy || messages || schedules || services,
    messages: (change, then) => dialog.send(() => write("messages", () => document(change)), { stay: true, then }),
    schedules: (change, then) => dialog.send(() => write("schedules", () => document(change)), { stay: true, then }),
    vault: (change) =>
      dialog.send(
        () => write("services", () => updateChanged(updates.vault, addServiceWorded(change), SETTINGS_TEXTS.notSaved)),
        { stay: true },
      ),
    remove: (scheduleId, then) =>
      dialog.send(() => write("schedules", () => deleteSchedule(scheduleId)), { stay: true, then }),
    forget: (change) => dialog.send(() => write("messages", () => document(change))),
  };
}

/** The documents a project's messages stand in and their updaters, which outlive the sheet: a save goes on once it is closed. */
export interface MessagesDocuments {
  messages: Known<MessagesSettings>;
  /** The messages document's revision; what agents are told is read again with it. */
  revision: string | null;
  vault: Known<VaultSettings>;
  updates: {
    messages(change: (doc: MessagesSettings) => MessagesSettings): Promise<boolean>;
    vault(change: (doc: VaultSettings) => VaultSettings): Promise<boolean>;
  };
}

interface ProjectMessagesProps extends MessagesDocuments {
  hostId: string;
  projectId: string;
  projects: readonly TabProject[];
  refs: ReadonlyMap<string, ProjectRef>;
  /** How often the routes' state is read again: with the box list. */
  pace: number | false;
  /** Which of its two rows are open: what only they show is read then, and again each time. */
  shown: { messages: boolean; schedules: boolean };
  /** The card line of the tab that opened it (L7). */
  lines: CardLines;
  theme: PluginTheme;
  close(): void;
}

/** What a row of the sheet says while it is closed, and what it opens. */
interface SheetRow {
  line: RowLine;
  opens: ReactNode;
}

interface ProjectMessages {
  messages: SheetRow;
  schedules: SheetRow;
  /** The question before something goes, a dialog of its own in the sheet's place; null while nothing is asked. */
  question: ReactNode;
  /** What is left of a project Paseo no longer lists, a dialog too. */
  left: ReactNode;
}

/** A project's messages as its sheet draws them: read, worked out and written here, whichever screen opened it. */
export function useProjectMessages(props: ProjectMessagesProps): ProjectMessages {
  const { projectId: id, projects, vault, revision, pace, shown, theme, close } = props;
  const nav = useNav();
  const jobStatus = useJobStatus(props.messages, revision);
  const notes = notesRead(usePairNotes(props.messages, pace));
  const listener = known(useListenerStatus(props.messages, jobStatus, pace));
  const reads = useSheetReads(id, revision, { schedules: shown.schedules, told: shown.messages });
  // Paseo's lists, read again each time a row opens: its choices, what is gone, and when Remove may go.
  const listsRead = useSbLists(shown.messages || shown.schedules, true);
  const writes = useSheetWrites(props.updates, props, jobStatus, close, reads.remove);
  // The route whose end is asked about, by the project it goes to: `id` is the one within it.
  const [asked, setAsked] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ScheduleLine | null>(null);
  // Kept here, not in the rows: a question stands in the sheet's place, and the rows come back as they were.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const openedOf: OpenedOf = (key) => ({
    open: open.has(key),
    held: false,
    onToggle: () =>
      setOpen((now) => {
        const next = new Set(now);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
  });
  const document = props.messages.state === "read" ? props.messages.value : null;
  const view =
    document === null
      ? null
      : sheetView({
          projectId: id,
          projects,
          messages: document,
          vault,
          routes: modelRoutes(projects, document, { jobStatus, listener, notes, vault }),
          jobStatus,
          lists: listsRead.lists,
          listsLatest: listsRead.latest,
          schedules: reads.schedules,
          settled: { lists: listsRead.settled, schedules: reads.schedulesSettled },
          instructions: reads.instructions,
          catalog: reads.services,
        });
  const asking = view === null ? null : askedAbout({ ticks: view.ticks, within: view.within }, id, asked);
  // A route that went meanwhile is asked about no more, also once it is set again; nor is a schedule that did.
  const gone = asked !== null && asking === null;
  useEffect(() => {
    if (gone) setAsked(null);
  }, [gone]);
  // Only a list that was read can say so: an answer without one holds no lines either.
  const planned = reads.schedules.state === "read" ? reads.schedules.value : null;
  const over =
    deleting !== null &&
    (view === null ||
      (planned !== null &&
        planned.usable &&
        planned.listed &&
        !view.agentSchedules.lines.some((line) => line.id === deleting.id)));
  useEffect(() => {
    if (over) setDeleting(null);
  }, [over]);
  if (view === null || document === null) {
    const said = props.messages.state === "reading" ? CONNECTION_TEXTS.checking : CONNECTION_TEXTS.messagesUnreadable;
    const row = { line: { text: said }, opens: <RowMore notes={[said]} actions={[]} theme={theme} /> };
    return { messages: row, schedules: row, question: null, left: null };
  }
  // Every control is locked while a write runs, and while this plugin does not do the job.
  const locked = writes.busy || !view.editable;
  const lists = listsRead.lists.state === "read" ? listsRead.lists.value : null;
  const services = reads.services.state === "read" ? reads.services.value : null;
  const service = document.messagesService;
  const answered = () => setAsked(null);
  const kept = () => setDeleting(null);
  const switchWithin = (on: boolean) => {
    if (!on && view.within.lost.length > 0) setAsked(id);
    else writes.messages((doc) => setSameProject(doc, id, on, view.newAgent));
  };
  const press = (tick: Tick) => {
    const does = tickPress(tick, view.newAgent);
    if (does?.act === "ask") setAsked(tick.id);
    if (does?.act === "remove") writes.messages((doc) => removeRoute(doc, id, tick.id));
    if (does?.act === "set") writes.messages((doc) => setRoute(doc, id, tick.id, does.agent));
  };
  const { notice, lacking } = view;
  /** Why nothing in a row works now, above what it opens, with its way on. */
  const above = (why: { text: string; jump: "messages" | null } | null): ReactNode => {
    if (why === null) return null;
    const { text, jump } = why;
    if (jump === null) return <RowMore notes={[text]} actions={[]} theme={theme} />;
    return (
      <RowMore
        notes={[text]}
        actions={[{ label: CONNECTION_TEXTS.openIn(jump), onPress: () => (close(), nav.openTab(jump)) }]}
        theme={theme}
      />
    );
  };
  const question =
    asking !== null ? (
      <Dialog title={asking.title} close={answered}>
        <DialogText text={asking.text} theme={theme} />
        <DialogFacts facts={asking.lost} theme={theme} />
        <DialogButtons
          kind="delete"
          confirm={T.askRemove}
          disabled={locked}
          work={{ word: T.removing, now: writes.busy }}
          onConfirm={() =>
            asking.to === id
              ? writes.messages((doc) => setSameProject(doc, id, false, null), answered)
              : writes.messages((doc) => removeRoute(doc, id, asking.to), answered)
          }
          close={answered}
          theme={theme}
        />
      </Dialog>
    ) : deleting !== null && !over ? (
      <Dialog title={T.deleteTitle(deleting.name)} close={kept}>
        <DialogText text={T.deleteText} theme={theme} />
        <DialogFacts
          facts={deleting.hint === "" ? [] : [{ label: T.deleteWhen, value: deleting.hint }]}
          theme={theme}
        />
        <DialogButtons
          kind="delete"
          confirm={T.deleteConfirm}
          disabled={locked}
          work={{ word: T.deletingNow, now: writes.busy }}
          onConfirm={() => writes.remove(deleting.id, kept)}
          close={kept}
          theme={theme}
        />
      </Dialog>
    ) : null;
  return {
    messages: {
      line: messagesSays(view),
      opens: (
        <>
          {above(notice)}
          {lacking !== null && service !== null ? (
            <RowMore
              notes={lacking.problem === null ? [lacking.text] : [lacking.text, lacking.problem]}
              actions={[
                {
                  label: T.addService,
                  disabled: locked || services === null || lacking.problem !== null,
                  onPress: () =>
                    services !== null && writes.vault((doc) => addSingleService(doc, id, service, services)),
                },
              ]}
              theme={theme}
            />
          ) : null}
          <MayMessage
            view={view}
            projectId={id}
            refs={props.refs}
            lists={lists}
            locked={locked}
            writes={writes}
            onTick={press}
            onWithin={switchWithin}
            openedOf={openedOf}
            theme={theme}
          />
        </>
      ),
    },
    schedules: {
      line: schedulesSays(view),
      opens: (
        <>
          {above(notice ?? view.schedulesHeld)}
          <AgentSchedules
            view={view}
            projectId={id}
            lists={lists}
            locked={locked}
            writes={writes}
            onDelete={setDeleting}
            openedOf={openedOf}
            theme={theme}
          />
        </>
      ),
    },
    question,
    left: (
      <Left
        view={view}
        projectId={id}
        waits={view.removed?.waits ?? removeWaits(id, listsRead.settled, reads.schedulesSettled)}
        locked={locked}
        writes={writes}
        onDelete={setDeleting}
        onOpen={notice === null ? null : () => (close(), nav.openTab(notice.jump))}
        lines={props.lines}
        close={close}
        theme={theme}
      />
    ),
  };
}

/** Whether one of the rows inside an opened row of the sheet is open. */
type OpenedOf = (key: string) => RowOpened;

/** What each piece of the sheet's two rows is given: what it shows, and the one way it writes. */
interface PieceProps {
  view: SheetView;
  projectId: string;
  lists: Lists | null;
  /** While a write runs or this plugin doesn't do the job: no control of it can be used. */
  locked: boolean;
  writes: SheetWrites;
  theme: PluginTheme;
}

/**
 * Whom the project's agents may message: a switch for each other project and one for the project itself, then what the
 * agents are told of it. A route that is set opens its agent. One the daemon always refuses has no switch, which would
 * show it as on, but Remove (`SheetView.refused`).
 */
function MayMessage({
  view,
  projectId: id,
  refs,
  lists,
  locked,
  writes,
  onTick,
  onWithin,
  openedOf,
  theme,
}: PieceProps & {
  refs: ReadonlyMap<string, ProjectRef>;
  onTick(tick: Tick): void;
  /** The switch for messages within the project; off, it asks first where something goes with its route. */
  onWithin(on: boolean): void;
  openedOf: OpenedOf;
}) {
  const rowOf = (tick: Tick, label: string, onPress: () => void, more: ReactNode | null): ListRow => {
    const refused = view.refused.get(tick.id) ?? null;
    const why = refused ?? tick.hint;
    const key = `to ${tick.id}`;
    return {
      key,
      lead: { project: tick.id, refs },
      title: tick.title,
      line: why === null ? null : tick.on ? { look: thought(why) } : { text: thought(why) },
      // Why it doesn't work says so already, and has the room a pill would take on a phone.
      pill: why === null || !tick.on ? tick.pill : null,
      ...(refused === null
        ? { toggle: { on: tick.on, label, disabled: locked || tick.disabled, onChange: onPress } }
        : { action: { label: tick.lost.length > 0 ? T.removeAsks : T.remove, disabled: locked, onPress } }),
      ...(more === null ? {} : { more, opened: openedOf(key) }),
    };
  };
  const routes = new Map(view.routes.map((route) => [route.to, route]));
  const rows = view.ticks.map((tick) => {
    const route = routes.get(tick.id);
    return rowOf(
      tick,
      T.mayMessage(tick.title),
      () => onTick(tick),
      route === undefined ? null : (
        <RouteOpened route={route} projectId={id} lists={lists} locked={locked} writes={writes} theme={theme} />
      ),
    );
  });
  const { told } = view;
  return (
    <>
      <RowMore
        notes={[
          ...(view.ticks.length === 0 ? [T.noTargets] : view.addProblem === null ? [T.routesHint] : []),
          ...(view.addProblem === null ? [] : [view.addProblem]),
        ]}
        actions={[]}
        theme={theme}
      />
      <MoreRows
        rows={[
          ...rows,
          rowOf(
            view.own,
            T.withinSwitch,
            () => onWithin(!view.own.on),
            <RowMore notes={[view.within.hint]} actions={[]} theme={theme} />,
          ),
          {
            key: "told",
            lead: { icon: "Info" },
            title: T.told,
            line: { text: toldSays(told) },
            more: (
              <>
                <RowMore notes={[told.hint]} actions={[]} theme={theme} />
                {told.text === null ? null : <Told text={told.text} theme={theme} />}
              </>
            ),
            opened: openedOf("told"),
          },
        ]}
        theme={theme}
      />
    </>
  );
}

/** A route's agent and archive when done; locked, with why, while the route has more than one rule. */
function RouteOpened({
  route,
  projectId: id,
  lists,
  locked,
  writes,
  theme,
}: Omit<PieceProps, "view"> & { route: RouteDetail }) {
  // A route with more than one rule can't be changed here; it is removed and set again.
  const doubled = route.locked !== null;
  const to = route.to;
  return (
    <>
      <RowMore notes={[route.locked ?? T.agentHint]} actions={[]} theme={theme} />
      <SettingsSelect
        label={T.provider}
        value={route.agent.provider}
        options={route.providers}
        disabled={locked || doubled}
        onValueChange={(provider) => {
          const agent = lists === null ? null : defaultAgent(lists, provider);
          if (agent !== null) writes.messages((doc) => setRouteDetails(doc, id, to, agent));
        }}
      />
      <SettingsSelect
        label={T.model}
        value={route.agent.model}
        options={route.models}
        disabled={locked || doubled}
        onValueChange={(model) => writes.messages((doc) => setRouteDetails(doc, id, to, { model }))}
      />
      <SettingsSelect
        label={T.mode}
        value={route.agent.mode}
        options={route.modes}
        disabled={locked || doubled}
        onValueChange={(mode) => writes.messages((doc) => setRouteDetails(doc, id, to, { mode }))}
      />
      <MoreRows
        rows={[
          {
            key: "archive",
            title: T.archive,
            line: { text: T.archiveHint },
            toggle: {
              on: route.archive,
              label: `${T.archive}, ${T.routeTo(route.title)}`,
              disabled: locked || doubled,
              onChange: (archiveWhenDone) =>
                writes.messages((doc) => setRouteDetails(doc, id, to, { archiveWhenDone })),
            },
          },
        ]}
        theme={theme}
      />
    </>
  );
}

/** The schedules the project's agents may set up: the switch, those there are, their limits and what is approved for them. */
function AgentSchedules({
  view,
  projectId: id,
  lists,
  locked,
  writes,
  onDelete,
  openedOf,
  theme,
}: PieceProps & { onDelete(line: ScheduleLine): void; openedOf: OpenedOf }) {
  const limit = (field: keyof typeof AGENT_SCHEDULE_BOUNDS, label: string, unit: string | null) => (
    <Limit
      field={field}
      label={label}
      unit={unit}
      view={view}
      projectId={id}
      locked={locked}
      writes={writes}
      theme={theme}
    />
  );
  return (
    <>
      <RowMore notes={[view.rulesProblem ?? view.schedulesHint]} actions={[]} theme={theme} />
      <MoreRows
        rows={[
          {
            key: "on",
            title: T.agentSchedulesSwitch,
            toggle: {
              on: view.schedulesOn,
              label: T.agentSchedulesSwitch,
              disabled: locked || (!view.schedulesOn && view.rulesProblem !== null),
              onChange: (on) =>
                writes.schedules((doc) => setAgentScheduleRules(doc, id, (rules) => ({ ...rules, enabled: on }))),
            },
          },
          {
            key: "approved",
            title: T.approved,
            line: approvedSays(view),
            more: <Approved view={view} projectId={id} lists={lists} locked={locked} writes={writes} theme={theme} />,
            opened: openedOf("approved"),
          },
          {
            key: "limits",
            title: T.limits,
            line: { text: limitsSay(view.rules) },
            more: (
              <>
                {limit("cap", T.cap, null)}
                {limit("minIntervalMinutes", T.interval, T.minutes)}
                {limit("maxExpiryDays", T.expiry, T.days)}
              </>
            ),
            opened: openedOf("limits"),
          },
          {
            key: "current",
            title: T.current,
            line: { text: currentSays(view) },
            more: <Schedules view={view} locked={locked} onDelete={onDelete} lines={null} theme={theme} />,
            opened: openedOf("current"),
          },
        ]}
        theme={theme}
      />
    </>
  );
}

/** One limit for schedules set by agents, saved when its field is left with a number in its range; else it says the range. */
function Limit({
  field,
  label,
  unit,
  view,
  projectId: id,
  locked,
  writes,
  theme,
}: Omit<PieceProps, "lists"> & {
  field: keyof typeof AGENT_SCHEDULE_BOUNDS;
  label: string;
  unit: string | null;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const saved = String(view.rules[field]);
  const text = draft ?? saved;
  const checked = limitValue(field, text);
  const problem = "problem" in checked ? checked.problem : null;
  const keep = () => {
    if (!("value" in checked)) return;
    if (text.trim() === saved) return setDraft(null);
    const value = checked.value;
    writes.schedules(
      (doc) => setAgentScheduleRules(doc, id, (rules) => ({ ...rules, [field]: value })),
      () => setDraft(null),
    );
  };
  const scale = grow(theme);
  return (
    <SettingsRow label={label} hint={unit ?? undefined} error={problem}>
      <Field
        theme={theme}
        value={text}
        editable={!locked && view.rulesProblem === null}
        onChangeText={setDraft}
        onBlur={keep}
        onSubmitEditing={keep}
        keyboardType="number-pad"
        accessibilityLabel={label}
        error={problem !== null}
        style={{ width: scale.px(80) }}
      />
    </SettingsRow>
  );
}

/** The approved providers, models and modes for schedules set by agents: each with Remove, then a form that approves one more. */
function Approved({ view, projectId: id, lists, locked, writes, theme }: PieceProps) {
  // The form starts at the agent a new route starts; until one is chosen here it follows that, so lists read after
  // the row opened still fill it.
  const [chosen, setAgent] = useState<RouteAgent | null>(null);
  const agent = chosen ?? view.newAgent ?? { provider: "", model: "", mode: "" };
  const options = agentOptions(lists, agent);
  const entry: ApprovedProviderMode = { provider: modelRef(agent.provider, agent.model), mode: agent.mode };
  const ready = agent.provider !== "" && agent.model !== "" && agent.mode !== "";
  const listed = view.approved.some((a) => approvalKey(a.entry) === approvalKey(entry));
  return (
    <>
      {view.approved.length === 0 ? (
        <RowMore notes={[T.noneApprovedHint]} actions={[]} theme={theme} />
      ) : (
        <MoreRows
          rows={view.approved.map((a) => ({
            key: a.key,
            title: a.label,
            action: {
              label: T.remove,
              disabled: locked,
              onPress: () => writes.schedules((doc) => setAgentScheduleRules(doc, id, unapproving(a.entry))),
            },
          }))}
          theme={theme}
        />
      )}
      <SettingsSelect
        label={T.provider}
        value={agent.provider}
        options={options.providers}
        disabled={locked || lists === null}
        onValueChange={(provider) => setAgent((lists === null ? null : defaultAgent(lists, provider)) ?? agent)}
      />
      <SettingsSelect
        label={T.model}
        value={agent.model}
        options={options.models}
        disabled={locked || lists === null}
        onValueChange={(model) => setAgent({ ...agent, model })}
      />
      <SettingsSelect
        label={T.mode}
        value={agent.mode}
        options={options.modes}
        disabled={locked || lists === null}
        onValueChange={(mode) => setAgent({ ...agent, mode })}
      />
      <RowMore
        notes={view.approveProblem !== null ? [view.approveProblem] : listed ? [T.approvedAlready] : []}
        actions={[
          {
            label: T.approve,
            disabled: locked || view.approveProblem !== null || !ready || listed,
            onPress: () => writes.schedules((doc) => setAgentScheduleRules(doc, id, approving(entry))),
          },
        ]}
        theme={theme}
      />
    </>
  );
}

/** The project's current agent schedules, each with Delete, which asks once more before it deletes. */
function Schedules({
  view,
  locked,
  onDelete,
  lines,
  theme,
}: Pick<PieceProps, "view" | "locked" | "theme"> & {
  onDelete(line: ScheduleLine): void;
  /** The line of a card of its own, right in a dialog (L7); null in what a row opens, which is in a card already. */
  lines: CardLines | null;
}) {
  const { lines: planned, note } = view.agentSchedules;
  const rows = planned.map((line): ListRow => ({
    key: line.id,
    title: line.name,
    line: { text: line.hint },
    action: { label: T.deleteAsks, disabled: locked, onPress: () => onDelete(line) },
  }));
  const said = <RowMore notes={[note ?? T.deleteHint]} actions={[]} theme={theme} />;
  if (lines !== null) return <List rows={rows} first={said} lines={lines} theme={theme} />;
  return (
    <>
      {said}
      {rows.length === 0 ? null : <MoreRows rows={rows} theme={theme} />}
    </>
  );
}

/** What agents here are told, as plain text in a quiet box. */
function Told({ text, theme }: { text: string; theme: PluginTheme }) {
  return (
    <View
      style={{
        ...CORNERS.field,
        backgroundColor: theme.colors.surface2,
        padding: SPACE.m,
        margin: SPACE.l,
        marginTop: 0,
      }}
    >
      <Words theme={theme} size="small" line="small" selectable style={{ color: theme.colors.foreground }}>
        {text}
      </Words>
    </View>
  );
}

/**
 * The question about a project Paseo no longer lists: what is left of it, its agent schedules, which have to go first,
 * and *Remove Its Settings*. Where nothing is left of it any more, it closes.
 */
function Left({
  view,
  projectId: id,
  waits,
  locked,
  writes,
  onDelete,
  onOpen,
  lines,
  close,
  theme,
}: Omit<PieceProps, "lists"> & {
  lines: CardLines;
  /** Why it can't go yet (`removeWaits`); null once it can. */
  waits: string | null;
  onDelete(line: ScheduleLine): void;
  /** Opens the tab the sentence over it names, while it names one. */
  onOpen: (() => void) | null;
  close(): void;
}) {
  const nothing = view.removed === null && waits === null;
  useEffect(() => {
    if (nothing) close();
  }, [nothing]);
  const { lines: planned, note } = view.agentSchedules;
  return (
    <Dialog title={T.removeTitle(view.title)} close={close}>
      {view.removed === null ? null : (
        <>
          <DialogText text={T.removedText} theme={theme} />
          <DialogText text={view.removed.summary} tone="quiet" theme={theme} />
        </>
      )}
      {view.notice === null ? null : <DialogText text={view.notice.text} tone="quiet" theme={theme} />}
      {waits === null ? null : <DialogText text={waits} tone="quiet" theme={theme} />}
      {planned.length > 0 ? (
        <Schedules view={view} locked={locked} onDelete={onDelete} lines={lines} theme={theme} />
      ) : note !== null ? (
        <DialogText text={note} tone="quiet" theme={theme} />
      ) : null}
      <DialogButtons
        kind="delete"
        confirm={T.removeSettings}
        disabled={locked || waits !== null || nothing}
        // While it waits, what is written is another change, such as one of the schedules being deleted.
        work={{ word: T.removing, now: writes.busy && waits === null }}
        onConfirm={() => writes.forget((doc) => withoutProject(doc, id))}
        close={close}
        aside={
          onOpen === null || view.notice === null
            ? null
            : { label: CONNECTION_TEXTS.openIn(view.notice.jump), disabled: false, onPress: onOpen }
        }
        theme={theme}
      />
    </Dialog>
  );
}

/** Its schedules are read with Paseo's lists; what its agents are told is not shown. */
const LEFT_SHOWN = { messages: false, schedules: true };

/** What is left of a project Paseo no longer lists, with *Remove Its Settings*: what its line on the Connections page opens. */
export function ProjectLeft(props: Omit<ProjectMessagesProps, "shown">) {
  const { left, question } = useProjectMessages({ ...props, shown: LEFT_SHOWN });
  const unread = props.messages.state === "failed";
  // Nothing can be said of what is left: closed for good, never back unasked.
  useEffect(() => {
    if (unread) props.close();
  }, [unread]);
  return question ?? left;
}
