import { Children, isValidElement, useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { setTokenRpc } from "../shared/switchboard/rpc";
import {
  setMessagesService,
  setPushLanguage,
  settingsDefinition,
  type MessagesChange,
  type PushLanguage,
  type Settings,
} from "../shared/switchboard/settings";
import { quietTextColor } from "./colors";
import { CONNECTION_TEXTS } from "./connections-texts";
import { useDialogWrite } from "./dialog-write";
import { loaded, type Known } from "./known";
import {
  List,
  ReadingSection,
  RowMore,
  Section,
  type ListRow,
  type RowAction,
  type RowLine,
  type RowNote,
} from "./list";
import { useNav } from "./nav";
import { SettingsRow, SettingsSelect } from "./paseo-rows";
import { readAgainHead, useReadAgain } from "./read-again";
import { MESSAGES_KEYS, useMessagesReads } from "./sb-messages-reads";
import { SecretMaker } from "./sb-secret";
import { phaseView, phaseWorded } from "./sb-phase";
import { listenerLine } from "./sb-routes";
import { dotsHeld } from "./sb-runs-view";
import { threadsCard, THREADS_TEXTS } from "./sb-threads-view";
import {
  afterDiscard,
  changedFields,
  keepTyped,
  LISTENER_FIELDS,
  needsTurnOnForm,
  problemOf,
  saveDraft,
  saveTyped,
  secretStored,
  SET_FIELDS,
  setProblems,
  shownText,
  switchJob,
  switchMessages,
  turnOnMessages,
  turnOnProblems,
  typedOn,
  whyNotStored,
  withEdit,
  type Draft,
  type ListenerField,
  type TurnOnField,
  type TurnOnForm,
  type TurnOnRefusal,
  offeredPort,
  withOffer,
} from "./sb-messages-edits";
import {
  besideForm,
  MESSAGES_TEXTS,
  messagesSwitchView,
  needRows,
  nextNeed,
  noServices,
  settingsLine,
  tokenView,
  turnOnLine,
  wholeJobView,
  type JobAction,
  type MessagesReads,
  type NeedDoes,
  type NeedRow,
} from "./sb-messages-view";
import { useSettingsUpdater } from "./settings-store";
import { SETTINGS_TEXTS, updateChanged } from "./settings-update";
import { SPACE } from "./shapes";
import { SAVE_TEXTS, SUMMARY_TEXTS } from "./ui-texts";
import {
  AttentionCard,
  Button,
  Choice,
  Dialog,
  DialogButtons,
  DialogText,
  Facts,
  Notice,
  Prose,
  SaveLine,
} from "./visuals";
import { Field, grow } from "./words";

/*
 * The Messages tab. While something messages can't do without is missing: one form that checks all of it, saves it and
 * turns them on, and over it, where they are on already, the switch and what is open beside that. Then: the switch
 * Messages between projects, under it what is open (or that everything works), the way to the threads screen, and one
 * row Settings that opens the rest, the whole job's Turn Off at its end. What it shows comes from the view models
 * (client/sb-messages-view.ts, client/sb-messages-edits.ts, the threads' row from client/sb-threads-view.ts); every
 * change of the document is a function applied to the messages document as saved by then, one write at a time, and every
 * control that writes is locked while one runs. What became of a write stands where it was asked for. The secret travels
 * only in its own call, typed into a field that hides it and kept out of React's state; the tab never shows it.
 */

export function SbMessagesScreen(props: PluginSurfaceProps) {
  return <Messages key={props.host.id} {...props} />;
}

/** Where a write was asked for: there it says that it runs, and why it failed. A dialog says it itself. */
type Place = "form" | "switch" | "job" | "fields" | "service" | "language" | "whole" | "dialog";

/** What an open point's *Set…* sets, each in a dialog of its own. */
type SetWhat = Extract<NeedDoes, { kind: "set" }>["what"];

/** A write of a dialog: null once written, the sentence why not, or undefined while another write of the tab runs. */
type Answer = Promise<string | null | undefined>;

const SAVING: RowLine = { state: { word: SAVE_TEXTS.saving, dot: "busy" } };
const READING: RowLine = { state: { word: SUMMARY_TEXTS.checking, dot: "busy" } };

function Messages({ theme, host }: PluginSurfaceProps) {
  const settings = useSettings(settingsDefinition);
  const nav = useNav();
  const again = useReadAgain(MESSAGES_KEYS);
  const document = loaded(settings);
  const { reads, refreshStatus, refreshToken } = useMessagesReads(
    document,
    settings.status === "ready" ? (settings.revision ?? null) : null,
  );
  const update = useSettingsUpdater<Settings>(settings);
  const running = useRef(false);
  const [writing, setWriting] = useState<Place | null>(null);
  const [failed, setFailed] = useState<{ at: Place; text: string } | null>(null);
  const [explained, setExplained] = useState(false);
  const [dialog, setDialog] = useState<SetWhat | null>(null);
  // Kept here, so what is typed in Settings stays while its row is closed.
  const [draft, setDraft] = useState<Draft>({});
  // The form stays from its first write until messages are on, though nothing may be missing in between.
  const [held, setHeld] = useState(false);

  if (document.state === "reading")
    return <ReadingSection title={MESSAGES_TEXTS.status} rows={2} lines="strong" theme={theme} />;
  if (document.state === "failed") {
    // A document whose read failed, or that does not fit, is only read again here: never reset from this tab.
    return (
      <View style={{ marginBottom: SPACE.xl }}>
        <AttentionCard theme={theme} lines="strong">
          <Notice text={MESSAGES_TEXTS.unreadSettings} theme={theme} />
          <View style={{ flexDirection: "row", paddingHorizontal: SPACE.l, paddingVertical: SPACE.m }}>
            <Button label={MESSAGES_TEXTS.reload} onPress={() => void settings.reload()} theme={theme} />
          </View>
        </AttentionCard>
      </View>
    );
  }
  const values = document.value;

  /**
   * Runs one write at a time: every control that writes is locked meanwhile, and a write asked for while one runs is
   * not run (undefined). Every write of the document in this tab goes through it, the form's and the dialogs' too.
   */
  async function one<T>(at: Place, work: () => Promise<T>): Promise<T | undefined> {
    if (running.current) return undefined;
    running.current = true;
    setWriting(at);
    setFailed(null);
    try {
      return await work();
    } finally {
      running.current = false;
      setWriting(null);
    }
  }
  /**
   * A change that may be refused, written in turn: null once written, else the one sentence why not (a refusal because
   * the job is not here in the phase's words, `phaseWorded`); undefined while another write runs.
   */
  const writeInTurn = (at: Place, change: (doc: Settings) => MessagesChange) =>
    one(at, () => updateChanged(update, phaseWorded(change, reads.status), SETTINGS_TEXTS.notSaved));
  /** The same for a control of the tab, which says itself what became of it. */
  const write = async (at: Place, change: (doc: Settings) => MessagesChange) => {
    const said = await writeInTurn(at, change);
    if (typeof said === "string") setFailed({ at, text: said });
    return said;
  };
  /** A write that may move the job, or turn it on or off: where it is is read again after it. */
  const moveJob = (at: Place, change: (doc: Settings) => MessagesChange) =>
    void write(at, change).then(() => refreshStatus());
  const turnJob = (at: Place, action: JobAction) => moveJob(at, (doc) => switchJob(doc, action));

  /** The form's press: the secret in its own call, the fields and the switch (`turnOnMessages`), then what they changed. */
  const turnOn = (form: TurnOnForm, sendSecret: () => Promise<string | null>) =>
    one("form", async () => {
      setHeld(true);
      const refusal = await turnOnMessages(
        values,
        form,
        reads,
        (change) => updateChanged(update, phaseWorded(change, reads.status), SETTINGS_TEXTS.notSaved),
        sendSecret,
      );
      await Promise.all([refreshStatus(), refreshToken()]);
      if (refusal === null) setHeld(false);
      return refusal;
    });
  /** The secret's dialog: its own call, then whether one is stored is read again. */
  const storeSecret = (send: () => Promise<string | null>) =>
    one("dialog", async () => {
      const said = await send();
      await refreshToken();
      return said;
    });

  const phase = phaseView(values, reads.status);
  const lacking = needsTurnOnForm(values, reads.token);
  const missing = held || lacking;
  const toggle = messagesSwitchView(values, reads.status, lacking);
  const locked = writing !== null || !phase.settingsWritable;
  const failedAt = (at: Place) => (failed?.at === at ? failed.text : null);
  const notesAt = (at: Place): RowNote[] => {
    const text = failedAt(at);
    return text === null ? [] : [{ key: at, tone: "danger", text, onDismiss: () => setFailed(null) }];
  };

  const press = (does: NeedDoes) => {
    if (does.kind === "set") return setDialog(does.what);
    if (does.kind === "tab") return nav.openTab(does.tab);
    if (does.kind === "turn-off") return turnJob("job", "turn-off");
    return again.press();
  };
  /** An open point as a row: its button does what the point says, and one that leads to another tab does as a whole. */
  const needRow = ({ key, tone, title, line, button, facts }: NeedRow): ListRow => {
    const does = button?.does ?? null;
    const reading = does?.kind === "again" && again.disabled;
    const writes = does?.kind === "set" || does?.kind === "turn-off";
    const action: RowAction | null =
      button === null
        ? null
        : {
            label: button.label,
            disabled: reading || (writes && writing !== null),
            onPress: () => press(button.does),
          };
    const row = {
      key,
      ...(tone === null ? {} : { lead: { tone } }),
      title,
      line: reading ? READING : does?.kind === "turn-off" && writing === "job" ? SAVING : line,
      action,
      notes: does?.kind === "turn-off" ? notesAt("job") : [],
    };
    if (does?.kind === "tab") return { ...row, go: () => nav.openTab(does.tab) };
    if (facts === null) return row;
    return {
      ...row,
      more: (
        <RowMore actions={[]} theme={theme}>
          <Facts facts={facts} theme={theme} />
        </RowMore>
      ),
    };
  };
  const needs = needRows(values, reads);
  const switchRow: ListRow = {
    key: "switch",
    title: MESSAGES_TEXTS.switch.label,
    line: writing === "switch" ? SAVING : { text: toggle.line },
    toggle: {
      on: toggle.on,
      label: MESSAGES_TEXTS.switch.label,
      disabled: writing !== null || !toggle.usable,
      onChange: (on) => moveJob("switch", (doc) => switchMessages(doc, on)),
    },
    notes: notesAt("switch"),
  };
  // Over the form: the switch while messages are on, and what is open but for what the form asks for.
  const above = [...(toggle.on ? [switchRow] : []), ...besideForm(needs).map(needRow)];

  // Beside the form, which holds the others, only what it does not ask for.
  const fields = missing ? LISTENER_FIELDS.filter((field) => !isTurnOnField(field)) : LISTENER_FIELDS;
  const unsaved = changedFields(draft, values).filter((field) => fields.includes(field));
  // Nothing more is typed while it runs: the fields are locked then.
  const saveFields = () => void saveTyped(draft, fields, (change) => write("fields", change)).then(setDraft);
  /** Changes what is typed in Settings; why the last save failed was said of what was typed before. */
  const typeIn = (change: (now: Draft) => Draft) => {
    setDraft(change);
    setFailed((now) => (now?.at === "fields" ? null : now));
  };

  return (
    <View style={{ marginBottom: SPACE.xl }}>
      <Section
        title={missing ? MESSAGES_TEXTS.turnOn.title : MESSAGES_TEXTS.status}
        action={readAgainHead(again)}
        info={
          missing
            ? null
            : {
                label: MESSAGES_TEXTS.about,
                open: explained,
                onToggle: () => setExplained(!explained),
                children: (
                  <AttentionCard theme={theme} lines="strong">
                    <Prose lines={[MESSAGES_TEXTS.intro]} theme={theme} />
                  </AttentionCard>
                ),
              }
        }
        theme={theme}
      >
        {missing ? (
          <View style={{ gap: SPACE.m }}>
            {above.length === 0 ? null : <List rows={above} lines="strong" theme={theme} />}
            <SetUpForm
              hostId={host.id}
              values={values}
              reads={reads}
              working={writing === "form"}
              locked={writing !== null || !toggle.usable}
              turnOn={turnOn}
              openVault={() => nav.openTab("vault")}
              theme={theme}
            />
          </View>
        ) : (
          <List rows={[switchRow, ...needs.map(needRow)]} next={nextNeed(needs)} lines="strong" theme={theme} />
        )}
      </Section>
      <List
        rows={[
          {
            key: "threads",
            title: THREADS_TEXTS.card.title,
            line: { text: dotsHeld(threadsCard(reads.threads)) },
            go: nav.openThreads,
          },
          {
            key: "settings",
            title: MESSAGES_TEXTS.settings.title,
            line: settingsLine(values, reads.status, { unsaved: unsaved.length > 0, form: missing }),
            more: (
              <SettingsLines
                values={values}
                reads={reads}
                fields={fields}
                draft={draft}
                unsaved={unsaved}
                onType={(field, text) => typeIn((now) => withEdit(now, values, field, text))}
                onSave={saveFields}
                onDiscard={() => typeIn((now) => afterDiscard(now, fields))}
                rest={missing}
                writing={writing}
                locked={locked}
                failedAt={failedAt}
                write={(at, change) => void write(at, change)}
                onSecret={() => setDialog("secret")}
                turnJob={(action) => turnJob("whole", action)}
                theme={theme}
              />
            ),
          },
        ]}
        lines="strong"
        theme={theme}
      />
      {dialog === "listen" || dialog === "agents" ? (
        <FieldsDialog
          what={dialog}
          values={values}
          blocked={writing !== null}
          write={(change) => writeInTurn("dialog", change)}
          close={() => setDialog(null)}
          theme={theme}
        />
      ) : null}
      {dialog === "secret" ? (
        <SecretDialog
          replace={secretStored(reads.token)}
          blocked={writing !== null}
          store={storeSecret}
          close={() => setDialog(null)}
          theme={theme}
        />
      ) : null}
      {dialog === "service" ? (
        <ServiceDialog
          services={reads.services}
          blocked={writing !== null}
          write={(change) => writeInTurn("dialog", change)}
          close={() => setDialog(null)}
          theme={theme}
        />
      ) : null}
    </View>
  );
}

/** Whether the form that turns messages on asks for `field`. */
const isTurnOnField = (field: ListenerField): boolean => SET_FIELDS.listen.some((asked) => asked === field);

// ---- the form that turns messages on ------------------------------------------------------------------------------

/**
 * The form while something messages can't do without is missing: the address, the port, the secret and the service, and
 * one button that checks all four, saves them and turns messages on. What keeps it from that stands at its field from
 * the first press on, and what was typed stays.
 */
function SetUpForm({
  hostId,
  values,
  reads,
  working,
  locked,
  turnOn,
  openVault,
  theme,
}: {
  hostId: string;
  values: Settings;
  reads: MessagesReads;
  /** Its own write runs. */
  working: boolean;
  /** A write of the tab runs, or where the job is is not known. */
  locked: boolean;
  turnOn(form: TurnOnForm, sendSecret: () => Promise<string | null>): Promise<TurnOnRefusal | null | undefined>;
  openVault(): void;
  theme: PluginTheme;
}) {
  const F = MESSAGES_TEXTS.turnOn;
  // What was typed and chosen here, over what is saved; it stays while the tab is closed.
  const [entered, setEntered] = useState(() => typedOn(hostId));
  useEffect(() => keepTyped(hostId, entered), [hostId, entered]);
  const [asked, setAsked] = useState(false);
  const [refused, setRefused] = useState<TurnOnRefusal | null>(null);
  const edited = (field: TurnOnField) => setRefused((now) => (now?.field === field ? null : now));
  const secret = useSecretField(theme);
  const under = withOffer(values, offeredPort(hostId));
  const form: TurnOnForm = {
    listenAddress: shownText(entered.draft, under, "listenAddress"),
    listenPort: shownText(entered.draft, under, "listenPort"),
    secretTyped: secret.filled,
    messagesService: entered.service ?? values.messagesService,
  };
  const problems = asked ? turnOnProblems(form, reads) : {};
  /** What is wrong with `field`: what the form finds itself, else what the last press was refused for. */
  const said = (field: TurnOnField) => problems[field] ?? (refused?.field === field ? refused.said : null);
  // Neither is called missing before it was read.
  const reading = reads.token.state === "reading" || reads.services.state === "reading";
  const submit = () => {
    if (locked || reading) return;
    setAsked(true);
    setRefused(null);
    // What is wrong stands at its field at once; `turnOnMessages` writes nothing with it either.
    if (Object.keys(turnOnProblems(form, reads)).length > 0) return;
    void turnOn(form, secret.send).then((refusal) => {
      setRefused(refusal ?? null);
      // Saved now, also where the tab was left meanwhile.
      if (refusal === null) keepTyped(hostId, null);
    });
  };
  const typed = (field: (typeof SET_FIELDS.listen)[number]) => (
    <ValueRow
      key={field}
      label={MESSAGES_TEXTS.fields[field].label}
      hint={MESSAGES_TEXTS.fields[field].hint}
      problem={said(field)}
      theme={theme}
    >
      <TypedField
        field={field}
        text={form[field]}
        wrong={said(field) !== null}
        disabled={locked}
        onType={(text) => {
          setEntered((now) => ({ ...now, draft: withEdit(now.draft, under, field, text) }));
          edited(field);
        }}
        onSubmit={submit}
        theme={theme}
      />
    </ValueRow>
  );
  const noList = noServices(reads.services);
  const S = MESSAGES_TEXTS.service;
  return (
    <AttentionCard theme={theme} lines="strong">
      {/* What the tab is for: the first sentence of its first card, as a tab has no title of its own (L18). */}
      <Prose key="lead" lines={[MESSAGES_TEXTS.intro]} theme={theme} />
      {SET_FIELDS.listen.map(typed)}
      <ValueRow
        key="secret"
        label={MESSAGES_TEXTS.token.label}
        hint={
          secret.made
            ? MESSAGES_TEXTS.token.made
            : secretStored(reads.token)
              ? MESSAGES_TEXTS.token.keep
              : MESSAGES_TEXTS.token.hint
        }
        problem={said("secret")}
        theme={theme}
      >
        {secret.field({
          wrong: said("secret") !== null,
          disabled: locked,
          onEdit: () => edited("secret"),
          onSubmit: submit,
        })}
      </ValueRow>
      {noList === null ? (
        <SettingsSelect
          key="service"
          label={S.label}
          hint={rowHint(said("messagesService"), reads.services.state === "reading" ? SUMMARY_TEXTS.checking : S.hint)}
          error={said("messagesService")}
          value={form.messagesService ?? ""}
          options={serviceOptions(form.messagesService, reads.services)}
          disabled={locked || reads.services.state === "reading"}
          onValueChange={(name) => {
            setEntered((now) => ({ ...now, service: name === "" ? null : name }));
            edited("messagesService");
          }}
        />
      ) : (
        // Nothing to choose from: the row says why and leads to where it goes on.
        <SettingsRow
          key="service"
          label={S.label}
          hint={rowHint(said("messagesService"), noList)}
          error={said("messagesService")}
        >
          <Button label={CONNECTION_TEXTS.openIn("vault")} icon="ChevronRight" onPress={openVault} theme={theme} />
        </SettingsRow>
      )}
      <SettingsRow
        key="turn-on"
        label={turnOnLine(values, reads.status)}
        error={refused?.field === null ? refused.said : null}
      >
        <Button
          kind="main"
          label={F.button}
          work={{ word: F.working, now: working }}
          disabled={locked || reading}
          onPress={submit}
          theme={theme}
        />
      </SettingsRow>
    </AttentionCard>
  );
}

/** A row's quiet line, whose place what is wrong takes, so nothing moves. */
const rowHint = (problem: string | null, hint: string): string | undefined => (problem === null ? hint : undefined);

/** How wide a typed value is beside its name, at the Interface size's scale 1; on a phone it fills the line under it. */
const FIELD_WIDTH = 360;

/** A typed value in one of Paseo's rows: its name, one quiet line or what is wrong with it, and its field. */
function ValueRow({
  label,
  hint,
  problem,
  theme,
  children,
}: {
  label: string;
  hint: string;
  problem: string | null;
  theme: PluginTheme;
  children: ReactNode;
}) {
  return (
    <SettingsRow label={label} hint={rowHint(problem, hint)} error={problem}>
      <View style={{ width: grow(theme).px(FIELD_WIDTH), maxWidth: "100%" }}>{children}</View>
    </SettingsRow>
  );
}

/** The field of a typed value of the document: nothing corrects, capitalizes or fills in what is typed. */
function TypedField({
  field,
  text,
  wrong,
  disabled,
  onType,
  onSubmit,
  theme,
}: {
  field: ListenerField;
  text: string;
  wrong: boolean;
  disabled: boolean;
  onType(text: string): void;
  onSubmit(): void;
  theme: PluginTheme;
}) {
  const words = MESSAGES_TEXTS.fields[field];
  return (
    <Field
      theme={theme}
      accessibilityLabel={words.label}
      value={text}
      onChangeText={onType}
      onSubmitEditing={onSubmit}
      placeholder={words.placeholder}
      placeholderTextColor={quietTextColor(theme.colors)}
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="off"
      editable={!disabled}
      error={wrong}
    />
  );
}

/**
 * The secret, write-only: whether one is typed, the field that hides it, and the one call that sends it (`setTokenRpc`).
 * The typed secret is kept in a ref, out of React's state, and goes with the form or the dialog; it is never shown, put
 * into a text or read back. One made here (*Generate*) takes the field's place until it is cleared, and `SecretMaker`
 * alone shows it (`made`). `send` answers null once it is stored, else the server's sentence.
 */
function useSecretField(theme: PluginTheme): {
  filled: boolean;
  made: boolean;
  field(props: { wrong: boolean; disabled: boolean; onEdit(): void; onSubmit(): void }): ReactNode;
  send(): Promise<string | null>;
} {
  const setToken = useRpc(setTokenRpc);
  const typed = useRef("");
  const [filled, setFilled] = useState(false);
  const [made, setMade] = useState(false);
  // The field is back in the place of the secret that was cleared, and takes the focus the pressed button had.
  const [cleared, setCleared] = useState(false);
  return {
    filled,
    made,
    field: ({ wrong, disabled, onEdit, onSubmit }) => (
      <SecretMaker
        disabled={disabled}
        onMade={(text) => {
          typed.current = text;
          setFilled(true);
          setMade(true);
          onEdit();
        }}
        onClear={() => {
          typed.current = "";
          setFilled(false);
          setMade(false);
          setCleared(true);
          onEdit();
        }}
        theme={theme}
      >
        <Field
          theme={theme}
          accessibilityLabel={MESSAGES_TEXTS.token.label}
          secureTextEntry
          onChangeText={(text) => {
            typed.current = text;
            setFilled(text.trim() !== "");
            onEdit();
          }}
          onSubmitEditing={onSubmit}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          autoFocus={cleared}
          editable={!disabled}
          error={wrong}
        />
      </SecretMaker>
    ),
    send: () => {
      const token = typed.current;
      return whyNotStored(() => setToken({ token }));
    },
  };
}

/** The messages service's choices: Agent Vault's by name, the one chosen where the list lacks it, and none while none is. */
function serviceOptions(chosen: string | null, services: Known<readonly string[]>): { label: string; value: string }[] {
  const names = services.state === "read" ? services.value : [];
  const options = names.map((name) => ({ label: name, value: name }));
  if (chosen === null) return [{ label: MESSAGES_TEXTS.service.none, value: "" }, ...options];
  if (names.includes(chosen)) return options;
  // Gone from the list; while there is no list that can't be told.
  const label = services.state === "read" ? MESSAGES_TEXTS.service.notListed(chosen) : chosen;
  return [...options, { label, value: chosen }];
}

// ---- what Settings opens ------------------------------------------------------------------------------------------

/**
 * What the row Settings opens: the listener's state and its typed fields with one save line, the secret, the service and
 * the push language, which save right away, and at the end the whole job. Beside the form (`rest`) only what the form
 * does not ask for.
 */
function SettingsLines({
  values,
  reads,
  fields,
  draft,
  unsaved,
  onType,
  onSave,
  onDiscard,
  rest,
  writing,
  locked,
  failedAt,
  write,
  onSecret,
  turnJob,
  theme,
}: {
  values: Settings;
  reads: MessagesReads;
  /** The typed fields shown, what was typed into them, and which of them is not saved yet. */
  fields: readonly ListenerField[];
  draft: Draft;
  unsaved: readonly ListenerField[];
  onType(field: ListenerField, text: string): void;
  onSave(): void;
  onDiscard(): void;
  rest: boolean;
  /** Where the write that runs was asked for; null while none runs. */
  writing: Place | null;
  /** A write runs, or the document takes none where the job is. */
  locked: boolean;
  /** Why the last write asked for at `at` failed; null once another one runs. */
  failedAt(at: Place): string | null;
  write(at: Place, change: (doc: Settings) => MessagesChange): void;
  onSecret(): void;
  turnJob(action: JobAction): void;
  theme: PluginTheme;
}) {
  const T = MESSAGES_TEXTS;
  const phase = phaseView(values, reads.status);
  const secret = tokenView(reads.token, phase);
  const whole = wholeJobView(values, reads.status);
  const { listener, services } = reads;
  /** The quiet line of a row that saves right away: that it does while it does, else its own, and none beside an error. */
  const lineAt = (at: Place, line: string) => rowHint(failedAt(at), writing === at ? SAVE_TEXTS.saving : line);
  return (
    <Lines theme={theme}>
      {phase.locked === null ? null : <SettingsRow key="locked" label={phase.locked} />}
      {rest ? null : (
        <SettingsRow
          key="listener"
          label={T.settings.listener}
          hint={
            listener.state === "read"
              ? listenerLine(listener.value)
              : listener.state === "reading"
                ? SUMMARY_TEXTS.checking
                : T.settings.listenerUnread
          }
        />
      )}
      {fields.map((field) => {
        const text = shownText(draft, values, field);
        // A saved value is as the server took it; only what is typed is judged here.
        const problem = draft[field] === undefined ? null : problemOf(field, text);
        return (
          <ValueRow
            key={field}
            label={T.fields[field].label}
            hint={T.fields[field].hint}
            problem={problem}
            theme={theme}
          >
            <TypedField
              field={field}
              text={text}
              wrong={problem !== null}
              disabled={locked}
              onType={(next) => onType(field, next)}
              onSubmit={onSave}
              theme={theme}
            />
          </ValueRow>
        );
      })}
      {unsaved.length === 0 ? null : (
        <SaveLine
          key="save"
          unsaved={unsaved.map((field) => T.fields[field].label).join(", ")}
          saving={writing === "fields"}
          locked={locked}
          hint={failedAt("fields") ?? undefined}
          onSave={onSave}
          onDiscard={onDiscard}
          theme={theme}
        />
      )}
      {rest ? null : (
        <SettingsRow key="secret" label={T.token.label} hint={secret.line}>
          {secret.action === null ? null : (
            <Button
              size="small"
              label={secret.action}
              disabled={writing !== null || !secret.writable}
              onPress={onSecret}
              theme={theme}
            />
          )}
        </SettingsRow>
      )}
      {rest ? null : (
        <SettingsSelect
          key="service"
          label={T.service.label}
          hint={lineAt("service", noServices(services) ?? T.service.hintSaves)}
          error={failedAt("service")}
          value={values.messagesService ?? ""}
          options={serviceOptions(values.messagesService, services)}
          disabled={locked || services.state !== "read"}
          onValueChange={(name) => write("service", (doc) => setMessagesService(doc, name === "" ? null : name))}
        />
      )}
      <SettingsSelect<PushLanguage>
        key="language"
        label={T.language.label}
        hint={lineAt("language", T.language.hint)}
        error={failedAt("language")}
        value={values.pushLanguage}
        options={(["en", "de"] as const).map((language) => ({
          label: T.language.options[language],
          value: language,
        }))}
        disabled={locked}
        onValueChange={(language) => write("language", (doc) => setPushLanguage(doc, language))}
      />
      <SettingsRow
        key="whole"
        label={T.job.label}
        hint={rowHint(failedAt("whole"), whole.line)}
        error={failedAt("whole")}
      >
        <WholeJobButton
          action={whole.action}
          working={writing === "whole"}
          disabled={writing !== null}
          turnJob={turnJob}
          theme={theme}
        />
      </SettingsRow>
    </Lines>
  );
}

/** What turns the whole job on or off; nothing while where it is is not known. */
function WholeJobButton({
  action,
  working,
  disabled,
  turnJob,
  theme,
}: {
  action: JobAction | null;
  working: boolean;
  disabled: boolean;
  turnJob(action: JobAction): void;
  theme: PluginTheme;
}) {
  if (action === null) return null;
  return (
    <Button
      size="small"
      label={MESSAGES_TEXTS.job.actions[action]}
      work={{ word: SAVE_TEXTS.saving, now: working }}
      disabled={disabled}
      onPress={() => turnJob(action)}
      theme={theme}
    />
  );
}

/** The lines a row opens, each under the faint line of a More panel (L1, L7), which `Facts` draws also without a fact. */
function Lines({ theme, children }: { theme: PluginTheme; children: ReactNode }) {
  return (
    <RowMore actions={[]} theme={theme}>
      {Children.toArray(children).map((line, index) => (
        <View key={isValidElement(line) ? line.key : index}>
          <Facts facts={[]} theme={theme} />
          {line}
        </View>
      ))}
    </RowMore>
  );
}

// ---- the dialogs of the open points and of the secret --------------------------------------------------------------

/** What every dialog of the tab takes: whether another write of the tab runs, and how it closes, also while it writes. */
interface DialogProps {
  blocked: boolean;
  close(): void;
  theme: PluginTheme;
}

/** The dialog of the typed fields an open point asks for: the listen address and port, or the address for agents. */
function FieldsDialog({
  what,
  values,
  blocked,
  write,
  close,
  theme,
}: DialogProps & {
  what: keyof typeof SET_FIELDS;
  values: Settings;
  write(change: (doc: Settings) => MessagesChange): Answer;
}) {
  const [draft, setDraft] = useState<Draft>({});
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { busy, send } = useDialogWrite(close);
  const problems = asked ? setProblems(what, draft, values) : {};
  const press = () => {
    setAsked(true);
    if (Object.keys(setProblems(what, draft, values)).length > 0) return;
    send(async () => {
      const said = await write((doc) => {
        const { next, problem } = saveDraft(doc, draft, SET_FIELDS[what]);
        return { values: next, problem };
      });
      setError(said ?? null);
      return said === null;
    });
  };
  return (
    <Dialog title={MESSAGES_TEXTS.dialogs[what]} close={close}>
      {SET_FIELDS[what].map((field: ListenerField) => {
        const problem = problems[field] ?? null;
        const words = MESSAGES_TEXTS.fields[field];
        return (
          <View key={field} style={{ gap: SPACE.xs }}>
            <DialogText text={words.label} theme={theme} />
            <TypedField
              field={field}
              text={shownText(draft, values, field)}
              wrong={problem !== null}
              disabled={busy}
              onType={(text) => setDraft((now) => withEdit(now, values, field, text))}
              onSubmit={press}
              theme={theme}
            />
            <DialogText text={problem ?? words.hint} tone={problem === null ? "quiet" : "wrong"} theme={theme} />
          </View>
        );
      })}
      {error === null ? null : <DialogText text={error} tone="wrong" theme={theme} />}
      <DialogButtons
        confirm={SAVE_TEXTS.saveButton}
        work={{ word: SAVE_TEXTS.saving, now: busy }}
        disabled={blocked}
        onConfirm={press}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** The write-only dialog of the secret (`useSecretField`). */
function SecretDialog({
  replace,
  blocked,
  store,
  close,
  theme,
}: DialogProps & {
  /** One is stored already. */
  replace: boolean;
  store(send: () => Promise<string | null>): Answer;
}) {
  const K = MESSAGES_TEXTS.token.dialog;
  const [error, setError] = useState<string | null>(null);
  const { busy, send } = useDialogWrite(close);
  const secret = useSecretField(theme);
  const press = () => {
    if (!secret.filled) return setError(MESSAGES_TEXTS.turnOn.missing.secret);
    send(async () => {
      const said = await store(secret.send);
      setError(said ?? null);
      return said === null;
    });
  };
  return (
    <Dialog title={replace ? K.replace : K.set} close={close}>
      <DialogText text={secret.made ? MESSAGES_TEXTS.token.made : K.text} theme={theme} />
      {secret.field({ wrong: error !== null, disabled: busy, onEdit: () => setError(null), onSubmit: press })}
      {error === null ? null : <DialogText text={error} tone="wrong" theme={theme} />}
      <DialogButtons
        confirm={K.send}
        work={{ word: K.sending, now: busy }}
        disabled={blocked}
        onConfirm={press}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/** The dialog that chooses the messages service among Agent Vault's. */
function ServiceDialog({
  services,
  blocked,
  write,
  close,
  theme,
}: DialogProps & {
  services: Known<readonly string[]>;
  write(change: (doc: Settings) => MessagesChange): Answer;
}) {
  const K = MESSAGES_TEXTS.service.dialog;
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, send } = useDialogWrite(close);
  const press = () =>
    send(async () => {
      const said = await write((doc) => setMessagesService(doc, chosen));
      setError(said ?? null);
      return said === null;
    });
  return (
    <Dialog title={K.title} close={close}>
      <View accessibilityRole="radiogroup" style={{ gap: SPACE.xs }}>
        {(services.state === "read" ? services.value : []).map((name) => (
          <Choice
            key={name}
            label={name}
            chosen={chosen === name}
            disabled={busy}
            onChoose={() => setChosen(name)}
            theme={theme}
          />
        ))}
      </View>
      {error === null ? null : <DialogText text={error} tone="wrong" theme={theme} />}
      <DialogButtons
        confirm={K.choose}
        work={{ word: SAVE_TEXTS.saving, now: busy }}
        disabled={blocked || chosen === null}
        onConfirm={press}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
