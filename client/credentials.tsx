import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  credentialsRpc,
  CONNECT_FIELDS,
  deleteCredentialsRpc,
  deleteUnusedCredentialsRpc,
  saveCredentialsRpc,
  type ConnectField,
  type CredentialsStatus,
} from "../shared/rpc";
import { isPlainHttp, type Settings } from "../shared/settings";
import { messageOf } from "../shared/one-line";
import { yearClock } from "./clock";
import { quietTextColor } from "./colors";
import { useEnteredTest } from "./connection-test";
import {
  awayText,
  connect,
  CONNECT_ROWS,
  connectLacks,
  connectRow,
  forgetTest,
  hostOf,
  NOT_READ,
  pairSource,
  savedProblem,
  type Addresses,
  type ConnectRow,
  type ConnectSteps,
  type ConnectRowView,
  type ConnectTrouble,
  type CredentialFiles,
  type PairFilled,
  type PairSource,
  type TypedPair,
} from "./connection-state";
import type { Field as SettingName } from "./draft";
import { infisicalPage, openInfisical, projectAddress, type ProjectAddress } from "./infisical-address";
import { RowMore, Section } from "./list";
import { RemoveRow, type RemoveDialog } from "./remove-row";
import { openDocs, SETUP_GUIDE_URL } from "./setup-view";
import { ROW_PADDING, SPACE } from "./shapes";
import { AttentionCard, Button, Facts, LearnMore, Prose, usePhone } from "./visuals";
import { Field, grow, Words } from "./words";

/** Where the client ID and secret are (`useCredentialStatus`), for what reads it again. */
export const CREDENTIALS_KEY = ["agentbox", "credentials"];

/** What the stored credentials' Delete asks. */
const DELETE_CREDENTIALS: RemoveDialog = {
  open: "Delete…",
  title: "Delete the Credentials?",
  text: [
    "Both files are deleted and this host's sessions are revoked.",
    "Agents get no services until new credentials are stored.",
  ],
  confirm: "Delete Credentials",
  working: "Deleting…",
};

/** For a pair stored in the app that the settings don't name (`CredentialsStatus.unused`). */
const DELETE_UNUSED: RemoveDialog = {
  ...DELETE_CREDENTIALS,
  title: "Delete the Unused Credentials?",
  text: ["Both stored files are deleted.", "Agents go on with the files you manage."],
};

type Update = (change: (values: Settings) => Settings) => Promise<boolean>;

/** Runs what writes with every control of the tab locked until it has ended. */
type Lock = (work: () => Promise<void>) => Promise<void>;

/** When the stored credentials were stored, as the tab says it. */
export function storedAtText(iso: string): string {
  return yearClock(Date.parse(iso));
}

/** Whether credentials are stored in the app and the settings point at them. */
export function useCredentialStatus(values: Settings) {
  const getStatus = useRpc(credentialsRpc);
  return useQuery({
    queryKey: [...CREDENTIALS_KEY, values.clientIdFile, values.clientSecretFile],
    queryFn: () => getStatus({}),
  });
}

/** The width of a typed value beside its name, at the Interface size's scale 1; on a phone it takes the whole line. */
const FIELD_WIDTH = 360;

/** A line of what is typed: its name with one quiet line, or what is wrong with it, and at the right what belongs to it. */
function TypedLine({
  title,
  hint,
  error,
  under = false,
  theme,
  children,
}: {
  title: string;
  hint?: string | null;
  error?: string | null;
  /** On a phone what belongs to it stands under the text. */
  under?: boolean;
  theme: PluginTheme;
  children?: ReactNode;
}) {
  const stacked = usePhone() && under;
  const wrong = error !== undefined && error !== null;
  const said = wrong ? error : hint;
  return (
    <View
      style={{
        flexDirection: stacked ? "column" : "row",
        alignItems: stacked ? "stretch" : "center",
        columnGap: SPACE.xl,
        rowGap: SPACE.m,
        padding: ROW_PADDING,
      }}
    >
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: stacked ? "auto" : 0, minWidth: 0 }}>
        <Words theme={theme} size="base" style={{ color: theme.colors.foreground }}>
          {title}
        </Words>
        {said ? (
          <Words
            theme={theme}
            size="small"
            line="small"
            accessibilityRole={wrong ? "alert" : undefined}
            style={{ color: wrong ? theme.colors.statusDanger : quietTextColor(theme.colors) }}
          >
            {said}
          </Words>
        ) : null}
      </View>
      {children}
    </View>
  );
}

