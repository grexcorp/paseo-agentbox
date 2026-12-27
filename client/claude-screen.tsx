import { useCallback, useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { ADD_ACCOUNT, CHECK_EVERY } from "../shared/claude-texts";
import {
  claudeBackRpc,
  claudeCheckRpc,
  claudeReopenRpc,
  claudeStatusRpc,
  type ClaudeStatus,
} from "../shared/claude-rpc";
import {
  ACCOUNT_PLACEHOLDER,
  addAccount,
  accountOrder,
  addAccountProblem,
  canAddAccount,
  claudeSettingsDefinition,
  removeAccount,
  setProjectAccount,
  useAccount as withActive,
  type ClaudeAccount,
  type ClaudeSettings,
} from "../shared/claude-settings";
import { messageOf } from "../shared/one-line";
import type { Changed } from "../shared/settings";
import {
  accountEdit,
  accountOptions,
  accountRows,
  accountsInfo,
  ADD_ROW,
  AT_THE_LIMIT_INFO,
  checkedLine,
  FIELDS,
  FIRST_ACCOUNT,
  GATEWAY_INFO,
  gatewayEdit,
  gatewayView,
  lastSwitches,
  projectRows,
  PROJECTS_INFO,
  recommendationView,
  removeAccountDialog,
  RESET_ACCOUNTS,
  switchLine,
  typedDone,
  usageProblem,
  usageSwitch,
  usedNote,
  waitingLine,
  type AccountRow,
  type MeterView,
  type Typed,
} from "./claude-view";
import { meterColor, quietTextColor } from "./colors";
import { useDialogWrite } from "./dialog-write";
import { CORNERS } from "./edges";
import { CLAUDE_STATUS_KEY } from "./keys";
import {
  InfoSection,
  List,
  OVER_ROW,
  ReadingSection,
  RowMore,
  underText,
  type HeadAction,
  type ListRow,
  type RowAction,
} from "./list";
import { OrderDialog } from "./order-dialog";
import { CHANGE_ORDER, type HomeRow, orderOffered, orderRow, SET_OWN_ORDER, USE_ORDER_FOR_ALL } from "./order-view";
import { readAgainHead, showAnew } from "./read-again";
import { RemoveRow } from "./remove-row";
import { useSettingsUpdater } from "./settings-store";
import { resetAndSay, resetOffered, SETTINGS_TEXTS, updateChanged } from "./settings-update";
import { ROW_PADDING, SPACE } from "./shapes";
import { useTabProjects } from "./tab-projects";
import { SAVE_TEXTS } from "./ui-texts";
import { AttentionCard, Button, Notice, ProjectMark, Prose, SaveLine, StatusPill } from "./visuals";
import { Field, grow, Words } from "./words";

/** The server's view of the accounts, read again every minute while the tab is open. */
export function useClaudeStatus() {
  const getStatus = useRpc(claudeStatusRpc);
  return useQuery({ queryKey: CLAUDE_STATUS_KEY, queryFn: () => getStatus({}), refetchInterval: 60_000 });
}

export function ClaudeScreen(props: PluginSurfaceProps) {
  return <ClaudeAccounts key={props.host.id} {...props} />;
}

function ClaudeAccounts({ theme, host }: PluginSurfaceProps) {
  const settings = useSettings(claudeSettingsDefinition);
  const update = useSettingsUpdater<ClaudeSettings>(settings);
  const toast = useToast();
  const status = useClaudeStatus();
  const queryClient = useQueryClient();
  const check = useRpc(claudeCheckRpc);
  const [checking, setChecking] = useState(false);
  /** Why the last press on Check Again got no answer, and when; null after one that did. */
  const [unanswered, setUnanswered] = useState<{ text: string; at: number } | null>(null);

  const save = useCallback(
    async (change: (values: ClaudeSettings) => ClaudeSettings, failed: string = SETTINGS_TEXTS.notSaved) => {
      const ok = await update(change);
      if (!ok) toast.error(failed);
      return ok;
    },
    [update, toast],
  );
  const saveChanged = useCallback(
    async (change: (values: ClaudeSettings) => Changed<ClaudeSettings>) => {
      const said = await updateChanged(update, change, SETTINGS_TEXTS.notSaved);
      if (said !== null) toast.error(said);
      return said === null;
    },
    [update, toast],
  );

  const checkAll = useCallback(async () => {
    setChecking(true);
    setUnanswered(null);
    try {
      await showAnew(queryClient, CLAUDE_STATUS_KEY, () => check({}));
    } catch (error) {
      setUnanswered({ text: messageOf(error), at: Date.now() });
    } finally {
      setChecking(false);
    }
  }, [check, queryClient]);

  if (settings.status === "loading") return <ReadingSection title="Accounts" rows={3} lines="paseo" theme={theme} />;
  if (settings.status !== "ready" || !settings.values) {
    // The reset is shown exactly where the document is offered one (D5).
    const resetOffer = resetOffered(settings);
    return (
      <SettingsSection title="Claude accounts">
        <SettingsCard>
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
              hint="Clears the list of Claude accounts on this host; the Agent Vault settings stay"
              dialog={RESET_ACCOUNTS}
              write={() => resetAndSay(resetOffer, toast)}
              theme={theme}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    );
  }

  const values = settings.values;
  const data = status.data ?? null;
  const now = data?.now ?? Date.now();
  const failed = usageProblem(unanswered, {
    answeredAt: status.dataUpdatedAt,
    error: status.isError ? messageOf(status.error) : null,
  });
  const gateway = gatewayView(values);
  const shared = { values, save, saveChanged, theme };
  const hasAccounts = values.accounts.length > 0;
  // Checked through the gateway alone, so without one there is nothing to check again.
  const again =
    gateway.first || !hasAccounts
      ? null
      : readAgainHead({
          disabled: checking,
          hint: checkedLine(values, data, failed !== null, now),
          press: () => void checkAll(),
        });
  const accountsPart = (
    <Accounts
      key="accounts"
      {...shared}
      status={data}
      now={now}
      failed={failed}
      again={again}
      addIsNext={!gateway.first}
    />
  );
  const projectsPart = hasAccounts ? (
    <Projects key="projects" {...shared} status={data} now={now} hostId={host.id} />
  ) : null;
  const limitPart = hasAccounts ? <AtTheLimit key="limit" {...shared} status={data} now={now} /> : null;
  const gatewayPart = <Gateway key="gateway" {...shared} view={gateway} />;
  // What has to be set first stands first (L26); its key keeps it the same part where it moves down once it is set.
  return (
    <>
      {gateway.first
        ? [gatewayPart, accountsPart, projectsPart, limitPart]
        : [accountsPart, projectsPart, limitPart, gatewayPart]}
    </>
  );
}

interface Shared {
  values: ClaudeSettings;
  save(change: (values: ClaudeSettings) => ClaudeSettings, failed?: string): Promise<boolean>;
  /** Saves a change that may be refused, and says the refusal or a failed write in one toast; true once saved. */
  saveChanged(change: (values: ClaudeSettings) => Changed<ClaudeSettings>): Promise<boolean>;
  theme: PluginTheme;
}

const quietOf = (theme: PluginTheme) => ({ flexShrink: 1, color: quietTextColor(theme.colors) });

/** The accounts: what to choose now where there is a better one, then a row for each, and last the one that adds one. */
function Accounts({
  values,
  save,
  saveChanged,
  theme,
  status,
  now,
  failed,
  again,
  addIsNext,
}: Shared & {
  status: ClaudeStatus | null;
  now: number;
  failed: string | null;
  again: HeadAction | null;
  addIsNext: boolean;
}) {
  // What is typed stands here, not in the opened row, which is gone while it is closed.
  const [typed, setTyped] = useState<Readonly<Record<string, Typed<"label" | "tokenCreated">>>>({});
  const done = typedDone(values.accounts, typed);
  useEffect(() => {
    if (done !== undefined)
      setTyped((all) => Object.fromEntries(Object.entries(all).filter(([name]) => name !== done)));
  }, [done]);
  const [newName, setNewName] = useState("");
  // Adding goes through the dialogs' hook (D4): one at a time, the field and Add disabled meanwhile, and the field
  // emptied only once the account was added, also where its row was closed meanwhile.
  const adding = useDialogWrite(() => undefined);
  /** The account last chosen here: its row says what that means for agents until it is dismissed. */
  const [used, setUsed] = useState<string | null>(null);
  const use = (name: string): ListRow["action"] => ({
    label: "Use",
    onPress: () => {
      setUsed(name);
      void save((v) => withActive(v, name));
    },
  });
  const rows = accountRows(values, status, now).map((row, slot): ListRow => {
    const account = values.accounts[slot]!;
    const mine = typed[row.name] ?? {};
    const { unsaved } = accountEdit(account, mine);
    return {
      key: row.name,
      lead: { account: row.mark },
      title: row.title,
      line: { look: unsaved === null ? row.look : SAVE_TEXTS.unsaved, text: row.uses },
      pill: row.shown,
      action: row.active ? null : use(row.name),
      below: <UnderAccount row={row} theme={theme} />,
      notes:
        used === row.name && row.active
          ? [{ key: "used", tone: "success", text: usedNote(row.title), onDismiss: () => setUsed(null) }]
          : [],
      more: (
        <AccountEditor
          account={account}
          token={row.token.text}
          typed={mine}
          onTyped={(next) => setTyped((all) => ({ ...all, [row.name]: next }))}
          values={values}
          save={save}
          theme={theme}
        />
      ),
    };
  });
  const advice = recommendationView(values, status, now);
  const first: ListRow[] = [
    ...(failed === null
      ? []
      : [
          {
            key: "failed",
            lead: { tone: "danger" },
            title: "The usage can't be read",
            line: { text: failed },
          } as const,
        ]),
    ...(advice.kind === "none"
      ? []
      : [
          {
            key: "advice",
            // The mark of the account it names.
            lead: rows.find((row) => advice.kind === "use" && row.key === advice.name)?.lead ?? { tone: "warning" },
            title: advice.title,
            line: { text: advice.text },
            action: advice.kind === "use" ? use(advice.name) : null,
          } as const,
        ]),
  ];
  return (
    <InfoSection title="Accounts" info={accountsInfo(values.probe)} action={again} lines="paseo" theme={theme}>
      {first.length === 0 ? null : <List rows={first} next="advice" lines="paseo" theme={theme} />}
      <List
        rows={[
          ...rows,
          {
            // No account can be called so.
            key: ADD_ROW,
            lead: { icon: "Plus" },
            title: ADD_ROW,
            line: values.accounts.length === 0 ? { text: FIRST_ACCOUNT } : null,
            more: (
              <AddAccount
                name={newName}
                setName={setNewName}
                adding={adding}
                values={values}
                saveChanged={saveChanged}
                isNext={addIsNext}
                theme={theme}
              />
            ),
          },
        ]}
        lines="paseo"
        theme={theme}
      />
    </InfoSection>
  );
}

/** What always stands under an account's row: its limits, what there is to know, and the agents that keep it. */
function UnderAccount({ row, theme }: { row: AccountRow; theme: PluginTheme }) {
  return (
    <>
      {row.meters.length === 0 ? null : <Limits meters={row.meters} theme={theme} />}
      {row.notes.map((note) => (
        <Notice key={note.text} text={note.text} tone={note.tone} under theme={theme} />
      ))}
      {row.kept === null ? null : <KeptAgents account={row.name} kept={row.kept} theme={theme} />}
    </>
  );
}

/**
 * An account's limits, beside each other where there is room and under one another on a phone, from the edge of the
 * row's text: each its name, a bar filled to the share used and the share in one line, and under it when it resets. The
 * words say what the bar shows, so it is never the only signal.
 */
function Limits({ meters, theme }: { meters: readonly MeterView[]; theme: PluginTheme }) {
  const { px } = grow(theme);
  const words = { theme, size: "small", line: "small" } as const;
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        columnGap: SPACE.xl,
        rowGap: SPACE.s,
        // Nearer to the row's own text than the row's padding would leave it.
        marginTop: -SPACE.xs,
        paddingLeft: underText(theme),
        // A press on them opens the row, as one on its text.
        pointerEvents: "none",
        paddingRight: ROW_PADDING,
        paddingBottom: SPACE.s,
      }}
    >
      {meters.map(({ label, percent, line, tone }) => (
        <View
          key={label}
          accessible
          accessibilityLabel={`${label}: ${percent} percent used. ${line}`}
          style={{ flexGrow: 1, flexShrink: 1, flexBasis: px(240) }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.s }}>
            <Words {...words} style={{ color: theme.colors.foreground }}>
              {label}
            </Words>
            <View
              style={{
                ...CORNERS.chip,
                flex: 1,
                height: 6,
                backgroundColor: theme.colors.surface2,
                overflow: "hidden",
              }}
            >
              <View
                style={{
                  width: `${Math.max(0, Math.min(100, percent))}%`,
                  height: 6,
                  backgroundColor: meterColor(tone, theme.colors),
                }}
              />
            </View>
            <Words {...words} style={{ color: theme.colors.foreground, minWidth: px(36), textAlign: "right" }}>
              {`${percent} %`}
            </Words>
          </View>
          <Words {...words} style={quietOf(theme)}>
            {line}
          </Words>
        </View>
      ))}
    </View>
  );
}

