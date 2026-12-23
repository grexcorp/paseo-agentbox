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
  saveCredentialsRpc,
  type ConnectField,
  type CredentialsStatus,
} from "../shared/rpc";
import { credentialsUsedWith, type Settings } from "../shared/settings";
import { messageOf } from "../shared/one-line";
import { yearClock } from "./clock";
import { quietTextColor } from "./colors";
import { useEnteredTest } from "./connection-test";
import {
  connect,
  CONNECT_ROWS,
  connectLacks,
  connectRow,
  credentialsReplaced,
  hostOf,
  NOT_READ,
  pairSource,
  storeOver,
  withFiles,
  type Addresses,
  type ConnectRowView,
  type ConnectTrouble,
  type CredentialFiles,
  type PairFilled,
  type PairSource,
  type TypedPair,
} from "./connection-state";
import type { Field as SettingName } from "./draft";
import { RowMore, Section } from "./list";
import { RemoveRow, type RemoveDialog } from "./remove-row";
import { openDocs, SETUP_GUIDE_URL } from "./setup-view";
import { ROW_PADDING, SPACE } from "./shapes";
import { AttentionCard, Button, Facts, usePhone } from "./visuals";
import { Field, grow, Words } from "./words";

const CREDENTIALS_KEY = ["agentbox", "credentials"];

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
  theme: PluginTheme;
}) {
  const phone = usePhone();
  return (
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
    hint: "In Infisical under Project Settings",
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
  caFile: {
    title: "Proxy CA file, as agents see it",
    hint: "Empty: fetched from the proxy. A path here is not checked.",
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

/** The line of a typed setting (`SETTING_TEXTS`). */
export function SettingRow({
  field,
  value,
  ...rest
}: {
  field: SettingName;
  value: string;
  onChange(text: string): void;
  error: string | null;
  disabled: boolean;
  focus?: boolean;
  theme: PluginTheme;
}) {
  const plain = field === "proxyUrl" && value.trim().toLowerCase().startsWith("http://");
  return (
    <FieldRow
      title={SETTING_TEXTS[field].title}
      hint={plain ? PLAIN_PROXY : SETTING_TEXTS[field].hint}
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
  /** Where they are; undefined while it is read, null where it could not be. */
  status: CredentialsStatus | undefined | null;
  /** What was typed, outside React's state, so no state of the app ever holds the secret. */
  typed: TypedPair;
  filled: PairFilled;
  /** Counts how often what was typed was dropped: the fields keep their own text, so each time they are new ones. */
  round: number;
  /** The files that hold them when nothing is typed. */
  files: CredentialFiles;
  /** The files of the user's own that the saved settings name: while they do, the daemon stores no pair (`storeOver`). */
  own: CredentialFiles | null;
  type(key: keyof TypedPair, text: string): void;
  /** Whether new ones are typed over the stored ones; false also drops what was typed. */
  replace(on: boolean): void;
}

const NOTHING_TYPED: PairFilled = { clientId: false, clientSecret: false };

/** `paths`: the files the settings name, as typed. */
export function usePair(values: Settings, paths: CredentialFiles): Pair {
  const read = useCredentialStatus(values);
  const status = read.data ?? (read.isError ? null : undefined);
  const typed = useRef<TypedPair>({ clientId: "", clientSecret: "" });
  const [filled, setFilled] = useState(NOTHING_TYPED);
  const [replacing, setReplacing] = useState(false);
  const [round, setRound] = useState(0);
  const typing = replacing || filled.clientId || filled.clientSecret;
  const source = pairSource(paths, status ?? undefined, typing);
  const replace = useCallback((on: boolean) => {
    Object.assign(typed.current, { clientId: "", clientSecret: "" });
    setFilled(NOTHING_TYPED);
    setRound((n) => n + 1);
    setReplacing(on);
  }, []);
  // Files named since take the fields away, and with them what was typed: nothing is kept or used out of sight.
  const hidden = typing && source === "files";
  useEffect(() => {
    if (hidden) replace(false);
  }, [hidden, replace]);
  return {
    source,
    status,
    typed: typed.current,
    filled,
    round,
    files:
      source === "stored" && status
        ? { clientIdFile: status.clientIdFile, clientSecretFile: status.clientSecretFile }
        : { clientIdFile: paths.clientIdFile.trim(), clientSecretFile: paths.clientSecretFile.trim() },
    own:
      status?.setByHand === true
        ? { clientIdFile: values.clientIdFile, clientSecretFile: values.clientSecretFile }
        : null,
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
          `${n === 1 ? "1 session" : `${n} sessions`} of the old credentials could not be revoked and stay valid until they expire. Revoke them in the Agent Vault project in Infisical.`,
        );
      }
    },
    [toast],
  );
}

/**
 * Connecting with what is typed (`connect`): what its row says, what stands under a field, and the press. `shown` are
 * the fields the caller draws; what any other is to blame for stands in the row.
 */
function useConnect({
  pair,
  addresses,
  shown,
  idle,
  wrongElsewhere = null,
  update,
  write,
  lock,
}: {
  pair: Pair;
  addresses: Addresses;
  shown: readonly ConnectField[];
  idle: (typeof CONNECT_ROWS)[keyof typeof CONNECT_ROWS];
  /** Why a press can't help yet though nothing is empty, such as another field that is wrong. */
  wrongElsewhere?: string | null;
  update: Update;
  write(files: CredentialFiles): Promise<boolean>;
  lock: Lock;
}) {
  const test = useEnteredTest();
  const saveCredentials = useRpc(saveCredentialsRpc);
  const queryClient = useQueryClient();
  const sayUnrevoked = useUnrevoked();
  const [phase, setPhase] = useState<"Testing…" | "Saving…" | null>(null);
  const typing = pair.source === "typed";
  // The files the pair is read from, as part of what a failed press was about.
  const from = typing ? "typed" : `${pair.files.clientIdFile}\n${pair.files.clientSecretFile}`;
  const [failed, setFailed] = useState<{ trouble: ConnectTrouble; from: string } | null>(null);
  const trouble = failed === null ? null : troubleNow(failed.trouble, failed.from === from, shown);
  const filled = typing
    ? pair.filled
    : { clientId: pair.files.clientIdFile !== "", clientSecret: pair.files.clientSecretFile !== "" };

  const store = (typed: TypedPair): Promise<CredentialFiles> => {
    const put = async () => {
      const { clientIdFile, clientSecretFile, unrevoked } = await saveCredentials({ ...typed });
      // Also when the settings can't be saved after this: sessions come from the replaced pair from here on.
      credentialsReplaced(queryClient);
      sayUnrevoked(unrevoked);
      await queryClient.invalidateQueries({ queryKey: CREDENTIALS_KEY });
      return { clientIdFile, clientSecretFile };
    };
    if (!pair.status || pair.own === null) return put();
    return storeOver(pair.own, pair.status, (files) => update((v) => withFiles(v, files)), put);
  };
  const press = () =>
    void lock(async () => {
      setPhase("Testing…");
      setFailed(null);
      const passed = () => setPhase("Saving…");
      const end = await connect(addresses, typing ? pair.typed : pair.files, { test, passed, store, write });
      if (end.stored !== null) pair.replace(false);
      setFailed(end.trouble && { trouble: end.trouble, from });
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
  return shown.includes(trouble.field) ? trouble : { ...trouble, field: null };
}

type Connecting = ReturnType<typeof useConnect>;

/**
 * The lines for the client ID and secret, by where they come from; a list, so the lines between them are drawn. `size`
 * is that of the buttons where they stand: normal in the form, small in what a row opens.
 */
function pairLines(
  pair: Pair,
  connecting: Connecting,
  size: "normal" | "small",
  locked: boolean,
  theme: PluginTheme,
): ReactElement[] {
  const { source, status } = pair;
  const filesWrong = source === "typed" ? null : connecting.wrong("clientId", "clientSecret");
  if (source === "files") {
    return [
      <TypedLine
        key="files"
        title={status ? "Files you manage" : "Client ID and secret"}
        hint={
          status
            ? "Client ID and secret are read from the files named under More settings"
            : status === null
              ? NOT_READ
              : "Loading…"
        }
        error={filesWrong}
        theme={theme}
      />,
    ];
  }
  const stored = (status?.storedAt ?? null) !== null;
  const typing = source === "typed";
  return [
    ...(stored
      ? [
          <TypedLine
            key="stored"
            title="Client ID and secret"
            hint="Stored in files only the daemon user can read"
            error={filesWrong}
            theme={theme}
          >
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
          </TypedLine>,
        ]
      : []),
    ...(typing
      ? [
          <FieldRow
            key={`clientId-${pair.round}`}
            title="Client ID"
            hint="Of the machine identity, Universal Auth"
            placeholder="e.g. 2f9c41d0-1b7e-…"
            error={connecting.wrong("clientId")}
            onChange={(text) => {
              pair.type("clientId", text);
              connecting.touched("clientId");
            }}
            disabled={locked}
            focus={stored}
            theme={theme}
          />,
          <FieldRow
            key={`clientSecret-${pair.round}`}
            title="Client secret"
            hint="Kept in a file only the daemon user can read"
            secret
            error={connecting.wrong("clientSecret")}
            onChange={(text) => {
              pair.type("clientSecret", text);
              connecting.touched("clientSecret");
            }}
            disabled={locked}
            theme={theme}
          />,
        ]
      : []),
  ];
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
  edit,
  pair,
  wrongElsewhere,
  update,
  write,
  lock,
  locked,
  theme,
}: {
  /** As typed. */
  addresses: Addresses;
  edit(field: keyof Addresses): (text: string) => void;
  pair: Pair;
  wrongElsewhere: string | null;
  update: Update;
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
    update,
    write,
    lock,
  });
  const { row, phase, press, wrong, touched } = connecting;
  const address = (field: keyof Addresses) => (
    <SettingRow
      field={field}
      value={addresses[field]}
      onChange={(text) => {
        edit(field)(text);
        touched(field);
      }}
      error={wrong(field)}
      disabled={locked}
      theme={theme}
    />
  );
  const openGuide = () =>
    void openDocs(SETUP_GUIDE_URL, openExternalUrl)?.catch(() => toast.error("The page could not be opened"));
  return (
    <Section
      title="Connect Agent Vault"
      action={{ label: "Setup Guide", icon: "ExternalLink", onPress: openGuide }}
      theme={theme}
    >
      <AttentionCard lines="paseo" theme={theme}>
        {address("infisicalUrl")}
        {address("projectId")}
        {pairLines(pair, connecting, "normal", locked, theme)}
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
 * they replace anything), and deleting them. `paths` are the lines for files the user manages.
 */
export function CredentialsPart({
  values,
  pair,
  update,
  write,
  lock,
  locked,
  paths,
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
  theme: PluginTheme;
}) {
  const deleteCredentials = useRpc(deleteCredentialsRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const sayUnrevoked = useUnrevoked();
  const { source, status } = pair;
  const connecting = useConnect({
    pair,
    addresses: values,
    shown: PAIR_FIELDS,
    idle: CONNECT_ROWS.replace,
    update,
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

  if (source === "files") return <Opened theme={theme}>{paths}</Opened>;
  const { row, phase, press } = connecting;
  const typing = source === "typed";
  return (
    <Opened theme={theme}>
      <Facts
        facts={[
          ...(status?.storedAt
            ? [
                { label: "Stored", value: storedAtText(status.storedAt) },
                { label: "Folder", value: status.dir },
              ]
            : []),
          // Which Infisical a secret goes to is said before it is typed.
          {
            label: "Infisical",
            value: typing ? credentialsUsedWith(values.infisicalUrl) : hostOf(values.infisicalUrl),
          },
        ]}
        theme={theme}
      />
      {pairLines(pair, connecting, "small", locked, theme)}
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
      ) : (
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