/**
 * A value typed in the tab: its name, one quiet line, and the field at the right, on a phone under them. What is wrong
 * with it stands in the quiet line's place, in red, with a red edge around the field, so nothing moves.
 */
export function FieldRow({
  title,
  hint,
  error = null,
  value,
  onChange,
  placeholder,
  secret = false,
  disabled,
  focus = false,
  help = null,
  theme,
}: {
  title: string;
  hint: string;
  error?: string | null;
  /** The text shown; left out for one no state may hold, which the field then keeps itself. */
  value?: string;
  onChange(text: string): void;
  placeholder?: string;
  secret?: boolean;
  disabled: boolean;
  /** Ready to type in as soon as it is drawn. */
  focus?: boolean;
  /** What tells more about it (`FieldHelp`), under the line. */
  help?: ReactNode;
  theme: PluginTheme;
}) {
  const phone = usePhone();
  return (
    <View>
      <TypedLine title={title} hint={hint} error={error} under theme={theme}>
        <View style={{ width: phone ? "100%" : grow(theme).px(FIELD_WIDTH), flexShrink: 1 }}>
          <Field
            accessibilityLabel={title}
            value={value}
            onChangeText={onChange}
            placeholder={placeholder}
            placeholderTextColor={quietTextColor(theme.colors)}
            secureTextEntry={secret}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            autoFocus={focus}
            editable={!disabled}
            error={error !== null}
            theme={theme}
          />
        </View>
      </TypedLine>
      {help}
    </View>
  );
}

/** What each typed setting is called, its quiet line and an example, the same in the form and in what a row opens. */
export const SETTING_TEXTS = {
  infisicalUrl: {
    title: "Infisical URL",
    hint: "Or eu.infisical.com, or your own server",
    placeholder: "e.g. https://app.infisical.com",
  },
  projectId: {
    title: "Project ID",
    hint: "On the project's Settings page in Infisical",
    placeholder: "e.g. 2f9c41d0-1b7e-…",
  },
  proxyUrl: {
    title: "Proxy URL",
    hint: "Your Agent Vault proxy",
    placeholder: "e.g. http://192.0.2.10:17323",
  },
  sessionTtlHours: {
    title: "Session lifetime in hours",
    hint: "A session is reused until less than half of it is left",
    placeholder: "e.g. 24",
  },
  gitUrls: {
    title: "Git addresses through the proxy",
    hint: "Several with commas, others connect directly; needs Git 2.31 or later",
    placeholder: "e.g. https://github.com/acme/",
  },
  sshProxy: {
    title: "Proxy address for SSH",
    hint: "Only for an https:// proxy: host and port without the TLS in front",
    placeholder: "e.g. 192.0.2.10:17323",
  },
  caFile: {
    title: "Proxy CA file, as agents see it",
    hint: "Empty: fetched from the proxy. A path here isn't checked.",
    placeholder: "e.g. /etc/ssl/proxy-ca.pem",
  },
  clientIdFile: {
    title: "Client ID file",
    hint: "Such as one from systemd LoadCredential; $CREDENTIALS_DIRECTORY works",
    placeholder: "e.g. /run/secrets/client-id",
  },
  clientSecretFile: {
    title: "Client secret file",
    hint: "The settings hold the path only, never the secret",
    placeholder: "e.g. /run/secrets/secret",
  },
} as const satisfies Record<SettingName, { title: string; hint: string; placeholder: string }>;

/** Without TLS the session token can be read on the way; said wherever such a proxy address is typed. */
const PLAIN_PROXY = "Without TLS the session token can be read on the way; private networks only";