/** The agents that still run with an account they would no longer get, and one press that opens them again. */
function KeptAgents({ account, kept, theme }: { account: string; kept: string; theme: PluginTheme }) {
  const reopen = useRpc(claudeReopenRpc);
  const queryClient = useQueryClient();
  const [reopening, setReopening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const press = async () => {
    setReopening(true);
    setProblem(null);
    try {
      const { reopened, failed } = await reopen({ account });
      if (failed > 0) setProblem(`${failed} of ${reopened + failed} agents couldn't be opened again`);
      await queryClient.invalidateQueries({ queryKey: CLAUDE_STATUS_KEY });
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setReopening(false);
    }
  };
  return (
    <>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE.m,
          marginTop: SPACE.xs,
          paddingLeft: underText(theme),
          paddingRight: ROW_PADDING,
          paddingBottom: SPACE.m,
          pointerEvents: OVER_ROW,
        }}
      >
        <View style={{ flex: 1, minWidth: 0, pointerEvents: "none" }}>
          <Words theme={theme} size="base" style={{ color: theme.colors.foreground }}>
            {kept}
          </Words>
          <Words theme={theme} size="small" line="small" style={quietOf(theme)}>
            {reopening ? "Opening them again…" : "Reopening ends their current answer; the conversation stays"}
          </Words>
        </View>
        <View style={{ pointerEvents: "auto" }}>
          <Button size="small" label="Reopen Now" disabled={reopening} onPress={() => void press()} theme={theme} />
        </View>
      </View>
      {problem === null ? null : <Notice text={problem} tone="danger" under theme={theme} />}
    </>
  );
}

