import { useRef, useState, type ReactNode } from "react";
import { Switch, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Loading, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { setTokenRpc, takeoverImportRpc } from "../shared/switchboard/rpc";
import { setMessagesOn, setMessagesService, setPushLanguage, settingsDefinition, switchBack, switchTo, type MessagesChange, type PushLanguage, type Settings } from "../shared/switchboard/settings";
import { cardLineColor, strongerColors } from "./colors";
import { ConfirmModal } from "./confirm-modal";
import { CONNECTION_TEXTS } from "./connections-texts";
import { useDialogWrite } from "./dialog-write";
import { SETTINGS_TABS, useNav } from "./nav";
import { useMessagesReads } from "./sb-messages-reads";
import { phaseView, phaseWorded, writableDocument, type Known, type PhaseView } from "./sb-phase";
import { threadsCard, THREADS_TEXTS } from "./sb-threads-view";
import {
  advancedView,
  afterDiscard,
  afterSave,
  changedFields,
  importedInto,
  LISTENER_FIELDS,
  problemOf,
  saveDraft,
  savedText,
  shownText,
  withEdit,
  type Draft,
} from "./sb-messages-edits";
import {
  CHECK_JUMPS,
  CHECK_PILLS,
  CHECK_WORDS,
  checklist,
  MESSAGES_TEXTS,
  TAKEOVER_PILL_WORDS,
  takeoverConfirm,
  takeoverView,
  tokenView,
  type CheckItem,
  type CheckJump,
  type ListenerStatus,
  type TakeoverAction,
  type TakeoverView,
  type TokenStatus,
} from "./sb-messages-view";
import { useSettingsUpdater } from "./settings-store";
import { SETTINGS_TEXTS, updateChanged } from "./settings-update";
import { CARD_RADIUS } from "./shapes";
import { typeScale } from "./type-scale";
import { AttentionCard, Button, Facts, Notice, StateDot, StatusPill, usePhone, WordSlot, type Fact, type Tone } from "./visuals";

/*
 * The Messages tab: the takeover from Switchboard, the switch of messages between projects, what they need, a card
 * that counts the threads and opens the threads screen, and behind Advanced the global settings (the listener, the
 * service token, the messages service and the push language). What it shows comes from the view models
 * (`client/sb-messages-view.ts`, the card's `client/sb-threads-view.ts`); every change of the document is a function
 * applied to the messages document as saved by then, one write at a time, and every control that writes is locked
 * while one runs, and, but for the takeover, while Switchboard does the job. The token travels only in its own call, typed
 * into a field that hides it and kept out of React state; the tab never shows it.
 */

const TITLE_TEXT = SETTINGS_TABS.find((tab) => tab.id === "messages")!.title;

export function SbMessagesScreen(props: PluginSurfaceProps) {
  return <Messages key={props.host.id} {...props} />;
}

function Messages({ theme }: PluginSurfaceProps) {
  const settings = useSettings(settingsDefinition);
  const importSettings = useRpc(takeoverImportRpc);
  const toast = useToast();
  const nav = useNav();
  const [writing, setWriting] = useState(false);
  /** The takeover button whose question is open, while it is. */
  const [asking, setAsking] = useState<TakeoverAction | null>(null);
  const running = useRef(false);
  const values = settings.status === "ready" ? (settings.values ?? null) : null;
  const { reads, refresh, refreshStatus, refreshToken } = useMessagesReads(values, settings.status === "ready" ? (settings.revision ?? null) : null);
  // Every write goes to the document with the job set here where it is not set yet and the job is here (MT6).
  const update = useSettingsUpdater<Settings>(writableDocument(settings, reads.status));
  const scale = typeScale(theme.fontSize);
  const quiet = strongerColors(theme.colors).quietText;

  const header = (
    <View style={{ gap: 4, paddingHorizontal: 4 }}>
      <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: scale.title, lineHeight: scale.titleLine, fontWeight: "700" }}>
        {TITLE_TEXT}
      </Text>
      <Text style={{ color: quiet, fontSize: scale.base, lineHeight: scale.baseLine }}>{MESSAGES_TEXTS.intro}</Text>
    </View>
  );
  // While the document is loading or can't be read the tab draws no card, so an open question is dropped here too (as below).
  if (values === null && asking !== null) setAsking(null);
  if (settings.status === "loading") return <Loading />;
  if (values === null) {
    // A document whose read failed, or that does not fit, is only read again here: never reset from this tab.
    return (
      <View style={{ gap: 14, marginTop: 8, marginBottom: 24 }}>
        {header}
        <AttentionCard theme={theme} lines="strong" tone="warning">
          <Notice text={MESSAGES_TEXTS.unreadSettings} theme={theme} />
          <View style={{ flexDirection: "row", paddingHorizontal: 16, paddingBottom: 12 }}>
            <Button label={MESSAGES_TEXTS.reload} onPress={() => void settings.reload()} theme={theme} />
          </View>
        </AttentionCard>
      </View>
    );
  }

  /**
   * Runs one write at a time: every control that writes is locked meanwhile, and a write asked for while one runs is
   * not run (undefined). Every write of the document in this tab goes through it, Advanced's Save too.
   */
  async function one<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (running.current) return undefined;
    running.current = true;
    setWriting(true);
    try {
      return await work();
    } finally {
      running.current = false;
      setWriting(false);
    }
  }
  /**
   * A change that may be refused, written in turn: null once written, else the one sentence why not (a refusal because
   * the job is not here in the phase's words, `phaseWorded`); undefined while another write runs.
   */
  const writeInTurn = (change: (doc: Settings) => MessagesChange) => one(() => updateChanged(update, phaseWorded(change, reads.status), SETTINGS_TEXTS.notSaved));
  /** A change that may be refused; a refusal or a failed write is said in one toast. */
  const write = (change: (doc: Settings) => MessagesChange) =>
    void writeInTurn(change).then((said) => {
      if (said !== undefined && said !== null) toast.error(said);
    });
  /** A takeover's step: the copy, then its write; or a switch. The status is read again after it. */
  const act = (action: TakeoverAction) =>
    void one(async () => {
      try {
        if (action === "take-over" || action === "copy-again") {
          const answer = await importSettings({});
          // A switch saved since the import answered keeps the document as it is: then only the keys were taken over, and the toast says so.
          const said = await updateChanged(update, (doc) => importedInto(doc, answer.values), SETTINGS_TEXTS.notSaved);
          if (said === null) toast.show(MESSAGES_TEXTS.takeover.copiedToast, { variant: "success" });
          else toast.error(said);
        } else if (!(await update(action === "switch" || action === "turn-on" ? switchTo : switchBack))) toast.error(SETTINGS_TEXTS.notSaved);
      } catch (error) {
        // The import's refusal is one sentence of the server's, never a value of Switchboard's files.
        toast.error(error instanceof Error ? error.message : SETTINGS_TEXTS.notSaved);
      } finally {
        refreshStatus();
      }
    });

  const phase = phaseView(values, reads.status);
  const takeover = takeoverView(values, reads.status, Date.now());
  /** A takeover button runs at once, or first asks where the view model says it does. */
  const press = (action: TakeoverAction) => (takeoverConfirm(action, takeover.phase) === null ? act(action) : setAsking(action));
  // The question stands only while the card still offers the button and the phase still asks it; else it is dropped,
  // so it never comes back by itself once the phase asks again.
  const question = asking !== null && takeover.actions.includes(asking) ? takeoverConfirm(asking, takeover.phase) : null;
  if (asking !== null && question === null) setAsking(null);
  const items = checklist(values, reads);
  const locked = writing || !phase.settingsWritable;

  return (
    <View style={{ gap: 14, marginTop: 8, marginBottom: 24 }}>
      {header}
      <TakeoverCard view={takeover} busy={writing} onAction={press} theme={theme} />
      {asking !== null && question !== null ? <ConfirmModal words={question} theme={theme} close={() => setAsking(null)} onConfirm={() => act(asking)} /> : null}
      {takeover.note !== null ? (
        <AttentionCard theme={theme} lines="strong" tone="warning">
          <Notice text={takeover.note} theme={theme} />
        </AttentionCard>
      ) : null}
      <AttentionCard theme={theme} lines="strong" tone="neutral">
        <LineRow
          label={MESSAGES_TEXTS.switch.label}
          hint={phase.locked ?? (values.stage2Enabled ? MESSAGES_TEXTS.switch.on : MESSAGES_TEXTS.switch.off)}
          theme={theme}
          end={
            <Switch
              value={values.stage2Enabled}
              disabled={locked}
              accessibilityLabel={MESSAGES_TEXTS.switch.label}
              trackColor={{ true: theme.colors.accent }}
              onValueChange={(on) => write((doc) => setMessagesOn(doc, on))}
            />
          }
        />
      </AttentionCard>
      <SettingsSection title={MESSAGES_TEXTS.checklistTitle}>
        <AttentionCard theme={theme} lines="strong" tone="neutral">
          {items.map((item) => (
            <CheckLine key={item.step} item={item} theme={theme} onJump={nav.openTab} />
          ))}
        </AttentionCard>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingTop: 4 }}>
          <Button kind="plain" label={MESSAGES_TEXTS.checkAgain} onPress={refresh} theme={theme} />
        </View>
      </SettingsSection>
      <AttentionCard theme={theme} lines="strong" tone="neutral">
        <LineRow
          label={THREADS_TEXTS.card.title}
          hint={threadsCard(reads.threads)}
          theme={theme}
          end={<Button kind="plain" label={THREADS_TEXTS.card.open} icon="ChevronRight" onPress={nav.openThreads} theme={theme} />}
        />
      </AttentionCard>
      <Advanced
        values={values}
        phase={phase}
        listener={reads.listener}
        token={reads.token}
        services={reads.services}
        locked={locked}
        writing={writing}
        writeInTurn={writeInTurn}
        write={write}
        refreshToken={refreshToken}
        theme={theme}
      />
    </View>
  );
}

