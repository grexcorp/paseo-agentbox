import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { importedSchema } from "./settings";

/** Whether a service token is set, and whether the private folder can hold one. Never the token. */
export const tokenStatusRpc = defineRpc({
  name: "agent-vault.sb.token.status",
  input: z.object({}),
  output: z.object({ set: z.boolean(), usable: z.boolean() }),
});

/**
 * Sets or replaces the service token. The token travels in this call only: the server stores its
 * SHA-256 hash in the private folder and never sends it back or logs it.
 */
export const setTokenRpc = defineRpc({
  name: "agent-vault.sb.token.set",
  input: z.object({ token: z.string().trim().min(1).max(4096) }),
  output: z.object({ set: z.literal(true) }),
});

/**
 * Why the stage-2 listener is not listening; `missing`, `address` and `port` are the listener's
 * `TargetProblem`. The one list of reasons: the server's type is derived from it.
 */
export const NOT_LISTENING_REASONS = [
  "store-refused",
  "keys-refused",
  "settings-unread",
  "settings-invalid",
  "missing",
  "address",
  "port",
  "bind-failed",
  "apply-failed",
] as const;

export type NotListeningReason = (typeof NOT_LISTENING_REASONS)[number];

/**
 * Whether the part tries a failed bind again by itself (the port in use, `EADDRINUSE`, which Switchboard may still
 * hold, or a failure without a code): until the bind works, without a change of the settings. The one rule the part's
 * retry (`leftTaken` in `server/switchboard/stage2.ts`) and the client's comparison (`listenerFit`) go by.
 */
export const bindRetried = (code: string | null): boolean => code === null || code === "EADDRINUSE";

/**
 * The stage-2 listener as the plugin last applied the settings: not applied yet (`pending`), not here (the job is not
 * this plugin's on this host), off (messages between projects are off), listening on an address and port, or not
 * listening for one reason (a failed bind with the system error code only, never an error message). Read from memory
 * once the applies under way have ended; `text` is the fixed line the settings screen shows.
 */
export const listenerStatusRpc = defineRpc({
  name: "agent-vault.sb.listener.status",
  input: z.object({}),
  output: z.discriminatedUnion("state", [
    z.object({ state: z.literal("pending"), text: z.string() }),
    z.object({ state: z.literal("not-here"), text: z.string() }),
    z.object({ state: z.literal("off"), text: z.string() }),
    z.object({ state: z.literal("listening"), address: z.string(), port: z.number().int(), text: z.string() }),
    z.object({ state: z.literal("not-listening"), reason: z.enum(NOT_LISTENING_REASONS), code: z.string().nullable(), text: z.string() }),
  ]),
});

/**
 * Paseo's lists for the pair rules on the settings screen: the projects (by project ID), sorted by
 * name, and the enabled providers with their models and modes, read through the host's Paseo API.
 */
export const listsRpc = defineRpc({
  name: "agent-vault.sb.lists",
  input: z.object({}),
  output: z.object({
    projects: z.array(z.object({ projectId: z.string(), name: z.string(), rootPath: z.string() })),
    providers: z.array(
      z.object({
        provider: z.string(),
        label: z.string(),
        models: z.array(z.object({ id: z.string(), label: z.string(), isDefault: z.boolean() })),
        modes: z.array(z.object({ id: z.string(), label: z.string() })),
      }),
    ),
  }),
});
export type Lists = z.output<typeof listsRpc.output>;

/** Why a pair rule cannot work, as Paseo's lists show it now. */
export const PAIR_NOTE_KINDS = ["from-unlisted", "to-unlisted", "to-name-shared", "to-no-root", "provider-not-offered", "model-not-offered"] as const;
export type PairNoteKind = (typeof PAIR_NOTE_KINDS)[number];

/**
 * Each pair rule of the settings, in their order, with a note for every reason it cannot work,
 * checked against the lists `listsRpc` gives the form: a project Paseo does not list, a target
 * without a root path, a provider or model the form does not offer. Information only; fails when the
 * settings or Paseo's lists cannot be read, and then no rule has a note.
 */
export const pairNotesRpc = defineRpc({
  name: "agent-vault.sb.pair-notes",
  input: z.object({}),
  output: z.object({
    rules: z.array(
      z.object({
        rule: z.object({ fromProject: z.string(), toProject: z.string(), provider: z.string(), model: z.string(), mode: z.string() }),
        notes: z.array(z.object({ kind: z.enum(PAIR_NOTE_KINDS), text: z.string() })),
      }),
    ),
  }),
});
export type PairNotes = z.output<typeof pairNotesRpc.output>["rules"];

/** The most replies a thread takes. */
export const REPLY_LIMIT = 5;
/** How many days a thread takes replies, from the message. */
export const THREAD_DAYS = 7;

/** A message agent's state on the threads screen. */
export const THREAD_STATES = ["working", "waiting", "done", "error", "archived"] as const;
/** An origin agent's state on the threads screen. */
export const ORIGIN_STATES = ["open", "archived", "gone", "unknown"] as const;

