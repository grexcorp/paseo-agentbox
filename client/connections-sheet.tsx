import type { JobRead } from "./sb-job-reads";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { Icon, SettingsCard, SettingsRow, SettingsSelect, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { addSingleService, type AddServiceProblem } from "../shared/assignment";
import type { Changed, Settings as VaultSettings } from "../shared/settings";
import { modelRef } from "../shared/paseo-values";
import type { Lists, JobStatus } from "../shared/switchboard/rpc";
import {
  AGENT_SCHEDULE_BOUNDS,
  approvalKey,
  approving,
  removeRoute,
  setAgentScheduleRules,
  setRoute,
  setRouteDetails,
  setSameProject,
  settingsDefinition as messagesDefinition,
  unapproving,
  withoutProject,
  type ApprovedProviderMode,
  type MessagesChange,
  type RouteAgent,
  type Settings as MessagesSettings,
} from "../shared/switchboard/settings";
import type { TabProject } from "./boxes-view";
import { dimmedOpacity, quietTextColor } from "./colors";
import type { ModelRoute } from "./connections-model";
import { useSbLists, useSheetReads } from "./connections-sheet-reads";
import {
  addServiceWorded,
  agentOptions,
  askedAbout,
  defaultAgent,
  limitValue,
  sheetView,
  tickPress,
  type RouteDetail,
  type SheetView,
  type Tick,
} from "./connections-sheet-view";
import { CONNECTION_TEXTS } from "./connections-texts";
import { useDialogWrite } from "./dialog-write";
import type { TabId } from "./nav";
import { RoutePill } from "./route-pill";
import { phaseWorded } from "./sb-phase";
import { loaded, type Known } from "./known";
import { known } from "./sb-route-reads";
import { useJobStatus } from "./sb-job-reads";
import { SETTINGS_TEXTS, updateChanged } from "./settings-update";
import { DIALOG_TEXTS } from "./ui-texts";
import { CORNERS } from "./edges";
import { Field, grow, Words } from "./words";
import { Button, Dialog, DialogButtons, DialogFacts, DialogText, usePhone } from "./visuals";

/*
 * A project's sheet, opened by *Change…* at *Can message* on the Connections page. It changes only the project's routes
 * out, its messages within it, its rules for schedules set by agents and, with Add the Service, its service list, each
 * through its named function (`setRoute`, `removeRoute`, `setRouteDetails`, `setSameProject`, `setAgentScheduleRules`,
 * `withoutProject` on the messages document; `addSingleService` on the Agent Vault settings), applied to the document
 * as saved by then; and it deletes one of the project's agent schedules through Paseo. One write at a time, and every
 * control is locked while one runs and while this plugin does not do the job (`useSheetWrites`, D4); a refused or failed write
 * is said in one toast and changes nothing. What it shows comes from `sheetView`.
 */

const T = CONNECTION_TEXTS.sheet;

/** The sheet's writes, one at a time: `busy` while one runs; each says a refusal or a failure in one toast. */
interface SheetWrites {
  busy: boolean;
  /** A change of the messages document through one of the route writes. */
  messages(change: (doc: MessagesSettings) => MessagesChange, then?: () => void): void;
  /** A change of the Agent Vault settings: only Add the Service, its refusal said in the sheet's words (`addServiceWorded`). */
  vault(change: (doc: VaultSettings) => Changed<VaultSettings, AddServiceProblem>): void;
  /** Deletes one agent schedule through Paseo. */
  remove(scheduleId: string, then: () => void): void;
  /** Remove Its Settings: the project's whole entry, and the sheet closes once it is written. */
  forget(change: (doc: MessagesSettings) => MessagesChange): void;
}

/** The one place the sheet writes: its two documents, each change applied as saved by then (`updateChanged`), through one dialog write. */
function useSheetWrites(
  updates: SheetProps["updates"],
  jobStatus: Known<JobRead>,
  close: () => void,
  deleteSchedule: (scheduleId: string) => Promise<string | null>,
): SheetWrites {
  const dialog = useDialogWrite(close);
  const toast = useToast();
  const said = (sentence: string | null) => {
    if (sentence !== null) toast.error(sentence);
    return sentence === null;
  };
  return {
    busy: dialog.busy,
    messages: (change, then) =>
      dialog.send(
        async () =>
          said(await updateChanged(updates.messages, phaseWorded(change, jobStatus), SETTINGS_TEXTS.notSaved)),
        { stay: true, then },
      ),
    vault: (change) =>
      dialog.send(
        async () => said(await updateChanged(updates.vault, addServiceWorded(change), SETTINGS_TEXTS.notSaved)),
        { stay: true },
      ),
    remove: (scheduleId, then) => dialog.send(async () => said(await deleteSchedule(scheduleId)), { stay: true, then }),
    forget: (change) =>
      dialog.send(async () =>
        said(await updateChanged(updates.messages, phaseWorded(change, jobStatus), SETTINGS_TEXTS.notSaved)),
      ),
  };
}

export interface SheetProps {
  projectId: string;
  projects: readonly TabProject[];
  /** The messages document, ready, as the page read it. */
  messages: MessagesSettings;
  vault: Known<VaultSettings>;
  /** The updaters of the two documents the sheet writes, which the page holds: a save goes on after the sheet is closed. */
  updates: {
    messages(change: (doc: MessagesSettings) => MessagesSettings): Promise<boolean>;
    vault(change: (doc: VaultSettings) => VaultSettings): Promise<boolean>;
  };
  routes: readonly ModelRoute[];
  theme: PluginTheme;
  close(): void;
  onJump(tab: TabId): void;
}

export function ConnectionsSheet(props: SheetProps) {
  const { projectId: id, theme, close } = props;
  // The messages document as Paseo has it; its revision reads what agents are told again after a change.
  const document = useSettings(messagesDefinition);
  const revision = document.status === "ready" ? (document.revision ?? null) : null;
  const reads = useSheetReads(id, revision);
  // Where the job is, with the screen's key (MT6).
  const jobStatus = useJobStatus(loaded(document), revision);
  // Paseo's lists, read again each time the sheet opens: its choices, what is gone, and when Remove may go.
  const listsRead = useSbLists(true, true);
  const writes = useSheetWrites(props.updates, jobStatus, close, reads.remove);
  const [details, setDetails] = useState(false);
  // The route whose end is asked about, in the sheet's own dialog, by the project it goes to: `id` is the one within it.
  const [asked, setAsked] = useState<string | null>(null);
  const services = reads.services.state === "read" ? reads.services.value : null;
  const view = sheetView({
    projectId: id,
    projects: props.projects,
    messages: props.messages,
    vault: props.vault,
    routes: props.routes,
    jobStatus,
    lists: listsRead.lists,
    listsLatest: listsRead.latest,
    schedules: reads.schedules,
    settled: { lists: listsRead.settled, schedules: reads.schedulesSettled },
    instructions: reads.instructions,
    catalog: reads.services,
  });
  // Every control is locked while a write runs, and while this plugin does not do the job.
  const locked = writes.busy || !view.editable;
  const lists = listsRead.lists.state === "read" ? listsRead.lists.value : null;
  const service = props.messages.messagesService;
  const asking = askedAbout(view, id, asked);
  const answered = () => setAsked(null);
  // A route that went meanwhile is asked about no more, also once it is set again.
  const gone = asked !== null && asking === null;
  useEffect(() => {
    if (gone) setAsked(null);
  }, [gone]);
  if (asking !== null)
    return (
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
    );
  const press = (tick: Tick) => {
    const does = tickPress(tick, view.newAgent);
    if (does?.act === "ask") setAsked(tick.id);
    if (does?.act === "remove") writes.messages((doc) => removeRoute(doc, id, tick.id));
    if (does?.act === "set") writes.messages((doc) => setRoute(doc, id, tick.id, does.agent));
  };
  const switchWithin = (on: boolean) => {
    if (!on && view.within.lost.length > 0) setAsked(id);
    else writes.messages((doc) => setSameProject(doc, id, on, view.newAgent));
  };
  return (
    // Always to be closed: a write under way goes on and says a refusal or a failure in its toast.
    <Dialog title={view.title} close={close}>
      <Quiet text={view.removed === null ? T.sub : view.removed.text} theme={theme} />
      {view.notice !== null ? (
        <Line text={view.notice.text} theme={theme}>
          <Button
            label={CONNECTION_TEXTS.openIn(view.notice.jump)}
            icon="ChevronRight"
            onPress={() => props.onJump(view.notice!.jump)}
            theme={theme}
          />
        </Line>
      ) : null}
      {view.removed !== null ? (
        <>
          <Quiet text={view.removed.summary} theme={theme} />
          <Schedules view={view} locked={locked} writes={writes} theme={theme} />
          {view.removed.waits !== null ? <Quiet text={view.removed.waits} theme={theme} /> : null}
          <Actions>
            <Button
              kind="delete"
              label={T.removeSettings}
              disabled={locked || view.removed.waits !== null}
              onPress={() => writes.forget((doc) => withoutProject(doc, id))}
              theme={theme}
            />
          </Actions>
        </>
      ) : (
        <>
          {view.lacking !== null && service !== null ? (
            <>
              <Line text={view.lacking.text} theme={theme}>
                <Button
                  label={T.addService}
                  disabled={locked || services === null || view.lacking.problem !== null}
                  onPress={() =>
                    services !== null && writes.vault((doc) => addSingleService(doc, id, service, services))
                  }
                  theme={theme}
                />
              </Line>
              {view.lacking.problem !== null ? <Quiet text={view.lacking.problem} theme={theme} /> : null}
            </>
          ) : null}
          <Heading text={T.routes} theme={theme} />
          <Quiet text={view.ticks.length === 0 ? T.noTargets : (view.addProblem ?? T.routesHint)} theme={theme} />
          <View style={{ gap: 2 }}>
            {view.ticks.map((tick) => (
              <TickRow
                key={tick.id}
                tick={tick}
                locked={locked || tick.disabled}
                onPress={() => press(tick)}
                theme={theme}
              />
            ))}
          </View>
          <Heading text={T.agentSchedules} theme={theme} />
          <SettingsCard>
            <SettingsSwitch
              label={T.agentSchedulesSwitch}
              hint={view.rulesProblem ?? view.schedulesHint}
              value={view.schedulesOn}
              disabled={locked || (!view.schedulesOn && view.rulesProblem !== null)}
              onValueChange={(on) =>
                writes.messages((doc) => setAgentScheduleRules(doc, id, (rules) => ({ ...rules, enabled: on })))
              }
            />
          </SettingsCard>
          <Button
            label={details ? CONNECTION_TEXTS.less : T.details}
            icon={details ? "ChevronUp" : "ChevronDown"}
            expanded={details}
            onPress={() => setDetails((open) => !open)}
            theme={theme}
          />
          {details ? (
            <Details
              view={view}
              projectId={id}
              lists={lists}
              locked={locked}
              writes={writes}
              onWithin={switchWithin}
              theme={theme}
            />
          ) : null}
        </>
      )}
      <Actions>
        <Quiet text={writes.busy ? T.saving : T.saved} theme={theme} />
        <Button kind="main" label={T.done} onPress={close} theme={theme} />
      </Actions>
    </Dialog>
  );
}

/** What Details shows: each route's agent, messages within the project, the limits and approvals, the agent schedules, what agents are told. */
function Details({
  view,
  projectId: id,
  lists,
  locked,
  writes,
  onWithin,
  theme,
}: {
  view: SheetView;
  projectId: string;
  lists: Lists | null;
  locked: boolean;
  writes: SheetWrites;
  /** The switch for messages within the project; off, it asks first where something goes with its route. */
  onWithin(on: boolean): void;
  theme: PluginTheme;
}) {
  const [shown, setShown] = useState(false);
  return (
    <View style={{ gap: 16 }}>
      {view.routes.map((route) => (
        <RouteCard key={route.to} route={route} projectId={id} lists={lists} locked={locked} writes={writes} />
      ))}
      <Heading text={T.within} theme={theme} />
      <SettingsCard>
        <SettingsSwitch
          label={T.withinSwitch}
          hint={view.within.problem ?? view.within.hint}
          value={view.within.on}
          disabled={locked || (!view.within.on && view.within.problem !== null)}
          onValueChange={onWithin}
        />
      </SettingsCard>
      <Heading text={T.limits} theme={theme} />
      <SettingsCard>
        <Limit
          field="cap"
          label={T.cap}
          unit={null}
          view={view}
          projectId={id}
          locked={locked}
          writes={writes}
          theme={theme}
        />
        <Limit
          field="minIntervalMinutes"
          label={T.interval}
          unit={T.minutes}
          view={view}
          projectId={id}
          locked={locked}
          writes={writes}
          theme={theme}
        />
        <Limit
          field="maxExpiryDays"
          label={T.expiry}
          unit={T.days}
          view={view}
          projectId={id}
          locked={locked}
          writes={writes}
          theme={theme}
        />
      </SettingsCard>
      <Approved view={view} projectId={id} lists={lists} locked={locked} writes={writes} theme={theme} />
      <Schedules view={view} locked={locked} writes={writes} theme={theme} />
      <Heading text={T.told} theme={theme} />
      <Quiet text={view.told.hint} theme={theme} />
      {view.told.text !== null ? (
        <>
          <Actions>
            <Button
              label={shown ? CONNECTION_TEXTS.less : CONNECTION_TEXTS.more}
              expanded={shown}
              onPress={() => setShown((s) => !s)}
              theme={theme}
            />
          </Actions>
          {shown ? <Told text={view.told.text} theme={theme} /> : null}
        </>
      ) : null}
    </View>
  );
}

/** A route's agent and archive when done; locked, with why, while the route has more than one rule. */
function RouteCard({
  route,
  projectId: id,
  lists,
  locked,
  writes,
}: {
  route: RouteDetail;
  projectId: string;
  lists: Lists | null;
  locked: boolean;
  writes: SheetWrites;
}) {
  // A route with more than one rule can't be changed here; it is removed and set again.
  const doubled = route.locked !== null;
  const to = route.to;
  return (
    <SettingsCard>
      <SettingsRow label={T.routeTo(route.title)} hint={route.locked ?? T.agentHint} />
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
      <SettingsSwitch
        label={T.archive}
        hint={T.archiveHint}
        value={route.archive}
        disabled={locked || doubled}
        onValueChange={(archiveWhenDone) => writes.messages((doc) => setRouteDetails(doc, id, to, { archiveWhenDone }))}
      />
    </SettingsCard>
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
}: {
  field: keyof typeof AGENT_SCHEDULE_BOUNDS;
  label: string;
  unit: string | null;
  view: SheetView;
  projectId: string;
  locked: boolean;
  writes: SheetWrites;
  theme: PluginTheme;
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
    writes.messages(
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
function Approved({
  view,
  projectId: id,
  lists,
  locked,
  writes,
  theme,
}: {
  view: SheetView;
  projectId: string;
  lists: Lists | null;
  locked: boolean;
  writes: SheetWrites;
  theme: PluginTheme;
}) {
  // The form starts at the agent a new route starts; until one is chosen here it follows that, so lists read after
  // Details opened still fill it.
  const [chosen, setAgent] = useState<RouteAgent | null>(null);
  const agent = chosen ?? view.newAgent ?? { provider: "", model: "", mode: "" };
  const options = agentOptions(lists, agent);
  const entry: ApprovedProviderMode = { provider: modelRef(agent.provider, agent.model), mode: agent.mode };
  const ready = agent.provider !== "" && agent.model !== "" && agent.mode !== "";
  return (
    <>
      <Heading text={T.approved} theme={theme} />
      <SettingsCard>
        {view.approved.length === 0 ? <SettingsRow label={T.noneApproved} hint={T.noneApprovedHint} /> : null}
        {view.approved.map((a) => (
          <SettingsRow key={a.key} label={a.label}>
            <Button
              label={T.remove}
              disabled={locked}
              onPress={() => writes.messages((doc) => setAgentScheduleRules(doc, id, unapproving(a.entry)))}
              theme={theme}
            />
          </SettingsRow>
        ))}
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
      </SettingsCard>
      {view.approveProblem !== null ? <Quiet text={view.approveProblem} theme={theme} /> : null}
      <Actions>
        <Button
          label={T.approve}
          disabled={
            locked ||
            view.approveProblem !== null ||
            !ready ||
            view.approved.some((a) => approvalKey(a.entry) === approvalKey(entry))
          }
          onPress={() => writes.messages((doc) => setAgentScheduleRules(doc, id, approving(entry)))}
          theme={theme}
        />
      </Actions>
    </>
  );
}

/** The project's current agent schedules, each with Delete, asked once more before it deletes. */
function Schedules({
  view,
  locked,
  writes,
  theme,
}: {
  view: SheetView;
  locked: boolean;
  writes: SheetWrites;
  theme: PluginTheme;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  const { lines, note } = view.agentSchedules;
  return (
    <>
      <Heading text={T.current} theme={theme} />
      <Quiet text={note ?? T.deleteHint} theme={theme} />
      {lines.length > 0 ? (
        <SettingsCard>
          {lines.map((line) => (
            <SettingsRow key={line.id} label={line.name} hint={line.hint}>
              {asking === line.id ? (
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <Button label={DIALOG_TEXTS.cancel} onPress={() => setAsking(null)} theme={theme} />
                  <Button
                    kind="delete"
                    label={T.delete}
                    disabled={locked}
                    onPress={() => writes.remove(line.id, () => setAsking(null))}
                    theme={theme}
                  />
                </View>
              ) : (
                <Button label={T.delete} disabled={locked} onPress={() => setAsking(line.id)} theme={theme} />
              )}
            </SettingsRow>
          ))}
        </SettingsCard>
      ) : null}
    </>
  );
}

/** A project it may message: a tick, its title and why the route does not work, and the route's pill in its slot. */
function TickRow({
  tick,
  locked,
  onPress,
  theme,
}: {
  tick: Tick;
  locked: boolean;
  onPress(): void;
  theme: PluginTheme;
}) {
  const scale = grow(theme);
  const quiet = quietTextColor(theme.colors);
  const phone = usePhone();
  // Dimmed part by part, not as a whole: in a light theme the pill's word reads only at its full strength.
  const dimmed = locked ? dimmedOpacity(theme.colors) : { words: 1, pill: 1 };
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={tick.title}
      accessibilityState={{ checked: tick.on, disabled: locked }}
      aria-checked={tick.on}
      disabled={locked}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 12,
        rowGap: 6,
        paddingHorizontal: 4,
        paddingVertical: 8,
        ...CORNERS.field,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <View
        style={{
          width: scale.px(18),
          height: scale.px(18),
          ...CORNERS.chip,
          borderWidth: 1.5,
          opacity: dimmed.words,
          borderColor: tick.on ? theme.colors.foreground : quiet,
          backgroundColor: tick.on ? theme.colors.foreground : "transparent",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {tick.on ? <Icon name="Check" size={scale.px(14)} color={theme.colors.surface1} /> : null}
      </View>
      <View
        style={{ flexGrow: 1, flexShrink: 1, flexBasis: phone ? "70%" : scale.px(200), gap: 2, opacity: dimmed.words }}
      >
        <Words theme={theme} size="base" weight="semibold" style={{ color: theme.colors.foreground }}>
          {tick.title}
        </Words>
        {tick.hint !== null ? (
          <Words theme={theme} size="small" line="small" style={{ color: quiet }}>
            {tick.hint}
          </Words>
        ) : null}
      </View>
      <View style={{ opacity: dimmed.pill }}>
        <RoutePill pill={tick.pill} align="flex-end" theme={theme} />
      </View>
    </Pressable>
  );
}

/** What agents here are told, as plain text in a quiet box. */
function Told({ text, theme }: { text: string; theme: PluginTheme }) {
  return (
    <View style={{ ...CORNERS.field, backgroundColor: theme.colors.surface2, padding: 12 }}>
      <Words theme={theme} size="small" line="small" selectable style={{ color: theme.colors.foreground }}>
        {text}
      </Words>
    </View>
  );
}

function Heading({ text, theme }: { text: string; theme: PluginTheme }) {
  return (
    <Words
      theme={theme}
      size="base"
      line="base"
      accessibilityRole="header"
      weight="semibold"
      style={{ color: theme.colors.foreground }}
    >
      {text}
    </Words>
  );
}

function Quiet({ text, theme }: { text: string; theme: PluginTheme }) {
  return (
    <Words theme={theme} size="small" line="small" style={{ flexShrink: 1, color: quietTextColor(theme.colors) }}>
      {text}
    </Words>
  );
}

/** One sentence with its action at the right, wrapping below it where there is no room. */
function Line({ text, theme, children }: { text: string; theme: PluginTheme; children: ReactNode }) {
  const scale = grow(theme);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6 }}>
      <Words
        theme={theme}
        size="base"
        line="base"
        style={{ flexGrow: 1, flexShrink: 1, flexBasis: scale.px(220), color: theme.colors.foreground }}
      >
        {text}
      </Words>
      <View style={{ marginLeft: "auto" }}>{children}</View>
    </View>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
      {children}
    </View>
  );
}