/**
 * A row of the tab: its label and hint; at the right its pill, in a slot as wide as the widest of `words`, and what
 * follows it. On a phone (L5) the text across the width, then one line with the pill at the left and the rest at the
 * right; no pill stands at the right end there.
 */
function LineRow({
  label,
  hint,
  pill,
  words = [],
  end,
  theme,
  leading,
}: {
  label: string;
  hint: string | null;
  pill?: { tone: Tone; word: string } | null;
  words?: readonly string[];
  end?: ReactNode;
  theme: PluginTheme;
  /** Before the label, such as a spinner. */
  leading?: ReactNode;
}) {
  const phone = usePhone();
  const scale = typeScale(theme.fontSize);
  const quiet = strongerColors(theme.colors).quietText;
  const sizers = words.map((word) => <StatusPill key={word} tone="muted" label={word} theme={theme} />);
  const shown = pill === undefined || pill === null ? null : <StatusPill tone={pill.tone} label={pill.word} theme={theme} />;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 10, paddingHorizontal: 16, paddingVertical: 12, minHeight: 56 }}>
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: phone ? "100%" : scale.px(200), gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {leading}
          <Text style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: scale.base, lineHeight: scale.baseLine, fontWeight: "600" }}>{label}</Text>
        </View>
        {hint !== null && hint !== "" ? <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{hint}</Text> : null}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", columnGap: 8, rowGap: 8, marginLeft: "auto", ...(phone ? { width: "100%" } : {}) }}>
        {words.length > 0 ? (
          <View style={phone ? { marginRight: "auto" } : {}}>
            <WordSlot sizers={sizers} shown={shown} align={phone ? "flex-start" : "flex-end"} />
          </View>
        ) : null}
        {end}
      </View>
    </View>
  );
}