/** An account opened: its display name, its token's date, whether it can be chosen by itself, and at the end Remove. */
function AccountEditor({
  account,
  token,
  typed,
  onTyped,
  values,
  save,
  theme,
}: {
  account: ClaudeAccount;
  token: string;
  typed: Typed<"label" | "tokenCreated">;
  onTyped(typed: Typed<"label" | "tokenCreated">): void;
  values: Shared["values"];
  save: Shared["save"];
  theme: Shared["theme"];
}) {
  const { change, unsaved, problems } = accountEdit(account, typed);
  const { busy, send } = useDialogWrite(() => undefined);
  const [discarded, setDiscarded] = useState(0);
  /** What a field starts with where it is drawn anew: what was typed only while it changes something. */
  const start = (field: "label" | "tokenCreated") => (field in change ? typed[field] : undefined) ?? account[field];
  const write = (values: Partial<ClaudeAccount>) =>
    save((v) => ({ ...v, accounts: v.accounts.map((a) => (a.name === account.name ? { ...a, ...values } : a)) }));
  return (
    <>
      <SettingsInput
        key={`label:${account.label}:${discarded}`}
        label={FIELDS.label}
        hint={
          account.label === ""
            ? "Shown instead of its name, such as Work or Private"
            : `Shown instead of the name the gateway knows, ${account.name}`
        }
        initialValue={start("label")}
        disabled={busy}
        onChangeText={(label) => onTyped({ ...typed, label })}
      />
      <SettingsInput
        key={`token:${account.tokenCreated}:${discarded}`}
        label={FIELDS.tokenCreated}
        hint={
          account.tokenCreated === "" ? "The day claude setup-token made its token, which works for one year" : token
        }
        placeholder="e.g. 2026-11-02"
        initialValue={start("tokenCreated")}
        disabled={busy}
        onChangeText={(tokenCreated) => onTyped({ ...typed, tokenCreated })}
        error={problems.tokenCreated}
      />
      <SaveLine
        unsaved={unsaved}
        saving={busy}
        locked={problems.tokenCreated !== null}
        onSave={() => send(() => write(change), { stay: true })}
        onDiscard={() => {
          onTyped({});
          setDiscarded((n) => n + 1);
        }}
        theme={theme}
      />
      <SettingsSwitch
        label="Can be chosen automatically"
        hint="When off, it's never recommended, and no agent is moved to it"
        value={account.autoSelect}
        onValueChange={(autoSelect) => void write({ autoSelect })}
      />
      <RemoveRow
        label="This account stays on the gateway"
        dialog={removeAccountDialog(values, account.name)}
        write={() => save((v) => removeAccount(v, account.name))}
        theme={theme}
      />
    </>
  );
}