/**
 * The threads screen's read: the threads of the last 7 days, newest first, each with
 * its message agent, projects (a name only while Paseo lists the project), origin agent, the record's
 * creation time, the replies left, whether it is done, and both agents' states. Never a message or reply
 * text. Fails when Paseo's agent list cannot be read completely or the private folder cannot be used.
 */
export const threadsRpc = defineRpc({
  name: "agent-vault.sb.threads",
  input: z.object({}),
  output: z.object({
    threads: z.array(
      z.object({
        agentId: z.string(),
        title: z.string().nullable(),
        fromProject: z.object({ id: z.string(), name: z.string().nullable() }),
        toProject: z.object({ id: z.string(), name: z.string().nullable() }),
        fromAgent: z.string(),
        created: z.string(),
        repliesLeft: z.number(),
        done: z.boolean(),
        state: z.enum(THREAD_STATES),
        origin: z.enum(ORIGIN_STATES),
      }),
    ),
  }),
});
export type ThreadRow = z.output<typeof threadsRpc.output>["threads"][number];

/**
 * The agent schedules (stage 3) as one `paseo schedule ls --json` shows them: every schedule whose mark
 * verifies, with the project its mark names (whether or not Paseo lists that project, the settings
 * name it or stage 3 is on for it), that Paseo has not completed, with name (without the mark), cron,
 * time zone, next run and status from the list, the expiry from the mark, and whether stage 3 is on
 * for the project now (`stage3On`); whether the private folder that holds the secret the marks are
 * signed with can be used; and whether Paseo's list could be read (if not, there are no rows). Fails
 * when the settings cannot be read; Paseo's project list is not read. Never a prompt: the plugin reads
 * none.
 */
export const agentSchedulesRpc = defineRpc({
  name: "agent-vault.sb.agent-schedules",
  input: z.object({}),
  output: z.object({
    schedules: z.array(
      z.object({
        id: z.string(),
        projectId: z.string(),
        expiresAt: z.string(),
        name: z.string().nullable(),
        cron: z.string().nullable(),
        timezone: z.string().nullable(),
        nextRunAt: z.string().nullable(),
        status: z.string().nullable(),
        stage3On: z.boolean(),
      }),
    ),
    usable: z.boolean(),
    listed: z.boolean(),
  }),
});
export type AgentScheduleRow = z.output<typeof agentSchedulesRpc.output>["schedules"][number];

/**
 * The `data` kind of the push about a schedule an agent set up: the client opens the tab `SCHEDULE_PUSH_TAB`
 * names for it (`openPushTab` in client/nav.tsx). Any other push opens what its own target says.
 */
export const SCHEDULE_PUSH_KIND = "agent-schedule";

/** Deletes one agent schedule, as Paseo's list shows it now with a valid mark, through Paseo's CLI. Any other ID is refused. */
export const deleteAgentScheduleRpc = defineRpc({
  name: "agent-vault.sb.agent-schedules.delete",
  input: z.object({ id: z.string().min(1).max(200) }),
  output: z.object({ deleted: z.literal(true) }),
});

/** How many of a schedule's newest runs the schedule list gives the results of; the page asks about silent once all reported. */
export const RECENT_RUNS = 5;

/** How many days back the schedule list reads runs: what is older is not seen, silent runs included. */
export const RUNS_BACK_DAYS = 35;
export const RUNS_BACK_MS = RUNS_BACK_DAYS * 24 * 60 * 60 * 1000;

/**
 * A schedule's last run on the schedule list: when its run agent was created, else when Paseo ended the run (its
 * `lastRunAt`), and its result when one is known.
 */
const scheduleRun = z.object({ at: z.string(), result: z.enum(["report", "nothing", "running", "error", "unchecked"]).nullable() });
export type ScheduleRun = z.output<typeof scheduleRun>;

/**
 * Whether a listed schedule is an agent schedule: its mark verifies (`yes`), it carries none or one that does not verify
 * (`no`), or it carries a mark that could not be checked, since the private folder that holds the secret the marks are
 * signed with cannot be used (`unchecked`).
 */
export const SCHEDULE_AGENT = ["yes", "no", "unchecked"] as const;
export type ScheduleAgent = (typeof SCHEDULE_AGENT)[number];

/**
 * The schedule list: every schedule `paseo schedule ls --json` lists, in Paseo's order,
 * with its name (without a mark that verifies or could not be checked), whether it is an agent schedule, its project, cadence, status,
 * next run, last run, the results of its last five runs, newest first, and when its newest silent run of those 35 days
 * started; whether the list was read (no schedules when not) and whether the runs were (no projects from runs and no
 * results when not). Never a prompt or a run's answer.
 */