/** The line of a typed setting (`SETTING_TEXTS`); `hint` in place of its own quiet line. */
export function SettingRow({
  field,
  value,
  hint = SETTING_TEXTS[field].hint,
  ...rest
}: {
  field: SettingName;
  value: string;
  hint?: string;
  onChange(text: string): void;
  error: string | null;
  disabled: boolean;
  focus?: boolean;
  help?: ReactNode;
  theme: PluginTheme;
}) {
  const plain = field === "proxyUrl" && isPlainHttp(value);
  return (
    <FieldRow
      title={SETTING_TEXTS[field].title}
      hint={plain ? PLAIN_PROXY : hint}
      placeholder={SETTING_TEXTS[field].placeholder}
      value={value}
      {...rest}
    />
  );
}

/** The pieces whose first line stands under a faint line of their own. */
const OWN_LINE: ReadonlySet<unknown> = new Set([Facts, RowMore]);

/**
 * What a row of the settings opens: its lines, each under the faint line of a More panel (L1, L7), which `Facts` draws,
 * also where it holds no fact. So typed values, Paseo's own rows and facts stand apart alike.
 */
export function Opened({ theme, children }: { theme: PluginTheme; children: ReactNode }) {
  return (
    <RowMore actions={[]} theme={theme}>
      {Children.toArray(children).map((child, index) => (
        <View key={isValidElement(child) ? child.key : index}>
          {isValidElement(child) && OWN_LINE.has(child.type) ? null : <Facts facts={[]} theme={theme} />}
          {child}
        </View>
      ))}
    </RowMore>
  );
}

/** The client ID and secret as the tab holds them. */
export interface Pair {
  source: PairSource;
  /** Where they come from while no new ones are typed over them; `typed` where there are none yet. */
  there: PairSource;
  /** Where they are; undefined while it is read, null where it could not be. */
  status: CredentialsStatus | undefined | null;
  /** What was typed, outside React's state, so no state of the app ever holds the secret. */
  typed: TypedPair;
  filled: PairFilled;
  /** Counts how often what was typed was dropped: the fields keep their own text, so each time they are new ones. */
  round: number;
  /** The files that hold them when nothing is typed. */
  files: CredentialFiles;
  /** The saved settings name files of the user's own: the daemon stores a pair only beside them. */
  own: boolean;
  type(key: keyof TypedPair, text: string): void;
  /** Whether new ones are typed over those there are; false also drops what was typed. */
  replace(on: boolean): void;
}

const NOTHING_TYPED: PairFilled = { clientId: false, clientSecret: false };

/** `paths`: the files the settings name; as typed in the form, as saved once connected. */
export function usePair(values: Settings, paths: CredentialFiles): Pair {
  const read = useCredentialStatus(values);
  const status = read.data ?? (read.isError ? null : undefined);
  const typed = useRef<TypedPair>({ clientId: "", clientSecret: "" });
  const [filled, setFilled] = useState(NOTHING_TYPED);
  // The files named when new ones were asked for in their place (`replace`): where others are named since, those count.
  const named = `${paths.clientIdFile}\n${paths.clientSecretFile}`;
  const [replacing, setReplacing] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const over = replacing === named;
  const typing = over || filled.clientId || filled.clientSecret;
  const there = pairSource(paths, status ?? undefined, false);
  const source = over ? "typed" : pairSource(paths, status ?? undefined, typing);
  const replace = useCallback(
    (on: boolean) => {
      Object.assign(typed.current, { clientId: "", clientSecret: "" });
      setFilled(NOTHING_TYPED);
      setRound((n) => n + 1);
      setReplacing(on ? named : null);
    },
    [named],
  );
  // Files named since take the fields away, and with them what was typed: nothing is kept or used out of sight.
  const hidden = typing && source === "files";
  useEffect(() => {
    if (hidden) replace(false);
  }, [hidden, replace]);
  return {
    source,
    there,
    status,
    typed: typed.current,
    filled,
    round,
    files:
      source === "stored" && status
        ? { clientIdFile: status.clientIdFile, clientSecretFile: status.clientSecretFile }
        : { clientIdFile: paths.clientIdFile.trim(), clientSecretFile: paths.clientSecretFile.trim() },
    own: status?.setByHand === true,
    type: (key, text) => {
      typed.current[key] = text;
      const there = text.trim() !== "";
      setFilled((was) => (was[key] === there ? was : { ...was, [key]: there }));
    },
    replace,
  };
}