/**
 * A field as wide as its card, under what to write in it, with what is wrong with it below. A button that acts on it
 * (`beside`) stands in its line, on a phone under it (F25).
 */
function WideField({
  title,
  hint,
  label,
  placeholder,
  value,
  problem,
  disabled,
  onChange,
  onSubmit,
  beside = null,
  theme,
}: {
  title?: string;
  hint: string;
  label: string;
  placeholder: string;
  value: string;
  problem: string | null;
  disabled: boolean;
  onChange(value: string): void;
  onSubmit?: () => void;
  beside?: ReactNode;
  theme: PluginTheme;
}) {
  return (
    <View style={{ paddingHorizontal: ROW_PADDING, paddingVertical: SPACE.m, gap: SPACE.s }}>
      <View style={{ gap: SPACE.xs }}>
        {title === undefined ? null : (
          <Words theme={theme} size="base" line="base" style={{ color: theme.colors.foreground }}>
            {title}
          </Words>
        )}
        <Words theme={theme} size="small" line="small" style={quietOf(theme)}>
          {hint}
        </Words>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.s }}>
        <Field
          theme={theme}
          error={problem !== null && value.trim() !== ""}
          accessibilityLabel={label}
          placeholder={placeholder}
          placeholderTextColor={quietTextColor(theme.colors)}
          value={value}
          editable={!disabled}
          onChangeText={onChange}
          onSubmitEditing={onSubmit}
          style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 }}
        />
        {beside}
      </View>
      {problem === null ? null : (
        <Words theme={theme} size="small" line="small" style={{ color: theme.colors.statusDanger }}>
          {problem}
        </Words>
      )}
    </View>
  );
}