export const schedulesRpc = defineRpc({
  name: "agent-vault.sb.schedules",
  input: z.object({}),
  output: z.object({
    listed: z.boolean(),
    runsRead: z.boolean(),
    schedules: z.array(
      z.object({
        id: z.string(),
        name: z.string().nullable(),
        agent: z.enum(SCHEDULE_AGENT),
        project: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
        cron: z.string().nullable(),
        timezone: z.string().nullable(),
        everyMs: z.number().nullable(),
        status: z.string().nullable(),
        nextRunAt: z.string().nullable(),
        lastRun: scheduleRun.nullable(),
        recent: z.array(scheduleRun.shape.result),
        lastSilentAt: z.string().nullable(),
      }),
    ),
  }),
});
export type ScheduleListRow = z.output<typeof schedulesRpc.output>["schedules"][number];

/**
 * Why an agent opened in a project gets no instructions: messages between projects are off (`messages-off`), no address
 * for agents is set (`no-address`), allowed routes start or end there but no message reaches where they lead (a name
 * Paseo lists for another project too, no root path, or a name the text can't give; `no-target`), or no allowed route
 * starts or ends there and agent schedules are off for it (`nothing`).
 */
export const INSTRUCTIONS_NONE = ["messages-off", "no-address", "no-target", "nothing"] as const;
export type InstructionsNone = (typeof INSTRUCTIONS_NONE)[number];

/**
 * A project's agent instructions: the text an agent opened in the project would get now, or why it gets none. The text
 * names the variables that hold the badge and the proxy, never their values.
 */
export const instructionsRpc = defineRpc({
  name: "agent-vault.sb.instructions",
  input: z.object({ projectId: z.string().max(200) }),
  output: z.discriminatedUnion("told", [
    z.object({ told: z.literal("text"), text: z.string() }),
    z.object({ told: z.literal("none"), why: z.enum(INSTRUCTIONS_NONE) }),
  ]),
});
export type Instructions = z.output<typeof instructionsRpc.output>;

/**
 * Where the job of messages and schedules set by agents is: not known, since the part could not read the messages
 * document (`unread`); with Switchboard (`inactive`), moved here while
 * Switchboard still holds the listen port (`waiting-for-switchboard`; the part tries again every `PORT_RETRY_MS`), moved here
 * while keys (or a count of thread replies) this start refused leave the part doing nothing at all, since it cannot
 * bind the listen target set to learn whether Switchboard holds it (`keys-refused`; the way back for keys: switch back
 * to Switchboard and take its keys over again), or done here.
 */
export const TAKEOVER_STATES = ["unread", "inactive", "waiting-for-switchboard", "keys-refused", "active"] as const;
export type TakeoverState = (typeof TAKEOVER_STATES)[number];

/**
 * How often the part tries the listen port again while another server holds it (`waiting-for-switchboard`), and how
 * often the Messages tab reads the takeover's state again meanwhile; the tab's waiting texts name it.
 */
export const PORT_RETRY_MS = 2_000;

/** One part of the document as taken over and as it is now: whether it changed, and how many entries each holds. */
const changedPart = z.object({ changed: z.boolean(), atImport: z.number().int(), now: z.number().int() });

/** Whether Switchboard's settings file or private folder exists on this host: yes, no, or a path could not be looked at. */
export const SWITCHBOARD_FOUND = ["yes", "no", "unread"] as const;
export type SwitchboardFound = (typeof SWITCHBOARD_FOUND)[number];

/** When Switchboard's values were last taken over: never, at a time, or the takeover record could not be read. */
const importedState = z.discriminatedUnion("state", [
  z.object({ state: z.literal("never") }),
  z.object({ state: z.literal("at"), at: z.string() }),
  z.object({ state: z.literal("unread") }),
]);

/**
 * The takeover's state: whether Switchboard's settings file or private folder exists on this host, when its
 * values were last taken over, where the job is, and what changed since the takeover in the
 * schedules, the pairs and the project rules (own-project switches and agent schedule rules, counted by
 * project); null when nothing was taken over or the record or the document cannot be read. What the part
 * could not read has its own value (`unread`), never one of a read.
 */
export const takeoverStatusRpc = defineRpc({
  name: "agent-vault.sb.takeover.status",
  input: z.object({}),
  output: z.object({
    switchboardFound: z.enum(SWITCHBOARD_FOUND),
    imported: importedState,
    state: z.enum(TAKEOVER_STATES),
    changedSinceImport: z
      .object({ changed: z.boolean(), schedules: changedPart, pairs: changedPart, projectRules: changedPart })
      .nullable(),
  }),
});
export type TakeoverStatus = z.output<typeof takeoverStatusRpc.output>;

/**
 * Takes Switchboard's keys over and answers its settings values, which the client writes with
 * `applyImport`, and what they hold: schedules, pairs, projects with agent schedules on, and whether a listen
 * address is set. Refused while the job is moved here; reads Switchboard's files and changes none of them.
 */
export const takeoverImportRpc = defineRpc({
  name: "agent-vault.sb.takeover.import",
  input: z.object({}),
  output: z.object({
    values: importedSchema,
    counts: z.object({
      schedules: z.number().int(),
      pairs: z.number().int(),
      agentScheduleProjects: z.number().int(),
      listenAddressSet: z.boolean(),
    }),
  }),
});
export type TakeoverImport = z.output<typeof takeoverImportRpc.output>;