/** The three steps of the move, the one under way in the text colour, those done with a check. */
function Steps({ steps, theme }: { steps: NonNullable<TakeoverView["steps"]>; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  const quiet = strongerColors(theme.colors).quietText;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14, rowGap: 6, paddingHorizontal: 16, paddingTop: 12 }}>
      {steps.map((step) => (
        <View key={step.label} accessible accessibilityLabel={step.spoken} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon
            name={step.state === "done" ? "CircleCheck" : step.state === "now" ? "CircleDot" : "Circle"}
            size={scale.base}
            color={step.state === "done" ? theme.colors.statusSuccess : step.state === "now" ? theme.colors.foreground : quiet}
          />
          <Text style={{ color: step.state === "now" ? theme.colors.foreground : quiet, fontSize: scale.small, lineHeight: scale.smallLine, fontWeight: step.state === "now" ? "600" : "400" }}>
            {step.label}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** What was copied, as small fact tiles: a number (or a word) and what it counts. */
function FactTiles({ facts, theme }: { facts: NonNullable<TakeoverView["facts"]>; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  const quiet = strongerColors(theme.colors).quietText;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 16, paddingBottom: 14 }}>
      {facts.map((fact) => (
        <View
          key={fact.label}
          accessible
          accessibilityLabel={`${fact.value} ${fact.label}`}
          style={{ flexGrow: 1, flexBasis: scale.px(120), gap: 2, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: cardLineColor(theme.colors, "strong"), borderRadius: CARD_RADIUS }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: scale.base, lineHeight: scale.baseLine, fontWeight: "600" }}>{fact.value}</Text>
          <Text style={{ color: quiet, fontSize: scale.small, lineHeight: scale.smallLine }}>{fact.label}</Text>
        </View>
      ))}
    </View>
  );
}