/** Adding an account by its name; `isNext`: nothing has to be done before it, so Add is the main button. */
function AddAccount({
  name,
  setName,
  adding: { busy, send },
  values,
  saveChanged,
  isNext,
  theme,
}: Pick<Shared, "values" | "saveChanged" | "theme"> & {
  name: string;
  setName(name: string): void;
  adding: ReturnType<typeof useDialogWrite>;
  isNext: boolean;
}) {
  const trimmed = name.trim();
  const problem = trimmed === "" ? canAddAccount(values) : addAccountProblem(values, trimmed);
  const disabled = busy || trimmed === "" || problem !== null;
  const add = () => {
    if (!disabled) send(() => saveChanged((v) => addAccount(v, trimmed)), { stay: true, then: () => setName("") });
  };
  return (
    <WideField
      hint="Its name as the gateway knows it"
      label={ADD_ACCOUNT}
      placeholder="e.g. work"
      value={name}
      problem={problem}
      disabled={busy}
      onChange={setName}
      onSubmit={add}
      beside={
        isNext ? (
          <Button kind="main" label="Add" disabled={disabled} onPress={add} theme={theme} />
        ) : (
          <Button label="Add" disabled={disabled} onPress={add} theme={theme} />
        )
      }
      theme={theme}
    />
  );
}

/**
 * The projects: a row for each with an account of its own or moved to one at a limit, and one for all the others, which
 * opens them.
 */
