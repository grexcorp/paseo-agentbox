import { useCallback, useState } from "react";
import { View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useProject,
  useProjects,
  useRpc,
  useSettings,
  type PluginSurfaceProps,
  type ProjectRef,
} from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { ADD_ACCOUNT, CHECK_EVERY, MOVED_AT_MOST } from "../shared/claude-texts";
import { claudeCheckRpc, claudeReopenRpc, claudeStatusRpc, type ClaudeStatus } from "../shared/claude-rpc";
import {
  addAccount,
  addAccountProblem,
  canAddAccount,
  claudeAccountSchema,
  claudeSettingsDefinition,
  gatewayUrlProblem,
  ACCOUNT_ENV,
  setProjectAccount,
  type ClaudeAccount,
  type ClaudeSettings,
} from "../shared/claude-settings";
import type { Changed } from "../shared/settings";
import {
  accountOptions,
  accountViews,
  recommendationView,
  switchLine,
  usageSwitch,
  waitingLine,
  type AccountView,
} from "./claude-view";
import { useDialogWrite } from "./dialog-write";
import { CLAUDE_STATUS_KEY } from "./keys";
import { useSettingsUpdater } from "./settings-store";
import { resetAndSay, resetOffered, SETTINGS_TEXTS, updateChanged } from "./settings-update";
import { quietTextColor } from "./colors";
import { Field, Words } from "./words";
import {
  AccountPiece,
  AttentionCard,
  Button,
  LearnMore,
  Meter,
  Notice,
  Prose,
  SaveLine,
  StatusPill,
  usePhone,
} from "./visuals";
import { messageOf } from "../shared/one-line";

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

  const checkNow = useCallback(
    async (account?: string) => {
      setChecking(true);
      try {
        queryClient.setQueryData(CLAUDE_STATUS_KEY, await check(account ? { account } : {}));
      } catch (error) {
        toast.error(`The check failed: ${messageOf(error)}`);
      } finally {
        setChecking(false);
      }
    },
    [check, queryClient, toast],
  );

  if (settings.status === "loading") return <Loading />;
  if (settings.status !== "ready" || !settings.values) {
    // The reset is shown exactly where the document is offered one (D5).
    const resetOffer = resetOffered(settings);
    return (
      <SettingsSection title="Claude accounts">
        <SettingsCard>
          <SettingsRow
            label="The settings cannot be read"
            error={"error" in settings ? String(settings.error) : "Settings unavailable"}
          >
            <StatusPill tone="danger" label="Error" theme={theme} />
          </SettingsRow>
          <SettingsAction label="Read them again" actionLabel="Reload" onPress={() => void settings.reload()} />
          {resetOffer !== null ? (
            <SettingsAction
              label="Restore the default settings"
              hint="Clears the list of Claude accounts on this host; the Agent Vault settings stay"
              actionLabel="Reset"
              onPress={() => void resetAndSay(resetOffer, toast)}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    );
  }

  const values = settings.values;
  const data = status.data ?? null;
  const now = data?.now ?? Date.now();
  const views = accountViews(values, data, now);
  const shared = { values, save, saveChanged, theme, checking, checkNow };

  return (
    <>
      <Intro theme={theme} />
      <Recommendation {...shared} status={data} now={now} />
      <SettingsSection
        title="Accounts"
        info="Each account is a Claude subscription your gateway knows by name. New agents get the active one; a running agent keeps its account until it is opened again."
      >
        {status.isError ? (
          <SettingsCard>
            <SettingsRow label="Cannot ask the plugin for the usage" error={messageOf(status.error)} />
          </SettingsCard>
        ) : null}
        {views.map((view) => (
          <AccountCard
            key={view.name}
            view={view}
            account={values.accounts.find((a) => a.name === view.name)!}
            {...shared}
          />
        ))}
        <AddAccount {...shared} />
      </SettingsSection>
      {values.accounts.length > 0 ? <Switching {...shared} status={data} now={now} /> : null}
      {values.accounts.length > 0 ? <ProjectAccounts hostId={host.id} {...shared} /> : null}
      <Advanced {...shared} />
    </>
  );
}

interface Shared {
  values: ClaudeSettings;
  save(change: (values: ClaudeSettings) => ClaudeSettings, failed?: string): Promise<boolean>;
  /** Saves a change that may be refused, and says the refusal or a failed write in one toast; true once saved. */
  saveChanged(change: (values: ClaudeSettings) => Changed<ClaudeSettings>): Promise<boolean>;
  theme: PluginTheme;
  checking: boolean;
  checkNow(account?: string): Promise<void>;
}

function Intro({ theme }: { theme: PluginTheme }) {
  return (
    <SettingsSection title="How it works">
      <SettingsCard>
        <Prose
          lines={[
            "Your agents reach Claude through a gateway that holds the login of each account. This page chooses which account an agent uses, and shows how much of each account's limits is used.",
          ]}
          theme={theme}
        />
        <LearnMore theme={theme}>
          <Prose
            title="Which account an agent gets"
            lines={[
              "When an agent opens, it gets its project's account if the project has one, otherwise the active account.",
              `The plugin hands the account's name to the agent's start as ${ACCOUNT_ENV}; your launcher maps it to the account's way through the gateway.`,
              "A running agent keeps its account. A new choice applies when the agent is opened again.",
            ]}
            theme={theme}
          />
          <Prose
            title="How the usage is checked"
            lines={[
              `Every ${CHECK_EVERY} the plugin sends each account the smallest possible question through the gateway and reads only the limits from the answer: the share used and when it resets.`,
              "It keeps these numbers, never a question or an answer, and never a token. The plugin holds no token at all.",
            ]}
            theme={theme}
          />
        </LearnMore>
      </SettingsCard>
    </SettingsSection>
  );
}

function Recommendation({ values, save, theme, status, now }: Shared & { status: ClaudeStatus | null; now: number }) {
  const view = recommendationView(values, status, now);
  if (view.kind === "none") return null;
  return (
    <SettingsSection title="Recommendation">
      {view.kind === "use" ? (
        <AttentionCard theme={theme} lines="paseo" tone="warning">
          <Prose lines={[view.text]} theme={theme} />
          <SettingsAction
            label={`Use ${view.title} for new agents`}
            hint="Running agents keep their account until they are opened again"
            actionLabel="Use"
            onPress={() => void save((v) => ({ ...v, activeAccount: view.name }))}
          />
        </AttentionCard>
      ) : view.kind === "full" ? (
        <AttentionCard theme={theme} lines="paseo" tone="danger">
          <Notice text={view.text} theme={theme} tone="danger" />
        </AttentionCard>
      ) : (
        <SettingsCard>
          <Prose lines={[view.text]} theme={theme} />
        </SettingsCard>
      )}
    </SettingsSection>
  );
}

function AccountCard({
  view,
  account,
  values,
  save,
  theme,
  checking,
  checkNow,
}: Shared & { view: AccountView; account: ClaudeAccount }) {
  const toast = useToast();
  const reopen = useRpc(claudeReopenRpc);
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [reopening, setReopening] = useState(false);
  const hint = [
    view.sub,
    view.active ? "New agents get this account" : null,
    view.projects ? `${view.projects === 1 ? "1 project uses" : `${view.projects} projects use`} it` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <AttentionCard theme={theme} lines="paseo" tone={view.pill.tone === "danger" ? "danger" : "neutral"}>
      <AccountHead view={view} how={hint || null} theme={theme} />
      {view.meters.map((m) => (
        <Meter key={m.label} label={m.label} percent={m.percent} line={m.line} tone={m.tone} theme={theme} />
      ))}
      {view.models.map((line) => (
        <Notice key={line} text={line} tone="warning" theme={theme} />
      ))}
      {view.notice ? <Notice text={view.notice.text} tone={view.notice.tone} theme={theme} /> : null}
      {view.token.tone === "ok" ? (
        <SettingsRow label={view.token.text} hint={view.line} />
      ) : (
        <Notice text={`${view.token.text}.`} tone={view.token.tone} theme={theme} />
      )}
      {view.behind > 0 ? (
        <SettingsAction
          label={`${view.behind === 1 ? "1 agent still uses" : `${view.behind} agents still use`} ${view.title}`}
          hint="Until it is opened again. Opening it again ends its current answer; the conversation stays."
          actionLabel={reopening ? "Opening…" : "Reopen Now"}
          disabled={reopening}
          onPress={() => {
            setReopening(true);
            void reopen({ account: view.name })
              .then(({ reopened, failed }) => {
                if (failed > 0) toast.error(`${failed} of ${reopened + failed} agents could not be opened again`);
                void queryClient.invalidateQueries({ queryKey: CLAUDE_STATUS_KEY });
              })
              .catch((error: unknown) => toast.error(messageOf(error)))
              .finally(() => setReopening(false));
          }}
        />
      ) : null}
      {view.active ? null : (
        <SettingsAction
          label="Use for new agents"
          hint="Running agents keep their account until they are opened again"
          actionLabel="Use"
          onPress={() => void save((v) => ({ ...v, activeAccount: view.name }))}
        />
      )}
      <SettingsAction
        label="Check now"
        hint={view.token.tone === "ok" ? undefined : view.line}
        actionLabel={checking ? "Checking…" : "Check"}
        disabled={checking || !values.gatewayUrl}
        onPress={() => void checkNow(view.name)}
      />
      {editing ? (
        <AccountEditor account={account} save={save} onDone={() => setEditing(false)} />
      ) : (
        <SettingsAction
          label="Display name, token date, automatic choice"
          actionLabel="Edit"
          onPress={() => setEditing(true)}
        />
      )}
    </AttentionCard>
  );
}

/**
 * An account card's head: the account piece (mark, name, how it is used) and its pills; on a phone the pills on a
 * line of their own under it, at the left.
 */
function AccountHead({ view, how, theme }: { view: AccountView; how: string | null; theme: PluginTheme }) {
  const phone = usePhone();
  return (
    <View
      style={{
        flexDirection: phone ? "column" : "row",
        alignItems: phone ? "flex-start" : "center",
        gap: phone ? 8 : 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
        minHeight: 56,
        justifyContent: "center",
      }}
    >
      <View style={{ flex: phone ? undefined : 1, minWidth: 0, alignSelf: phone ? "stretch" : "auto" }}>
        <AccountPiece mark={view.mark} name={view.title} how={how} strong theme={theme} />
      </View>
      <View style={{ flexDirection: "row", gap: 6 }}>
        {view.active ? <StatusPill tone="active" label="Active" theme={theme} /> : null}
        <StatusPill tone={view.pill.tone} label={view.pill.word} theme={theme} />
      </View>
    </View>
  );
}

/** The schema's own message for a token date that is not one; null when it is fine or empty. */
const dateProblem = (value: string) =>
  claudeAccountSchema.shape.tokenCreated.safeParse(value).error?.issues[0]?.message ?? null;

function AccountEditor({ account, save, onDone }: { account: ClaudeAccount; save: Shared["save"]; onDone(): void }) {
  const [label, setLabel] = useState(account.label);
  const [tokenCreated, setTokenCreated] = useState(account.tokenCreated);
  const problem = dateProblem(tokenCreated.trim());
  const replace = (change: (a: ClaudeAccount) => ClaudeAccount | null) =>
    save((v) => {
      const accounts = v.accounts.flatMap((a) =>
        a.name === account.name ? [change(a)].filter((x): x is ClaudeAccount => x !== null) : [a],
      );
      return { ...v, accounts };
    });
  return (
    <>
      <SettingsInput
        label="Display name"
        hint="Shown instead of the name, such as Work or Private"
        initialValue={label}
        onChangeText={setLabel}
      />
      <SettingsInput
        label="Token made on"
        hint="The day claude setup-token made this account's token; it works for one year"
        placeholder="e.g. 2026-11-02"
        initialValue={tokenCreated}
        onChangeText={setTokenCreated}
        error={problem}
      />
      <SettingsSwitch
        label="Can be chosen automatically"
        hint="Off: never recommended, and automatic switching never moves an agent to it"
        value={account.autoSelect}
        onValueChange={(autoSelect) => void replace((a) => ({ ...a, autoSelect }))}
      />
      <SettingsAction
        label="Save the name and date"
        actionLabel="Save"
        disabled={problem !== null}
        onPress={() =>
          void replace((a) => ({ ...a, label: label.trim().slice(0, 64), tokenCreated: tokenCreated.trim() })).then(
            (ok) => ok && onDone(),
          )
        }
      />
      <SettingsAction label="Close without saving" actionLabel="Close" onPress={onDone} />
      <SettingsAction
        label="Remove this account"
        hint="Agents that use it keep it until they are opened again; projects that use it fall back to the active account"
        actionLabel="Remove"
        onPress={() =>
          void save((v) => {
            const projectAccounts = Object.fromEntries(
              Object.entries(v.projectAccounts).filter(([, name]) => name !== account.name),
            );
            return {
              ...v,
              accounts: v.accounts.filter((a) => a.name !== account.name),
              activeAccount: v.activeAccount === account.name ? "" : v.activeAccount,
              projectAccounts,
            };
          })
        }
      />
    </>
  );
}

/** Adding an account: its name in a field with Add beside it in one row (F25); on a phone Add goes under the field. */
function AddAccount({ values, saveChanged, theme }: Shared) {
  const [name, setName] = useState("");
  // A form, not a dialog: it never closes. Its write goes through the dialogs' hook (D4): one at a time, the field
  // and Add disabled meanwhile, and the field emptied only once the account was added.
  const { busy, send } = useDialogWrite(() => undefined);
  const trimmed = name.trim();
  const problem = trimmed === "" ? canAddAccount(values) : addAccountProblem(values, trimmed);
  const quiet = quietTextColor(theme.colors);
  const add = () => send(() => saveChanged((v) => addAccount(v, trimmed)), { stay: true, then: () => setName("") });
  return (
    <SettingsCard>
      <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 8 }}>
        <View style={{ gap: 3 }}>
          <Words theme={theme} size="base" line="base" style={{ color: theme.colors.foreground }}>
            {ADD_ACCOUNT}
          </Words>
          <Words theme={theme} size="small" line="small" style={{ color: quiet }}>
            {`Its name as the gateway knows it. ${values.accounts.length === 0 ? "The first account becomes the active one." : "It is added to the end of the list."} Add the display name and token date after with Edit.`}
          </Words>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Field
            theme={theme}
            error={problem !== null && trimmed !== ""}
            accessibilityLabel={ADD_ACCOUNT}
            placeholder="e.g. work"
            placeholderTextColor={quiet}
            value={name}
            editable={!busy}
            onChangeText={setName}
            onSubmitEditing={() => {
              if (!busy && trimmed !== "" && problem === null) add();
            }}
            style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 }}
          />
          <Button
            kind="main"
            label="Add"
            disabled={busy || trimmed === "" || problem !== null}
            onPress={add}
            theme={theme}
          />
        </View>
        {problem !== null ? (
          <Words theme={theme} size="small" line="small" style={{ color: theme.colors.statusDanger }}>
            {problem}
          </Words>
        ) : null}
      </View>
    </SettingsCard>
  );
}