/**
 * The takeover card: the steps while the move is under way, the phase in one title and hint, its buttons (the last the
 * main one) as the status RPC answers; once the job is here the pill (Working, or the muted Off while messages are
 * off) and More with the way back.
 */
function TakeoverCard({ view, busy, onAction, theme }: { view: TakeoverView; busy: boolean; onAction(action: TakeoverAction): void; theme: PluginTheme }) {
  const [open, setOpen] = useState(false);
  const actions = view.actions.map((action, index) => (
    <Button
      key={action}
      kind={index === view.actions.length - 1 ? "primary" : "default"}
      label={MESSAGES_TEXTS.takeover.actions[action]}
      disabled={busy}
      onPress={() => onAction(action)}
      theme={theme}
    />
  ));
  const more = view.more;
  const toggle =
    more === null ? null : (
      <Button
        kind="plain"
        label={open ? MESSAGES_TEXTS.less : MESSAGES_TEXTS.more}
        icon={open ? "ChevronUp" : "ChevronDown"}
        expanded={open}
        onPress={() => setOpen(!open)}
        theme={theme}
      />
    );
  const facts: Fact[] =
    more === null
      ? []
      : [
          ...(more.copiedAt === null ? [] : [{ label: MESSAGES_TEXTS.takeover.more.copiedAt, value: more.copiedAt }]),
          {
            label: more.label,
            value: more.value,
            action: <Button label={MESSAGES_TEXTS.takeover.actions[more.action]} disabled={busy} onPress={() => onAction(more.action)} theme={theme} />,
          },
        ];
  return (
    <AttentionCard theme={theme} lines="strong" tone="neutral">
      <View>
        {view.steps !== null ? <Steps steps={view.steps} theme={theme} /> : null}
        <LineRow
          label={view.title}
          hint={view.hint}
          pill={view.pill}
          words={view.pill === null ? [] : TAKEOVER_PILL_WORDS}
          leading={view.busy ? <StateDot dot="busy" theme={theme} /> : null}
          end={
            <>
              {actions}
              {toggle}
            </>
          }
          theme={theme}
        />
        {view.facts !== null ? <FactTiles facts={view.facts} theme={theme} /> : null}
        {open && more !== null ? (
          <View style={{ paddingBottom: 2 }}>
            <Facts facts={facts} lines="strong" theme={theme} />
          </View>
        ) : null}
      </View>
    </AttentionCard>
  );
}

/** One item of the checklist: its label and what to do; at the right its pill and, in a slot every row keeps, its jump. */
function CheckLine({ item, theme, onJump }: { item: CheckItem; theme: PluginTheme; onJump(tab: CheckJump): void }) {
  const sizers = CHECK_JUMPS.map((tab) => (
    <Button key={tab} kind="plain" disabled label={CONNECTION_TEXTS.openIn(tab)} icon="ChevronRight" onPress={() => undefined} theme={theme} />
  ));
  const target = item.jump;
  const jump = target === null ? null : <Button kind="plain" label={CONNECTION_TEXTS.openIn(target)} icon="ChevronRight" onPress={() => onJump(target)} theme={theme} />;
  return (
    <LineRow
      label={item.label}
      hint={item.hint}
      pill={CHECK_PILLS[item.state]}
      words={CHECK_WORDS}
      end={<WordSlot sizers={sizers} shown={jump} align="flex-end" />}
      theme={theme}
    />
  );
}

/** What Advanced needs from the tab. */
interface AdvancedProps {
  values: Settings;
  /** What the phase allows and says (`phaseView`): the sentence above locked controls, and the token form's lock. */
  phase: PhaseView;
  listener: Known<ListenerStatus>;
  token: Known<TokenStatus>;
  services: Known<readonly string[]>;
  /** A write runs, or the document's controls can't be used in this phase. */
  locked: boolean;
  /** A write of the tab runs. */
  writing: boolean;
  /** The tab's one write at a time: null once written, the sentence why not, or undefined while another write runs. */
  writeInTurn(change: (doc: Settings) => MessagesChange): Promise<string | null | undefined>;
  write(change: (doc: Settings) => MessagesChange): void;
  refreshToken(): void;
  theme: PluginTheme;
}

