import { useEffect, useRef, useState, type ReactNode } from "react";
import type { View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { claudeSettingsDefinition, type ClaudeSettings } from "../shared/claude-settings";
import { statusRpc, type ProjectStatus } from "../shared/rpc";
import {
  settingsDefinition as messagesDefinition,
  type Settings as MessagesSettings,
} from "../shared/switchboard/settings";
import { assignedServices, type Changed, type Settings } from "../shared/settings";
import { useAssigned } from "./assigned-services";
import { projectWrite, useProjectWriting } from "./box-kept";
import { useOpenedRow } from "./box-programs-read";
import { boxListState } from "./box-state";
import { useBoxWork, type BoxWork } from "./box-work";
import { BOX_TEXTS } from "./boxes-texts";
import { gatewaySet } from "./claude-account";
import { claudeProjectView, type BoxRow, type ClaudeProjectView, type RowButton, type TabProject } from "./boxes-view";
import { useClaudeStatus } from "./claude-status";
import { projectRows } from "./claude-view";
import type { CardLines } from "./colors";
import { listedServices } from "./connection-state";
import { CONNECTION_TEXTS } from "./connections-texts";
import { useCopy } from "./copy";
import { statusKey } from "./keys";
import { loaded } from "./known";
import { List, RowMore, type ListRow, type RowAction, type RowLead } from "./list";
import { OrderDialog } from "./order-dialog";
import { ProjectAccount, ProjectOrder, useWayBack } from "./project-account";
import { ProjectLeft, useProjectMessages, type MessagesDocuments } from "./project-messages";
import { ProjectServicesEditor } from "./project-services";
import {
  accountSays,
  boxNote,
  boxSays,
  boxShares,
  moreSays,
  noticesOf,
  servicesSay,
  type BoxShare,
  type SheetPart,
} from "./project-sheet-view";
import { useServices } from "./services";
import { useRowPresses, useSessionInUse } from "./session-in-use";
import { useSettingsUpdater, useVaultSettings } from "./settings-store";
import { useSignIn } from "./sign-in";
import type { SignInCommand, SignInStep } from "./sign-in-view";
import { SETTINGS_TEXTS, updateChanged } from "./settings-update";
import { AccountPiece, Dialog, DialogDone, DialogPage, Facts, Meter, Notice, ProjectMark, type Fact } from "./visuals";
import { asWritten } from "./ui-texts";
import { Words } from "./words";

/*
 * The one sheet of a project: its box, its Claude account, its services, whom its agents may message and the schedules
 * they may set up, a row each, opened from the Boxes, Agent Vault and Claude accounts tabs and the Connections page at
 * the row that belongs there. It saves each change right away, so it only ends with
 * *Done*, which always works: every write lives outside of what the sheet draws and goes on once it is closed.
 */

/** Which project's sheet a tab has open and which of its rows are, and the rows of the tab it goes back to. */
export interface SheetState {
  at: { id: string; open: ReadonlySet<SheetPart>; left?: true } | null;
  open(id: string, part: SheetPart): void;
  /** Opens what is left of a project Paseo no longer lists, with *Remove Its Settings*; its sheet, should it be listed again. */
  openLeft(id: string): void;
  toggle(part: SheetPart): void;
  /** Closes it; the keyboard's focus goes back to the row it was opened from. */
  close(): void;
  /** What a row of the tab gives as its `press`, so the focus finds it again. */
  pressOf(id: string): (row: View | null) => void;
}

export function useProjectSheet(): SheetState {
  const [at, setAt] = useState<SheetState["at"]>(null);
  const rows = useRef(new Map<string, View>());
  return {
    at,
    open: (id, part) => setAt({ id, open: new Set([part]) }),
    openLeft: (id) => setAt({ id, open: new Set(["messages"]), left: true }),
    toggle: (part) =>
      setAt((now) => {
        if (now === null) return null;
        const open = new Set(now.open);
        if (!open.delete(part)) open.add(part);
        return { ...now, open };
      }),
    close: () => {
      const id = at?.id;
      setAt(null);
      // Once the dialog is gone, which holds the focus until then.
      if (id !== undefined) setTimeout(() => rows.current.get(id)?.focus(), 0);
    },
    pressOf: (id) => (row) => {
      if (row === null) rows.current.delete(id);
      else rows.current.set(id, row);
    },
  };
}

interface SheetProps {
  hostId: string;
  sheet: SheetState;
  work: BoxWork;
  /** The card line of the tab that opened it (L7). */
  lines: CardLines;
  theme: PluginTheme;
}

/**
 * The sheet for a tab that shows no boxes itself: what it needs of them is read from the first time it opens, and its
 * dialogs are drawn here.
 */
export function ProjectSheetHere(props: Omit<SheetProps, "work">) {
  const used = useRef(false);
  used.current ||= props.sheet.at !== null;
  return used.current ? <WithBoxes {...props} /> : null;
}

function WithBoxes(props: Omit<SheetProps, "work">) {
  const work = useBoxWork(props);
  return (
    <>
      <ProjectSheet work={work} {...props} />
      {work.dialogs}
    </>
  );
}

/**
 * Stays in its tab while the sheet is closed: it holds the updaters, so a write under way ends as it should
 * (`useSettingsUpdater`), and says at the project's row in Boxes when it failed (`projectWrite`).
 */
export function ProjectSheet({ hostId, sheet, work, lines, theme }: SheetProps) {
  const vault = useVaultSettings();
  const updateVault = useSettingsUpdater<Settings>(vault);
  const claude = useSettings(claudeSettingsDefinition);
  const updateClaude = useSettingsUpdater<ClaudeSettings>(claude);
  const messages = useSettings(messagesDefinition);
  const updateMessages = useSettingsUpdater<MessagesSettings>(messages);
  const documents: MessagesDocuments = {
    messages: loaded(messages),
    revision: messages.status === "ready" ? (messages.revision ?? null) : null,
    vault: loaded(vault),
    updates: { messages: updateMessages, vault: updateVault },
  };
  const toast = useToast();
  const [ordering, setOrdering] = useState<TabProject | null>(null);
  const { at, close } = sheet;
  const project = at === null ? undefined : work.projects.find(({ id }) => id === at.id);
  const left = at !== null && project === undefined && at.left === true;
  const gone = at !== null && project === undefined && !left;
  // The project went away: there is nothing to show of it, and nothing went wrong.
  useEffect(() => {
    if (gone) close();
  }, [gone]);

  const saveAccount =
    (projectId: string) =>
    async (change: (values: ClaudeSettings) => Changed<ClaudeSettings>): Promise<boolean> => {
      const said = await projectWrite(hostId, "account", projectId, () =>
        updateChanged(updateClaude, change, SETTINGS_TEXTS.notSaved),
      );
      if (said !== null) toast.error(said);
      return said === null;
    };

  const accounts = claude.status === "ready" ? (claude.values ?? null) : null;
  // Drawn only while the accounts are readable; else it is dropped, so the sheet never waits for a dialog that isn't there.
  const orderShown = ordering !== null && accounts !== null;
  const dropped = ordering !== null && !orderShown;
  useEffect(() => {
    if (dropped) setOrdering(null);
  }, [dropped]);
  return (
    <>
      {at !== null && project !== undefined ? (
        // One dialog at a time: while one of the box's is open the sheet waits behind it, its rows as they are.
        <Sheet
          key={project.id}
          open={!work.asking && !orderShown}
          hostId={hostId}
          project={project}
          sheet={sheet}
          parts={at.open}
          work={work}
          vault={vault.status === "ready" ? ((vault.values as Settings | undefined) ?? null) : null}
          updateVault={updateVault}
          documents={documents}
          accounts={accounts}
          accountsLoading={claude.status === "loading"}
          saveAccount={saveAccount(project.id)}
          order={() => setOrdering(project)}
          lines={lines}
          theme={theme}
        />
      ) : null}
      {left ? (
        <ProjectLeft
          key={at.id}
          hostId={hostId}
          projectId={at.id}
          projects={work.projects}
          refs={work.refs}
          pace={work.pace}
          {...documents}
          lines={lines}
          close={close}
          theme={theme}
        />
      ) : null}
      {orderShown ? (
        <OrderDialog
          project={ordering}
          values={accounts}
          saveChanged={saveAccount(ordering.id)}
          close={() => setOrdering(null)}
          theme={theme}
        />
      ) : null}
    </>
  );
}

/** What a project's agents run with, read only while its sheet is open. */
function Sheet({
  open,
  hostId,
  project,
  sheet,
  parts,
  work,
  vault,
  updateVault,
  documents,
  accounts,
  accountsLoading,
  saveAccount,
  order,
  lines,
  theme,
}: {
  open: boolean;
  hostId: string;
  project: TabProject;
  sheet: SheetState;
  parts: ReadonlySet<SheetPart>;
  work: BoxWork;
  vault: Settings | null;
  updateVault(change: (values: Settings) => Settings): Promise<boolean>;
  documents: MessagesDocuments;
  /** Null while they load (`accountsLoading`) or can't be read. */
  accounts: ClaudeSettings | null;
  accountsLoading: boolean;
  saveAccount(change: (values: ClaudeSettings) => Changed<ClaudeSettings>): Promise<boolean>;
  order(): void;
  lines: CardLines;
  theme: PluginTheme;
}) {
  const { id, title } = project;
  const row = work.view.projects.find(({ projectId }) => projectId === id)!;
  const { status, working } = useProjectStatus(id, row.line.state?.word ?? null);
  const savingAccount = useProjectWriting(hostId, "account", id);
  const savingServices = useProjectWriting(hostId, "services", id);
  const presses = useRowPresses(id, RENEW_FAILED);
  const off = savingServices || presses.busy;
  const session = useSessionInUse({ projectId: id, status, disabled: off, press: presses.press });
  const usage = useClaudeStatus().data ?? null;
  const wayBack = useWayBack();
  const now = usage?.now ?? Date.now();
  const listed = listedServices(useServices());
  const services = listed.state === "read" ? listed.value : [];
  const entries = vault === null ? [] : assignedServices(vault, id);
  const { view } = useAssigned(services, entries);

  const { messages, schedules, question } = useProjectMessages({
    hostId,
    projectId: id,
    projects: work.projects,
    refs: work.refs,
    pace: work.pace,
    ...documents,
    shown: { messages: parts.has("messages"), schedules: parts.has("schedules") },
    lines,
    close: sheet.close,
    theme,
  });

  // Not read yet is not "can't be read" (N5).
  const unread = documents.vault.state === "reading" ? BOX_TEXTS.checking : SETTINGS_UNREAD;
  const { box, more } = boxShares(row);
  const account = claudeProjectView(accounts, usage, id, now);
  const home = accounts === null ? null : (projectRows(accounts, usage, [project], now).own[0] ?? null);

  /** A press that leads to another screen leaves the sheet behind. */
  const actionOf = (button: RowButton): RowAction => {
    const action = work.actionOf(button);
    const leaves = button.act?.kind === "files" || button.act?.kind === "snapshots";
    return leaves ? { ...action, onPress: () => (sheet.close(), action.onPress()) } : action;
  };
  const share = ({ facts, buttons }: BoxShare, note: string | null = null) => (
    <RowMore notes={note === null ? [] : [note]} actions={buttons.map(actionOf)} theme={theme}>
      {facts.length > 0 ? <Facts facts={facts} theme={theme} /> : null}
    </RowMore>
  );
  const note = boxNote(box.buttons, working);
  // Not known while the accounts load; ones that can't be read say of no gateway, so Claude is named.
  const gateway = accountsLoading ? null : accounts !== null && account?.kind === "account" && gatewaySet(accounts);
  const { step, putAway } = useSignIn(hostId, id, { there: row.there, open: parts.has("signIn"), gateway });
  // A box made while the sheet stands is what the step is about: it opens by itself, once.
  const made = useRef(false);
  if (!row.there && boxListState(work.last) === "read") made.current = true;
  useEffect(() => {
    if (step === null || !made.current) return;
    made.current = false;
    if (!parts.has("signIn")) sheet.toggle("signIn");
  }, [step === null]);
  const part = (
    key: SheetPart,
    lead: RowLead,
    rest: Pick<ListRow, "title" | "line" | "pill" | "action">,
    /** Null while there is nothing to open: the row then has no chevron (L26). */
    opens: ReactNode | null,
  ): ListRow => ({
    key,
    lead,
    ...rest,
    notes: work.notesOf(noticesOf(row.notices, key)),
    ...(opens === null
      ? {}
      : { more: opens, opened: { open: parts.has(key), held: false, onToggle: () => sheet.toggle(key) } }),
  });
  // In the order of `SHEET_PARTS`; a part more is one more entry.
  const rows: (ListRow | null)[] = [
    part(
      "box",
      { icon: "Box" },
      {
        title: "Box",
        line: boxSays(row.line, working),
        action: row.button === null ? null : actionOf(row.button),
      },
      box.facts.length + box.buttons.length === 0 && note === null ? null : (
        <BoxOpened row={{ ...row, ...box }}>{(served) => share(served, note)}</BoxOpened>
      ),
    ),
    step === null
      ? null
      : part(
          "signIn",
          { icon: "LogIn" },
          { title: BOX_TEXTS.signIn.title, line: { text: step.text } },
          <SignInOpened step={step} putAway={putAway} theme={theme} />,
        ),
    account === null || accounts === null
      ? null
      : part(
          "account",
          account.kind === "account" ? { account: account.mark } : { icon: "Users" },
          {
            title: BOX_TEXTS.facts.claude,
            line: accountSays(account),
            pill: account.kind === "account" ? account.pill : null,
            action: home === null ? null : wayBack(id, home),
          },
          <>
            <RowMore notes={[ACCOUNT_NOTE]} actions={[]} theme={theme} />
            <ProjectAccount
              id={id}
              label="Account"
              values={accounts}
              saveChanged={saveAccount}
              saving={savingAccount}
            />
            {account.kind === "account" ? (
              <>
                {/* Whose limits follow. */}
                <Facts facts={newAgents(account, theme)} theme={theme} />
                {account.meters.map((m) => (
                  <Meter key={m.label} label={m.label} percent={m.percent} line={m.line} tone={m.tone} theme={theme} />
                ))}
              </>
            ) : null}
            {account.kind === "account" && account.notice !== null ? (
              <Notice text={account.notice.text} tone={account.notice.tone} theme={theme} />
            ) : null}
            <ProjectOrder
              id={id}
              values={accounts}
              saveChanged={saveAccount}
              saving={savingAccount}
              order={order}
              theme={theme}
            />
          </>,
        ),
    part(
      "services",
      { icon: "KeyRound" },
      {
        title: "Services",
        line:
          vault === null
            ? { text: unread }
            : listed.state === "reading"
              ? { text: BOX_TEXTS.checking }
              : servicesSay(
                  listed.state === "read" ? view : null,
                  entries,
                  vault.assignments[id] === undefined,
                  status,
                ),
      },
      vault === null || listed.state === "reading" ? (
        <RowMore notes={[vault === null ? unread : BOX_TEXTS.checking]} actions={[]} theme={theme} />
      ) : (
        <ProjectServicesEditor
          hostId={hostId}
          projectId={id}
          values={vault}
          update={updateVault}
          services={services}
          catalogError={listed.state === "failed" ? LIST_UNREAD : null}
          disabled={presses.busy}
          lines={null}
          first={[presses.drawn(session)]}
          theme={theme}
        />
      ),
    ),
    part(
      "messages",
      { icon: "MessagesSquare" },
      { title: CONNECTION_TEXTS.sheet.routes, line: messages.line },
      messages.opens,
    ),
    part(
      "schedules",
      { icon: "CalendarClock" },
      { title: CONNECTION_TEXTS.sheet.agentSchedules, line: schedules.line },
      schedules.opens,
    ),
    part("more", { icon: "Ellipsis" }, { title: "More", line: { text: moreSays(more) } }, share(more)),
  ];
  return (
    <>
      <Dialog
        title={asWritten(title)}
        icon={<ProjectMark id={id} refs={work.refs} head theme={theme} />}
        // The question before a route or a schedule goes stands in its place.
        open={open && question === null}
        close={sheet.close}
      >
        <DialogPage>
          <List rows={rows.filter((one) => one !== null)} lines={lines} theme={theme} />
        </DialogPage>
        <DialogDone says="Changes save right away" close={sheet.close} theme={theme} />
      </Dialog>
      {question}
    </>
  );
}

/**
 * A project's status with how many of its agents work, for its box as it is now (`box`, its state's word): that number
 * holds for this state only, so once the box does something else it is asked for anew and unknown until then. A status
 * that can't be read says no number either, also after one that could; the rest of it stays as last read.
 */
function useProjectStatus(
  id: string,
  box: string | null,
): { status: ProjectStatus | undefined; working: number | null } {
  const getStatus = useRpc(statusRpc);
  const { data, isError, isPlaceholderData } = useQuery({
    queryKey: [...statusKey(id), "agents", box],
    queryFn: () => getStatus({ projectId: id, countAgents: true }),
    refetchInterval: 60_000,
    // No number of an earlier time at this state comes back with it.
    gcTime: 0,
    placeholderData: (previous) => previous,
  });
  return { status: data, working: isError || isPlaceholderData ? null : (data?.working ?? null) };
}

/** The step *Sign in* opened: each agent's command, to select or to copy, and *Got It*, which puts the step away. */
function SignInOpened({
  step: { home, commands },
  putAway,
  theme,
}: {
  step: SignInStep;
  putAway(home: string): void;
  theme: PluginTheme;
}) {
  const copy = useCopy();
  const words = BOX_TEXTS.signIn;
  const actions = commands.map(({ of, command }): RowAction => ({
    label: of === "claude" ? words.copyClaude : words.copyCodex,
    onPress: () => copy(command, words.copied, words.notCopied),
  }));
  if (home !== null) actions.push({ label: words.putAway, onPress: () => putAway(home) });
  return (
    <RowMore notes={[words.where]} actions={actions} theme={theme}>
      <Facts facts={commands.map((command) => signInFact(command, theme))} theme={theme} />
    </RowMore>
  );
}

/** What signs one agent in: its command as code, to select, and what is typed after. */
function signInFact({ label, command, then }: SignInCommand, theme: PluginTheme): Fact {
  const code = (text: string) => (
    <Words theme={theme} size="code" line="code" selectable style={{ flexShrink: 1, color: theme.colors.foreground }}>
      {text}
    </Words>
  );
  if (then === null) return { label, value: code(command) };
  const value = (
    <>
      {code(command)}
      <Words theme={theme} size="small" line="small">
        {BOX_TEXTS.signIn.then}
      </Words>
      {code(then)}
    </>
  );
  return { label, value };
}

/** The account a project's new agents get, its mark before its name (L4), and why it is this one. */
function newAgents(account: Extract<ClaudeProjectView, { kind: "account" }>, theme: PluginTheme): Fact[] {
  const { mark, title, how } = account;
  return [{ label: "New agents get", value: <AccountPiece mark={mark} name={title} how={how} theme={theme} /> }];
}

/** What a change of the account does to agents that run, said before it. */
const ACCOUNT_NOTE = "Running agents keep their account until they start again";

/** No list of services was ever read: the Agent Vault tab's status says why. */
const LIST_UNREAD = "Infisical gave no list yet; the Agent Vault tab says why";

/** *Renew Session* failed, whatever the reason: the sheet names no address, which the reason may hold. */
const RENEW_FAILED = "Couldn't fetch a new session. Press Renew Session in a workspace's Agent Vault panel to see why.";

const SETTINGS_UNREAD = "The settings can't be read";

/** The box's facts with what is only asked for while its row is open (`useOpenedRow`). */
function BoxOpened({ row, children }: { row: BoxRow; children(row: BoxRow): ReactNode }) {
  return children(useOpenedRow(row));
}