function Projects({
  hostId,
  values,
  saveChanged,
  status,
  now,
  theme,
}: Shared & { hostId: string; status: ClaudeStatus | null; now: number }) {
  const { projects, refs } = useTabProjects(hostId);
  const goBack = useRpc(claudeBackRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [going, setGoing] = useState<ReadonlySet<string | null>>(new Set());
  const [ordering, setOrdering] = useState<{ id: string; title: string } | null>(null);
  const { own, none, rest } = projectRows(values, status, projects, now);
  const send = async (id: string | null) => {
    setGoing((all) => new Set([...all, id]));
    try {
      await showAnew(queryClient, CLAUDE_STATUS_KEY, () => goBack({ projectId: id }));
    } catch (error) {
      toast.error(messageOf(error));
    } finally {
      setGoing((all) => new Set([...all].filter((other) => other !== id)));
    }
  };
  const wayBack = (id: string | null, { back }: HomeRow): RowAction | null =>
    back === null ? null : { label: back, disabled: going.has(id), onPress: () => void send(id) };
  const rows: ListRow[] = own.map(({ project, ...row }) => ({
    key: project.id,
    lead: { project: project.id, refs },
    title: project.title,
    line: row.line,
    action: wayBack(project.id, row),
    more: (
      <>
        <ProjectAccount id={project.id} label="Claude account" values={values} saveChanged={saveChanged} />
        <ProjectOrder
          project={project}
          values={values}
          saveChanged={saveChanged}
          order={() => setOrdering({ id: project.id, title: project.title })}
          theme={theme}
        />
      </>
    ),
  }));
  if (none !== null)
    rows.push({
      key: "none",
      lead: { icon: "Folder" },
      title: "Agents without a project",
      line: none.line,
      action: wayBack(null, none),
    });
  if (rest !== null)
    rows.push({
      key: "others",
      lead: { icon: "Folders" },
      title: rest.title,
      line: { text: rest.line },
      more: rest.projects.map(({ id, title }) => (
        <View key={id} style={{ flexDirection: "row", alignItems: "center", paddingLeft: ROW_PADDING }}>
          <ProjectMark id={id} refs={refs} theme={theme} />
          <View style={{ flex: 1, marginLeft: SPACE.m - ROW_PADDING }}>
            <ProjectAccount id={id} label={title} values={values} saveChanged={saveChanged} />
          </View>
        </View>
      )),
    });
  return (
    <InfoSection title="Projects" info={PROJECTS_INFO} lines="paseo" theme={theme}>
      <List
        rows={rows.length === 0 ? [{ key: "empty", title: "No projects on this host yet" }] : rows}
        lines="paseo"
        theme={theme}
      />
      {ordering === null ? null : (
        <OrderDialog
          project={ordering}
          values={values}
          saveChanged={saveChanged}
          close={() => setOrdering(null)}
          theme={theme}
        />
      )}
    </InfoSection>
  );
}

/** A project's order at a limit: the one for all, or its own, with the way back to the one for all. */
function ProjectOrder({
  project: { id },
  values,
  saveChanged,
  order,
  theme,
}: Pick<Shared, "values" | "saveChanged" | "theme"> & { project: { id: string }; order(): void }) {
  const { own } = accountOrder(values, id);
  if (!orderOffered(values, own)) return null;
  return own ? (
    <RowMore
      actions={[
        { label: CHANGE_ORDER, onPress: order },
        { label: USE_ORDER_FOR_ALL, onPress: () => void saveChanged((v) => setProjectAccount(v, id, null)) },
      ]}
      theme={theme}
    />
  ) : (
    <RowMore
      notes={["At a limit it goes on in the order for all projects"]}
      actions={[{ label: SET_OWN_ORDER, onPress: order }]}
      theme={theme}
    />
  );
}

const ACTIVE = "__active__";

/** The choice of a project's account: one of its own, or the active one. */
function ProjectAccount({
  id,
  label,
  values,
  saveChanged,
}: Pick<Shared, "values" | "saveChanged"> & { id: string; label: string }) {
  return (
    <SettingsSelect
      label={label}
      value={values.projectAccounts[id] ?? ACTIVE}
      options={[{ label: "The active account", value: ACTIVE }, ...accountOptions(values.accounts)]}
      onValueChange={(value) => void saveChanged((v) => setProjectAccount(v, id, value === ACTIVE ? null : value))}
    />
  );
}

const AUTO_SWITCH = "Switch to another account on its own";

/** What happens at an account's limit: one switch, then who waits for an account with room and who was moved. */
function AtTheLimit({
  values,
  save,
  saveChanged,
  theme,
  status,
  now,
}: Shared & { status: ClaudeStatus | null; now: number }) {
  const waiting = status?.waiting ?? [];
  const recent = lastSwitches(status);
  const order = orderRow(values);
  const [ordering, setOrdering] = useState(false);
  return (
    <InfoSection title="At the limit" info={AT_THE_LIMIT_INFO} lines="paseo" theme={theme}>
      <List
        rows={[
          {
            key: "switch",
            title: AUTO_SWITCH,
            line: { text: "When off, you get a notice and choose yourself" },
            toggle: {
              on: values.autoSwitch,
              label: AUTO_SWITCH,
              onChange: (autoSwitch) => void save((v) => ({ ...v, autoSwitch })),
            },
          },
          ...(order === null
            ? []
            : [
                {
                  key: "order",
                  title: order.title,
                  line: { text: order.line },
                  action: { label: order.button, onPress: () => setOrdering(true) },
                } satisfies ListRow,
              ]),
        ]}
        lines="paseo"
        theme={theme}
      />
      {ordering ? (
        <OrderDialog
          project={null}
          values={values}
          saveChanged={saveChanged}
          close={() => setOrdering(false)}
          theme={theme}
        />
      ) : null}
      {waiting.length === 0 ? null : (
        <SettingsCard>
          <Prose
            title="Waiting for an account with room"
            lines={waiting.map((w) => waitingLine(values, w, now))}
            theme={theme}
          />
        </SettingsCard>
      )}
      {recent.length === 0 ? null : (
        <SettingsCard>
          <Prose title="Recent switches" lines={recent.map((event) => switchLine(values, event, now))} theme={theme} />
        </SettingsCard>
      )}
    </InfoSection>
  );
}

/** The gateway: one row with its address, which opens its fields; while it still has to be set, the fields alone. */
function Gateway({ values, save, theme, view }: Shared & { view: ReturnType<typeof gatewayView> }) {
  const [typed, setTyped] = useState<Typed<"gatewayUrl" | "providers">>({});
  const { change, unsaved, problems } = gatewayEdit(values, typed);
  const { busy, send } = useDialogWrite(() => undefined);
  const [discarded, setDiscarded] = useState(0);
  const usage = usageSwitch(values);
  const fields = (
    <>
      <WideField
        title={FIELDS.gatewayUrl}
        hint={`Write ${ACCOUNT_PLACEHOLDER} where the account's name goes`}
        label={FIELDS.gatewayUrl}
        placeholder="e.g. http://gw:8080/{account}"
        value={typed.gatewayUrl ?? values.gatewayUrl}
        problem={problems.gatewayUrl ?? null}
        disabled={busy}
        onChange={(gatewayUrl) => setTyped((all) => ({ ...all, gatewayUrl }))}
        theme={theme}
      />
      <SettingsInput
        key={`providers:${values.providers.join(",")}:${discarded}`}
        label={FIELDS.providers}
        hint="Separate several with commas"
        initialValue={typed.providers ?? values.providers.join(", ")}
        disabled={busy}
        onChangeText={(providers) => setTyped((all) => ({ ...all, providers }))}
        error={problems.providers}
      />
      <SaveLine
        unsaved={unsaved}
        saving={busy}
        locked={problems.gatewayUrl !== null || problems.providers !== null}
        onSave={() => send(() => save((v) => ({ ...v, ...change })), { stay: true, then: () => setTyped({}) })}
        onDiscard={() => {
          setTyped({});
          setDiscarded((n) => n + 1);
        }}
        theme={theme}
      />
    </>
  );
  return (
    <InfoSection title="Gateway" info={GATEWAY_INFO} lines="paseo" theme={theme}>
      {view.first ? (
        <AttentionCard lines="paseo" theme={theme}>
          {view.notice === null ? null : <Notice text={view.notice} theme={theme} />}
          {fields}
        </AttentionCard>
      ) : (
        <List
          rows={[
            {
              key: "gateway",
              title: view.title,
              line: { look: unsaved === null ? null : SAVE_TEXTS.unsaved, text: view.line },
              more: (
                <>
                  {fields}
                  <SettingsSwitch
                    label={`Check the usage every ${CHECK_EVERY}`}
                    hint="Asks each account one tiny question, which also starts an idle 5-hour window"
                    value={usage.on}
                    disabled={usage.locked}
                    onValueChange={(probe) => void save((v) => ({ ...v, probe }))}
                  />
                </>
              ),
            },
          ]}
          lines="paseo"
          theme={theme}
        />
      )}
    </InfoSection>
  );
}