/**
 * Advanced: the listener's typed fields with their own Save and Discard, the listener's state, the service token and
 * the two choices that save right away. It folds only with nothing unsaved (`advancedView`).
 */
function Advanced({ values, phase, listener, token, services, locked, writing, writeInTurn, write, refreshToken, theme }: AdvancedProps) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>({});
  const [discarded, setDiscarded] = useState(0);
  const [tokenTyped, setTokenTyped] = useState(false);
  const changed = changedFields(draft, values);
  const view = advancedView({ open, changed, tokenTyped });
  const saveFields = async () => {
    let result: ReturnType<typeof saveDraft> | null = null;
    const said = await writeInTurn((doc) => {
      result = saveDraft(doc, draft, LISTENER_FIELDS);
      return { values: result.next, problem: result.problem };
    });
    // Another write of the tab ran: nothing was written, the typed values stay.
    if (said === undefined) return;
    const done = result as ReturnType<typeof saveDraft> | null;
    if (said !== null || done === null) {
      toast.error(said ?? SETTINGS_TEXTS.notSaved);
      return;
    }
    setDraft(afterSave(draft, done.saved));
    if (done.refused.length > 0) toast.error(MESSAGES_TEXTS.savedRefused(done.refused.map((field) => MESSAGES_TEXTS.fields[field].label).join(", ")));
  };
  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <Button
          kind="plain"
          label={open ? MESSAGES_TEXTS.less : MESSAGES_TEXTS.advanced}
          icon={open ? "ChevronUp" : "ChevronDown"}
          expanded={open}
          disabled={!view.canClose}
          onPress={() => setOpen(!open)}
          theme={theme}
        />
        {view.hint !== null ? <Text style={{ color: strongerColors(theme.colors).quietText, fontSize: typeScale(theme.fontSize).small }}>{view.hint}</Text> : null}
      </View>
      {open ? (
        <>
          {phase.locked !== null ? (
            <AttentionCard theme={theme} lines="strong" tone="neutral">
              <SettingsRow label={phase.locked} />
            </AttentionCard>
          ) : null}
          <SettingsSection title={MESSAGES_TEXTS.listenerTitle}>
            <AttentionCard theme={theme} lines="strong" tone="neutral">
              <SettingsRow
                label={MESSAGES_TEXTS.listenerStatus}
                hint={listener.state === "read" ? listener.value.text : listener.state === "reading" ? MESSAGES_TEXTS.tile.checking : MESSAGES_TEXTS.listenerUnread}
              />
              {LISTENER_FIELDS.map((field) => {
                const text = shownText(draft, values, field);
                const words = MESSAGES_TEXTS.fields[field];
                return (
                  <SettingsInput
                    key={`${field}:${savedText(values, field)}:${discarded}`}
                    label={words.label}
                    hint={words.hint === "" ? undefined : words.hint}
                    placeholder={words.placeholder}
                    initialValue={text}
                    error={draft[field] === undefined ? null : problemOf(field, text)}
                    disabled={locked}
                    onChangeText={(typed) => setDraft((current) => withEdit(current, values, field, typed))}
                  />
                );
              })}
            </AttentionCard>
            {changed.length > 0 ? (
              <AttentionCard theme={theme} lines="strong" tone="danger">
                <LineRow
                  label={MESSAGES_TEXTS.notSaved}
                  hint={changed.map((field) => MESSAGES_TEXTS.fields[field].label).join(", ")}
                  end={<Button label={MESSAGES_TEXTS.saveLabel} disabled={locked} onPress={() => void saveFields()} theme={theme} />}
                  theme={theme}
                />
                <LineRow
                  label={MESSAGES_TEXTS.goBack}
                  hint={null}
                  end={
                    <Button
                      label={MESSAGES_TEXTS.discard}
                      disabled={writing}
                      onPress={() => {
                        setDraft(afterDiscard(draft, LISTENER_FIELDS));
                        setDiscarded((n) => n + 1);
                      }}
                      theme={theme}
                    />
                  }
                  theme={theme}
                />
              </AttentionCard>
            ) : null}
          </SettingsSection>
          <SettingsSection title={MESSAGES_TEXTS.secretTitle}>
            <TokenCard status={token} phase={phase} writing={writing} onTyped={setTokenTyped} onStored={refreshToken} theme={theme} />
          </SettingsSection>
          <SettingsSection title={MESSAGES_TEXTS.serviceTitle}>
            <AttentionCard theme={theme} lines="strong" tone="neutral">
              <SettingsSelect
                label={MESSAGES_TEXTS.service.label}
                hint={MESSAGES_TEXTS.service.hint}
                value={values.messagesService ?? ""}
                options={serviceOptions(values.messagesService, services)}
                disabled={locked}
                onValueChange={(name) => write((doc) => setMessagesService(doc, name === "" ? null : name))}
              />
              <SettingsSelect<PushLanguage>
                label={MESSAGES_TEXTS.language.label}
                hint={MESSAGES_TEXTS.language.hint}
                value={values.pushLanguage}
                options={(["en", "de"] as const).map((language) => ({ label: MESSAGES_TEXTS.language.options[language], value: language }))}
                disabled={locked}
                onValueChange={(language) => write((doc) => setPushLanguage(doc, language))}
              />
            </AttentionCard>
          </SettingsSection>
        </>
      ) : null}
    </View>
  );
}