function Switching({ values, save, theme, status, now }: Shared & { status: ClaudeStatus | null; now: number }) {
  const recent = (status?.switches ?? []).slice(-5).reverse();
  return (
    <SettingsSection title="Automatic switching">
      <SettingsCard>
        <SettingsSwitch
          label="Move agents off an account at its limit"
          hint="Off: you get a notice at the limit and choose yourself"
          value={values.autoSwitch}
          onValueChange={(autoSwitch) => void save((v) => ({ ...v, autoSwitch }))}
        />
        <LearnMore theme={theme}>
          <Prose
            title="What happens when it is on"
            lines={[
              "When an agent stops because its account is at the limit, the plugin moves it to the account that lasts longest, opens it again and tells it to go on. The conversation stays; the first answer after the move takes a little longer.",
              "An agent that opens while its account is at the limit gets the account that lasts longest instead.",
              `${MOVED_AT_MOST} When every account is at its limit, nothing moves, and you get a notice saying when the first one is free. The agent waits and goes on by itself once an account has room; writing to it or archiving it ends the wait.`,
              "Accounts with Can be chosen automatically off are never chosen. Every move is listed here and sent as a notification.",
            ]}
            theme={theme}
          />
        </LearnMore>
      </SettingsCard>
      {(status?.waiting.length ?? 0) > 0 ? (
        <SettingsCard>
          <Prose
            title="Waiting for an account with room"
            lines={status!.waiting.map((w) => waitingLine(values, w, now))}
            theme={theme}
          />
        </SettingsCard>
      ) : null}
      {recent.length > 0 ? (
        <SettingsCard>
          <Prose title="Recent switches" lines={recent.map((event) => switchLine(values, event, now))} theme={theme} />
        </SettingsCard>
      ) : null}
    </SettingsSection>
  );
}