/** Says that sessions of the old credentials could not be revoked: they stay valid; Infisical can still end them. */
function useUnrevoked() {
  const toast = useToast();
  return useCallback(
    (n: number) => {
      if (n > 0) {
        toast.error(
          `${n === 1 ? "1 session" : `${n} sessions`} of the old credentials couldn't be revoked and stay valid until they expire. Revoke them in the Agent Vault project in Infisical.`,
        );
      }
    },
    [toast],
  );
}

/**
 * Connecting with what is typed (`connect`): what its row says, what stands under a field, and the press. `shown` are
 * the fields the caller draws; what any other is to blame for stands in the row. A press that fails once the tab is left
 * says so in a toast: neither row nor field is there to say it.
 */
function useConnect({
  pair,
  addresses,
  shown,
  idle,
  wrongElsewhere = null,
  write,
  lock,
}: {
  pair: Pair;
  addresses: Addresses;
  shown: readonly ConnectField[];
  idle: ConnectRow;
  /** Why a press can't help yet though nothing is empty, such as another field that is wrong. */
  wrongElsewhere?: string | null;
  write(files: CredentialFiles): Promise<boolean>;
  lock: Lock;
}) {
  const test = useEnteredTest();
  const saveCredentials = useRpc(saveCredentialsRpc);
  const deleteUnused = useRpc(deleteUnusedCredentialsRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const sayUnrevoked = useUnrevoked();
  const inSight = useRef(true);
  useEffect(() => {
    inSight.current = true;
    return () => {
      inSight.current = false;
    };
  }, []);
  const [phase, setPhase] = useState<"Testing…" | "Saving…" | null>(null);
  const typing = pair.source === "typed";
  // The files the pair is read from, as part of what a failed press was about.
  const from = typing ? "typed" : `${pair.files.clientIdFile}\n${pair.files.clientSecretFile}`;
  const [failed, setFailed] = useState<{ trouble: ConnectTrouble; from: string } | null>(null);
  const trouble = failed === null ? null : troubleNow(failed.trouble, failed.from === from, shown);
  const filled = typing
    ? pair.filled
    : { clientId: pair.files.clientIdFile !== "", clientSecret: pair.files.clientSecretFile !== "" };

  const store = async (typed: TypedPair, infisicalUrl: string) => {
    const { clientIdFile, clientSecretFile, unrevoked, storedAt } = await saveCredentials({
      ...typed,
      infisicalUrl,
      ...(pair.own ? { besideOwnFiles: true } : {}),
    }).catch((error: unknown) => {
      // Without its answer the pair may be stored all the same: the tab then shows it (`UnusedRow`).
      void queryClient.invalidateQueries({ queryKey: CREDENTIALS_KEY });
      throw error;
    });
    // Also when the settings can't be saved after this: sessions come from the replaced pair from here on. Files of the
    // user's own stay in use until the settings are.
    if (!pair.own) forgetTest(queryClient);
    sayUnrevoked(unrevoked);
    await queryClient.invalidateQueries({ queryKey: CREDENTIALS_KEY });
    return { clientIdFile, clientSecretFile, storedAt };
  };
  const press = () =>
    void lock(async () => {
      setPhase("Testing…");
      setFailed(null);
      let storedAt: string | null = null;
      const steps: ConnectSteps = {
        test,
        passed: () => setPhase("Saving…"),
        store: async (typed, infisicalUrl) => {
          const { storedAt: at, ...files } = await store(typed, infisicalUrl);
          storedAt = at;
          return files;
        },
        write,
        takeBack: async () => {
          // One that stays, as the settings name it after all or no answer came, the tab shows (`UnusedRow`).
          if (storedAt !== null) await deleteUnused({ storedAt }).catch(() => undefined);
          void queryClient.invalidateQueries({ queryKey: CREDENTIALS_KEY });
        },
      };
      const { trouble, stored } = await connect(
        addresses,
        typing ? pair.typed : pair.files,
        steps,
        pair.there === "files",
      );
      if (stored !== null) pair.replace(false);
      if (trouble === null) forgetTest(queryClient);
      else if (!inSight.current) toast.error(awayText(idle, trouble));
      setFailed(trouble && { trouble, from });
      setPhase(null);
    });
  return {
    row: connectRow(trouble, connectLacks(addresses, filled) ?? wrongElsewhere, idle),
    /** What a press does right now, null while none runs. */
    phase,
    press,
    /** What is wrong with one of these fields. */
    wrong: (...fields: ConnectField[]) =>
      trouble !== null && trouble.field !== null && fields.includes(trouble.field) ? trouble.text : null,
    /** A field was typed in: what was wrong with it is so no longer. */
    touched: (field: ConnectField | null) =>
      setFailed((was) => (field === null || was?.trouble.field === field ? null : was)),
  };
}

const PAIR_FIELDS: readonly ConnectField[] = ["clientId", "clientSecret"];

/**
 * What still holds of why the last press failed: nothing where the client ID or secret was to blame and they come from
 * elsewhere now (`sameFiles` false). What a field that is not `shown` is to blame for stands in the row.
 */
function troubleNow(
  trouble: ConnectTrouble,
  sameFiles: boolean,
  shown: readonly ConnectField[],
): ConnectTrouble | null {
  if (trouble.field === null) return trouble;
  if (!sameFiles && PAIR_FIELDS.includes(trouble.field)) return null;
  return shown.includes(trouble.field) ? trouble : { ...trouble, field: null, text: trouble.alone };
}

type Connecting = ReturnType<typeof useConnect>;

/**
 * A pair stored in the app that the settings don't name, as a press cut off before it wrote them leaves it: nobody knows
 * whether it is still wanted, so it stays until it is deleted here or new ones are stored in its place.
 */
function UnusedRow({
  storedAt,
  lock,
  locked,
  theme,
}: {
  storedAt: string;
  lock: Lock;
  locked: boolean;
  theme: PluginTheme;
}) {
  const deleteUnused = useRpc(deleteUnusedCredentialsRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const remove = async (): Promise<boolean> => {
    let gone = false;
    await lock(async () => {
      try {
        gone = (await deleteUnused({ storedAt })).removed;
        if (!gone) toast.error("Not deleted: the settings or the stored credentials have changed meanwhile.");
      } catch (error) {
        toast.error(messageOf(error));
      }
      await queryClient.invalidateQueries({ queryKey: CREDENTIALS_KEY });
    });
    return gone;
  };
  return (
    <RemoveRow
      label="Stored, but not in use"
      hint={`A client ID and secret stored on ${storedAtText(storedAt)}`}
      dialog={DELETE_UNUSED}
      disabled={locked}
      write={remove}
      theme={theme}
    />
  );
}

/** How the lines for the client ID and secret look where they stand. */
interface PairLook {
  /** Of the buttons: normal in the form, small in what a row opens. */
  size: "normal" | "small";
  /** What the line of files the user manages says. */
  ownHint: string;
  /** New ones can be typed in place of files the user manages: once connected, beside the lines of their paths. */
  overOwn: boolean;
  /** What tells more under each field; only the form that connects does. */
  help?(field: "clientId" | "clientSecret"): ReactNode;
  lock: Lock;
  locked: boolean;
  theme: PluginTheme;
}

/** The line that says where the client ID and secret are while no new ones are typed; null where there are none yet. */
function thereLine({ there, status }: Pair, ownHint: string): { title: string; hint: string } | null {
  if (there === "typed") return null;
  const title = "Client ID and secret";
  if (there === "stored") return { title, hint: "Stored in files only the daemon user can read" };
  if (status) return { title: "Files you manage", hint: ownHint };
  return { title, hint: status === null ? NOT_READ : "Loading…" };
}

const PAIR_TITLES = { clientId: "Client ID", clientSecret: "Client secret" } as const;

/** The lines for the client ID and secret, by where they come from; a list, so the lines between them are drawn. */
function pairLines(
  pair: Pair,
  connecting: Connecting,
  { size, ownHint, overOwn, help, lock, locked, theme }: PairLook,
): ReactElement[] {
  const { source, there, status } = pair;
  const typing = source === "typed";
  const line = thereLine(pair, ownHint);
  return [
    ...(line !== null
      ? [
          <TypedLine
            key="there"
            {...line}
            error={typing ? null : connecting.wrong("clientId", "clientSecret")}
            theme={theme}
          >
            {there === "stored" || (overOwn && status) ? (
              <Button
                size={size}
                label={typing ? "Cancel" : "Replace"}
                disabled={locked}
                onPress={() => {
                  pair.replace(!typing);
                  connecting.touched(null);
                }}
                theme={theme}
              />
            ) : null}
          </TypedLine>,
        ]
      : []),
    // While new ones are typed it is theirs that a press puts there.
    ...(there === "files" && !typing && status?.unused && status.storedAt !== null
      ? [<UnusedRow key="unused" storedAt={status.storedAt} lock={lock} locked={locked} theme={theme} />]
      : []),
    ...(typing
      ? [
          <FieldRow
            key={`clientId-${pair.round}`}
            title={PAIR_TITLES.clientId}
            hint="Of the machine identity, Universal Auth"
            placeholder="e.g. 2f9c41d0-1b7e-…"
            error={connecting.wrong("clientId")}
            onChange={(text) => {
              pair.type("clientId", text);
              connecting.touched("clientId");
            }}
            disabled={locked}
            focus={line !== null}
            help={help?.("clientId")}
            theme={theme}
          />,
          <FieldRow
            key={`clientSecret-${pair.round}`}
            title={PAIR_TITLES.clientSecret}
            hint="Kept in a file only the daemon user can read"
            secret
            error={connecting.wrong("clientSecret")}
            onChange={(text) => {
              pair.type("clientSecret", text);
              connecting.touched("clientSecret");
            }}
            disabled={locked}
            help={help?.("clientSecret")}
            theme={theme}
          />,
        ]
      : []),
  ];
}

/** What the form that connects says of Infisical: first what has to be there, then at each value where it stands. */
const CONNECT_TEXTS = {
  lead: "You need three things in Infisical first: an Agent Vault project, a running proxy, and a machine identity with access to a bundle or a service.",
  /** The Project ID's quiet line in the form, which takes the project's address too. */
  projectId: "The ID, or the address of the project in Infisical",
  /** That of both fields a pasted address filled in. */
  taken: "Taken from the address you pasted",
  open: "Open Infisical",
  notOpened: "The page didn't open. Try again.",
  help: {
    infisicalUrl:
      "The address you open Infisical at, without anything after the host. The cloud has app.infisical.com for the US and eu.infisical.com for the EU.",
    projectId:
      "It stands on the project's Settings page. Or copy the address of any page of the project and paste it here, which fills in the URL too.",
    clientId:
      "Open the machine identity on the project's Access Control page, then Universal Auth. It needs the role Member and access to a bundle or a service.",
    clientSecret: "In the same place, press Add Client Secret. Infisical shows it only once.",
    proxyUrl:
      "The computer your proxy runs on, with port 17323 unless you changed it. Infisical's Proxies page says whether it runs, not its address.",
  } satisfies Record<ConnectField, string>,
} as const;

/**
 * Where a value stands in Infisical, behind its field's Details row, with the way there. The way is Infisical itself, as
 * typed: a page of the project has an address only with the organization's ID, which the settings don't know.
 */
function FieldHelp({ field, infisicalUrl, theme }: { field: ConnectField; infisicalUrl: string; theme: PluginTheme }) {
  const toast = useToast();
  const about = field === "clientId" || field === "clientSecret" ? PAIR_TITLES[field] : SETTING_TEXTS[field].title;
  return (
    <LearnMore about={about} theme={theme}>
      <Prose lines={[CONNECT_TEXTS.help[field]]} theme={theme}>
        {field === "infisicalUrl" || infisicalPage(infisicalUrl) === null ? null : (
          <View style={{ flexDirection: "row" }}>
            <Button
              size="small"
              label={CONNECT_TEXTS.open}
              icon="ExternalLink"
              onPress={() =>
                void openInfisical(infisicalUrl, openExternalUrl)?.catch(() => toast.error(CONNECT_TEXTS.notOpened))
              }
              theme={theme}
            />
          </View>
        )}
      </Prose>
    </LearnMore>
  );
}

/** The last line of what is typed: what the button (`children`) does, or what became of the last press. */
function ConnectLine({ row, theme, children }: { row: ConnectRowView; theme: PluginTheme; children: ReactNode }) {
  return (
    <TypedLine title={row.title} hint={row.line} error={row.wrong ? row.line : null} theme={theme}>
      {children}
    </TypedLine>
  );
}

/**
 * The form that connects Agent Vault: the five values and one press that tests them all and only then saves
 * (`connect`). It stands in the tab while anything the connection needs is missing.
 */
export function ConnectForm({
  addresses,
  saved,
  edit,
  pair,
  wrongElsewhere,
  write,
  lock,
  locked,
  theme,
}: {
  /** As typed. */
  addresses: Addresses;
  /** The saved ones: one that can't work, such as of an earlier version, is marked before any press. */
  saved: Addresses;
  edit(field: keyof Addresses): (text: string) => void;
  pair: Pair;
  wrongElsewhere: string | null;
  /** Writes everything typed with these files; false when it could not be written. */
  write(files: CredentialFiles): Promise<boolean>;
  lock: Lock;
  /** Something is written, also by a page closed meanwhile. */
  locked: boolean;
  theme: PluginTheme;
}) {
  const toast = useToast();
  const connecting = useConnect({
    pair,
    addresses,
    shown: CONNECT_FIELDS,
    idle: CONNECT_ROWS.connect,
    wrongElsewhere,
    write,
    lock,
  });
  const { row, phase, press, wrong, touched } = connecting;
  // What a pasted address filled in; over with the next edit of either field.
  const [taken, setTaken] = useState<ProjectAddress | null>(null);
  const isTaken =
    taken !== null && taken.infisicalUrl === addresses.infisicalUrl && taken.projectId === addresses.projectId;
  const help = (field: ConnectField) => <FieldHelp field={field} infisicalUrl={addresses.infisicalUrl} theme={theme} />;
  const enter = (field: keyof Addresses, text: string) => {
    const found = field === "proxyUrl" ? null : projectAddress(text);
    if (field !== "proxyUrl") setTaken(found);
    if (found === null) {
      edit(field)(text);
      touched(field);
      return;
    }
    edit("infisicalUrl")(found.infisicalUrl);
    edit("projectId")(found.projectId);
    touched(null);
  };
  const hintOf = (field: keyof Addresses) => {
    if (field !== "proxyUrl" && isTaken) return CONNECT_TEXTS.taken;
    return field === "projectId" ? CONNECT_TEXTS.projectId : undefined;
  };
  const address = (field: keyof Addresses) => (
    <SettingRow
      field={field}
      value={addresses[field]}
      hint={hintOf(field)}
      onChange={(text) => enter(field, text)}
      help={help(field)}
      error={wrong(field) ?? savedProblem(field, addresses, saved)}
      disabled={locked}
      theme={theme}
    />
  );
  const openGuide = () =>
    void openDocs(SETUP_GUIDE_URL, openExternalUrl)?.catch(() => toast.error(CONNECT_TEXTS.notOpened));
  return (
    <Section
      title="Connect Agent Vault"
      action={{ label: "Setup Guide", icon: "ExternalLink", onPress: openGuide }}
      theme={theme}
    >
      <AttentionCard lines="paseo" theme={theme}>
        <Prose lines={[CONNECT_TEXTS.lead]} theme={theme} />
        {address("infisicalUrl")}
        {address("projectId")}
        {pairLines(pair, connecting, {
          size: "normal",
          ownHint: "Client ID and secret are read from the files named under More settings",
          overOwn: false,
          help,
          lock,
          locked,
          theme,
        })}
        {address("proxyUrl")}
        <ConnectLine row={row} theme={theme}>
          <Button
            kind="main"
            label={row.button}
            // Locked without a press here: one of a page closed meanwhile is still saving.
            work={{ word: phase ?? "Saving…", now: locked }}
            disabled={row.disabled}
            onPress={press}
            theme={theme}
          />
        </ConnectLine>
      </AttentionCard>
    </Section>
  );
}

/**
 * What the Credentials row opens once Agent Vault is connected: where they are, new ones in their place (tested before
 * they replace anything), and deleting the stored ones. `paths` are the lines for files the user manages; they and the
 * fields for new ones never stand together, so no press saves the one and drops the other.
 */
export function CredentialsPart({
  values,
  pair,
  update,
  write,
  lock,
  locked,
  paths,
  pathsTyped,
  theme,
}: {
  values: Settings;
  pair: Pair;
  update: Update;
  /** Puts these files into the settings; false when they could not be written. */
  write(files: CredentialFiles): Promise<boolean>;
  lock: Lock;
  locked: boolean;
  paths: ReactNode;
  /** One of the paths is typed and not saved yet. */
  pathsTyped: boolean;
  theme: PluginTheme;
}) {
  const deleteCredentials = useRpc(deleteCredentialsRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const sayUnrevoked = useUnrevoked();
  const { source, there, status } = pair;
  const own = there === "files";
  const connecting = useConnect({
    pair,
    addresses: values,
    shown: PAIR_FIELDS,
    idle: own ? CONNECT_ROWS.instead : CONNECT_ROWS.replace,
    write,
    lock,
  });

  /** Deletes the stored credentials; true once they are gone, also when the settings still point at them (a toast says so). */
  const remove = async (): Promise<boolean> => {
    let gone = false;
    await lock(async () => {
      try {
        const deleted = await deleteCredentials({});
        gone = true;
        sayUnrevoked(deleted.unrevoked);
        // Only paths that point at the stored files are cleared.
        const cleared = await update((v) =>
          !status || v.clientIdFile !== status.clientIdFile || v.clientSecretFile !== status.clientSecretFile
            ? v
            : { ...v, clientIdFile: "", clientSecretFile: "" },
        );
        if (!cleared)
          toast.error(
            "Deleted, but the settings still name the files. Enter new credentials to put others in their place.",
          );
      } catch (error) {
        toast.error(messageOf(error));
      }
      await queryClient.invalidateQueries({ queryKey: CREDENTIALS_KEY });
    });
    return gone;
  };

  const { row, phase, press } = connecting;
  const typing = source === "typed";
  const infisical = hostOf(values.infisicalUrl);
  return (
    <Opened theme={theme}>
      {own && !typing ? null : (
        <Facts
          facts={[
            ...(there === "stored" && status?.storedAt
              ? [
                  { label: "Stored", value: storedAtText(status.storedAt) },
                  { label: "Folder", value: status.dir },
                ]
              : []),
            // Which Infisical a secret goes to is said before it is typed.
            {
              label: "Infisical",
              value: typing ? `${infisical}. To use another, change the URL under Connection first.` : infisical,
            },
          ]}
          theme={theme}
        />
      )}
      {pairLines(pair, connecting, {
        size: "small",
        ownHint: pathsTyped
          ? "Save or discard the changed paths first"
          : typing
            ? "In use until the new ones are stored"
            : "Client ID and secret are read from these files",
        overOwn: true,
        lock,
        locked: locked || pathsTyped,
        theme,
      })}
      {pathsTyped || (own && !typing) ? paths : null}
      {typing ? (
        <ConnectLine row={row} theme={theme}>
          <Button
            size="small"
            label={row.button}
            work={{ word: phase ?? "Testing…", now: phase !== null }}
            disabled={row.disabled || locked}
            onPress={press}
            theme={theme}
          />
        </ConnectLine>
      ) : own ? null : (
        <RemoveRow
          label="Delete"
          hint="Deletes both files and revokes this host's sessions"
          dialog={DELETE_CREDENTIALS}
          disabled={locked}
          write={remove}
          theme={theme}
        />
      )}
    </Opened>
  );
}