/** The messages service's choices: none, then Agent Vault's services by name, and the one chosen when the list lacks it. */
function serviceOptions(chosen: string | null, services: Known<readonly string[]>): { label: string; value: string }[] {
  const names = services.state === "read" ? [...services.value] : [];
  const options = [{ label: MESSAGES_TEXTS.service.none, value: "" }, ...names.map((name) => ({ label: name, value: name }))];
  if (chosen !== null && !names.includes(chosen)) options.push({ label: MESSAGES_TEXTS.service.notListed(chosen), value: chosen });
  return options;
}

/**
 * The service token: only whether one is stored, and a form that sends a new one. The typed token is kept in a ref, out
 * of React state, sent once in its own call (`setTokenRpc`) and dropped right after; the field hides it, and it is
 * never shown, put into a toast or read back. The form closes only once the token was stored (`useDialogWrite`).
 */
function TokenCard({
  status,
  phase,
  writing,
  onTyped,
  onStored,
  theme,
}: {
  status: Known<TokenStatus>;
  phase: PhaseView;
  writing: boolean;
  onTyped(typed: boolean): void;
  onStored(): void;
  theme: PluginTheme;
}) {
  const setToken = useRpc(setTokenRpc);
  const toast = useToast();
  const [formOpen, setFormOpen] = useState(false);
  const typed = useRef("");
  const close = () => {
    typed.current = "";
    onTyped(false);
    setFormOpen(false);
  };
  const dialog = useDialogWrite(close);
  const view = tokenView(status, phase);
  // Locked while a write of the tab runs, and wherever the server would refuse the token (`tokenWritable`).
  const locked = writing || !view.writable;
  const K = MESSAGES_TEXTS.token;
  const store = () =>
    dialog.send(
      async () => {
        const token = typed.current;
        if (token.trim() === "") return false;
        try {
          await setToken({ token });
          return true;
        } catch (error) {
          // The server's sentence, which never holds the token.
          toast.error(error instanceof Error ? error.message : K.notStored);
          return false;
        }
      },
      {
        then: () => {
          toast.show(K.stored, { variant: "success" });
          onStored();
        },
      },
    );
  return (
    <AttentionCard theme={theme} lines="strong" tone="neutral">
      <LineRow
        label={K.label}
        hint={view.note ?? K.hint}
        pill={view.pill}
        words={[K.words.set, K.words.unset]}
        end={view.action !== null && !formOpen ? <Button label={view.action} disabled={locked} onPress={() => setFormOpen(true)} theme={theme} /> : null}
        theme={theme}
      />
      {formOpen ? (
        <View>
          <SettingsInput
            label={K.input}
            hint={K.sendHint}
            secureTextEntry
            disabled={dialog.busy || locked}
            onChangeText={(text) => {
              typed.current = text;
              onTyped(text.trim() !== "");
            }}
          />
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
            <Button label={K.cancel} disabled={dialog.busy} onPress={close} theme={theme} />
            <Button kind="primary" label={K.send} disabled={dialog.busy || locked} onPress={store} theme={theme} />
          </View>
        </View>
      ) : null}
    </AttentionCard>
  );
}