const ACTIVE = "__active__";

function ProjectRow({
  projectRef,
  values,
  saveChanged,
}: Pick<Shared, "values" | "saveChanged"> & { projectRef: ProjectRef }) {
  const name = useProject(projectRef, (p) => p.displayName);
  const current = values.projectAccounts[projectRef.id] ?? ACTIVE;
  return (
    <SettingsSelect
      label={name ?? projectRef.id}
      value={current}
      options={[{ label: "The active account", value: ACTIVE }, ...accountOptions(values.accounts)]}
      onValueChange={(value) =>
        void saveChanged((v) => setProjectAccount(v, projectRef.id, value === ACTIVE ? null : value))
      }
    />
  );
}

function ProjectAccounts({ hostId, values, saveChanged }: Shared & { hostId: string }) {
  const refs = useProjects({ hosts: [hostId], orderBy: "displayName" });
  return (
    <SettingsSection
      title="Projects"
      info="A project can keep its own account, such as a work account for work projects. The others follow the active account."
    >
      <SettingsCard>
        {refs.length === 0 ? <SettingsRow label="No projects on this host yet" /> : null}
        {refs.map((ref) => (
          <ProjectRow key={ref.id} projectRef={ref} values={values} saveChanged={saveChanged} />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}

const GATEWAY_LABEL = "Gateway address";
const PROVIDERS_LABEL = "Agent providers";

function Advanced({ values, save, checking, checkNow, theme }: Shared) {
  const [gateway, setGateway] = useState(values.gatewayUrl);
  const [providers, setProviders] = useState(values.providers.join(", "));
  const trimmed = gateway.trim();
  const problem = trimmed === "" ? null : gatewayUrlProblem(trimmed);
  const providerList = providers
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const unsaved = [
    ...(trimmed !== values.gatewayUrl ? [GATEWAY_LABEL] : []),
    ...(providerList.join(",") !== values.providers.join(",") ? [PROVIDERS_LABEL] : []),
  ];
  const [saving, setSaving] = useState(false);
  const usage = usageSwitch(values);
  return (
    <SettingsSection title="Advanced" info="Where the plugin checks the usage, and which agents get an account">
      <SettingsCard>
        <SettingsInput
          label={GATEWAY_LABEL}
          hint="The address of one account's way through the gateway, with {account} where its name goes. The plugin sends its checks only here."
          placeholder="e.g. http://gw:8080/{account}"
          initialValue={values.gatewayUrl}
          onChangeText={setGateway}
          error={problem}
        />
        <SettingsInput
          label={PROVIDERS_LABEL}
          hint="Agents of these providers get an account, separated by commas"
          initialValue={values.providers.join(", ")}
          onChangeText={setProviders}
          error={providerList.length === 0 ? "At least one provider" : null}
        />
        <SaveLine
          unsaved={unsaved.length === 0 ? null : unsaved.join(", ")}
          saving={saving}
          locked={problem !== null || providerList.length === 0}
          onSave={() => {
            setSaving(true);
            void save((v) => ({ ...v, gatewayUrl: trimmed, providers: providerList })).finally(() => setSaving(false));
          }}
          theme={theme}
        />
      </SettingsCard>
      <SettingsCard>
        <SettingsSwitch
          label={`Check the usage every ${CHECK_EVERY}`}
          hint="Each check is one tiny question per account, which also starts an idle account's 5-hour window"
          value={usage.on}
          disabled={usage.locked}
          onValueChange={(probe) => void save((v) => ({ ...v, probe }))}
        />
        <SettingsAction
          label="Check every account now"
          actionLabel={checking ? "Checking…" : "Check"}
          disabled={checking || !values.gatewayUrl || values.accounts.length === 0}
          onPress={() => void checkNow()}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
