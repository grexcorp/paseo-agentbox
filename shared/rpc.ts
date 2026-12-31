import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { boxActionAnswerSchema, boxActionInputSchema, boxJobSchema } from "./box-actions";
import { boxImageSchema } from "./box-image";
import { idleStoppedSchema } from "./box-idle";
import { boxMemoryViewSchema } from "./box-memory";
import { FOLDER_STATES, MAX_PLACE_ROOTS, plainFolder, type BoxModePlace } from "./box-mode-commands";
import { boxPortsSchema } from "./box-ports";
import { boxProgramsSchema } from "./box-programs";
import { boxUpdateAnswerSchema, boxUpdateInputSchema, boxUpdatesSchema, boxWeeklySchema } from "./box-updates";
import { BOX_NAME_PATTERN, boxSchema, MAX_BOXES, previewsSafe } from "./boxes";
import { cappedArray } from "./capped";
import { type PreviewBase, previewBase } from "./preview-base";
import type { LogText } from "./log-text";
import { projectOwnersSchema } from "./project-owner";
import { resourcesSchema } from "./resources";
import { SERVICE_NAME, SETUP_CHECKS, setupLineSchema } from "./setup-checklist";

/**
 * An error text in an answer: the daemon's handler must give a `LogText` (server/log-text.ts makes it, so no secret
 * or line break from outside reaches it unless a builder put it there), the app reads a string.
 */
const errorText = z.custom<LogText>((value) => typeof value === "string").transform((text): string => text);

/**
 * Held open by every connected app (client/connected.ts), without events: it brings the plugin Paseo's calls, which
 * come only with a call from outside, so the app's git commands run right after a restart of the plugin.
 */
export const connectedSubscription = defineSubscription({
  name: "agentbox.connected",
  input: z.object({}),
  event: z.null(),
});

export const catalogServiceSchema = z.object({
  name: z.string(),
  type: z.enum(["http", "mcp", "ssh"]),
  description: z.string().nullable(),
  hostPattern: z.string().nullable(),
  allowedMethods: z.array(z.string()).nullable(),
  allowedPathPrefixes: z.array(z.string()).nullable(),
  bundles: z.array(z.string()),
});
export type CatalogService = z.output<typeof catalogServiceSchema>;

/**
 * The most services the plugin reads from Infisical's catalog: ten of its pages, a sixth of the reads a minute
 * Infisical allows (docs/infisical-api.md, `429 RateLimitExceeded`), and far past a real catalog (tens of services).
 * A catalog that lists more is not read: the read fails and says so, so no session is built from a part of the catalog
 * (`listServices` in `server/infisical.ts`).
 */
export const MAX_CATALOG = 1000;

/**
 * The kind of a failed read of the service list, beside its raw text, so the app says one plain sentence per kind
 * (`unreadReason` in client/connection-state.ts): no answer, not reachable or not in time (`unreachable`), one whose
 * certificate this host does not trust (`certificate`), an answer of 500 or more (`unavailable`), the identity refused (`denied`, 401 or 403), a service not granted (`not-granted`), another refusal
 * of Infisical (`refused`, 400 or more), a stored pair entered for another address (`other-address`), or anything else (`other`). `status` is Infisical's HTTP status, null without one.
 */
export const catalogFailureSchema = z.object({
  kind: z.enum([
    "unreachable",
    "certificate",
    "unavailable",
    "denied",
    "not-granted",
    "refused",
    "other-address",
    "other",
  ]),
  status: z.number().int().nullable(),
});
export type CatalogFailure = z.output<typeof catalogFailureSchema>;

export const catalogRpc = defineRpc({
  name: "agentbox.catalog",
  input: z.object({ refresh: z.boolean().optional() }),
  output: z.object({
    services: z.array(catalogServiceSchema).max(MAX_CATALOG),
    fetchedAt: z.string().nullable(),
    error: errorText.nullable(),
    /** The kind of the failure `error` names; null exactly when `error` is. */
    failure: catalogFailureSchema.nullable(),
    /** The plugin still waits for Infisical's answer, so this is not the last word: the app asks again soon. */
    waiting: z.boolean(),
    configProblems: z.array(z.string()),
    /**
     * The settings of the connection the list was read with, by name (`testedSettings` in shared/settings.ts): it holds
     * only while they are the saved settings (`listFor` in client/connection-state.ts). Missing from an older plugin and
     * while the plugin has no settings.
     */
    readWith: z.record(z.string(), z.unknown()).optional(),
    hostId: z.string(),
  }),
});
export type CatalogResult = z.output<typeof catalogRpc.output>;

const restartSchema = z.object({
  agents: z.number().int(),
  /** Those of `agents` the plugin opens again by itself once they rest. */
  waiting: z.number().int(),
  terminals: z.number().int(),
  reason: z.string(),
});

export const projectStatusSchema = z.object({
  projectId: z.string(),
  assigned: z.array(z.string()),
  /** Assigned and still in the catalog: what a new session gets. */
  usable: z.array(z.string()),
  /** Assigned but no longer granted to the plugin's identity. */
  dropped: z.array(z.string()),
  conflicts: z.array(z.string()),
  session: z
    .object({ expiresAt: z.string().nullable(), createdAt: z.string(), services: z.array(z.string()) })
    .nullable(),
  liveSessions: z.number().int(),
  lastError: z.object({ message: errorText, at: z.string() }).nullable(),
  restartNeeded: restartSchema.nullable(),
  /** Agents that go on with their session, the services assigned since, and terminals that lack one of these too. */
  behind: z.object({ agents: z.number().int(), terminals: z.number().int(), services: z.array(z.string()) }).nullable(),
  /** The workspace asked about gets no session until someone allows it. */
  untrusted: z.boolean(),
  /** The project's agents whose turn runs; null when not asked for (`countAgents`) or when Paseo did not say. */
  working: z.number().int().nullable(),
});
export type ProjectStatus = z.output<typeof projectStatusSchema>;
/** The status as the daemon answers it: its last error a `LogText`. */
export type ProjectStatusAnswer = z.input<typeof projectStatusSchema>;

export const statusRpc = defineRpc({
  name: "agentbox.status",
  input: z.object({
    projectId: z.string().min(1),
    workspaceId: z.string().min(1).optional(),
    /** Whether `working` is asked for, which takes a read of Paseo's agent list. */
    countAgents: z.boolean().optional(),
  }),
  output: projectStatusSchema,
});

export const revokeRpc = defineRpc({
  name: "agentbox.revoke",
  input: z.object({ projectId: z.string().min(1) }),
  output: z.object({ revoked: z.number().int(), failed: z.number().int() }),
});

export const restartRpc = defineRpc({
  name: "agentbox.restart",
  /**
   * `ended` reopens the agents whose session ended, `behind` those that lack services assigned since, once a session
   * with those is there: it fails, and reopens none, when none can be fetched.
   */
  input: z.object({ projectId: z.string().min(1), which: z.enum(["ended", "behind"]).default("ended") }),
  output: z.object({ reloaded: z.number().int(), failed: z.number().int() }),
});

/**
 * Fetches a new session for a project though the one in use seems valid; the agents change over by themselves, each once
 * it rests. `agents`: how many there are.
 */
export const renewRpc = defineRpc({
  name: "agentbox.renew",
  input: z.object({ projectId: z.string().min(1) }),
  output: z.object({ agents: z.number().int() }),
});

/** Lets a workspace Paseo marked untrusted (a fork's change request) get sessions again. */
export const trustRpc = defineRpc({
  name: "agentbox.trust",
  input: z.object({ workspaceId: z.string().min(1) }),
  output: z.object({ ok: z.boolean() }),
});

export const testStepSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(["ok", "failed", "skipped"]),
  detail: errorText.nullable(),
});
export type TestStep = z.output<typeof testStepSchema>;
/** A step as the daemon answers it: its detail a `LogText`. */
export type TestStepAnswer = z.input<typeof testStepSchema>;

/** The five values the connection needs, by their fixed names: what the app's form asks for, in its order. */
export const CONNECT_FIELDS = ["infisicalUrl", "projectId", "clientId", "clientSecret", "proxyUrl"] as const;
export type ConnectField = (typeof CONNECT_FIELDS)[number];

/**
 * Why a step of the connection test failed where its field alone does not say it: the daemon host does not trust the
 * certificate at that address (`certificate`), the identity is granted more services than the plugin reads
 * (`many-services`, `MAX_CATALOG`), the stored pair was entered for another Infisical address (`other-address`), or the
 * proxy answers the daemon at an address of this computer that no box reaches (`own-address`).
 */
export const TEST_CAUSES = ["certificate", "many-services", "other-address", "own-address"] as const;
export type TestCause = (typeof TEST_CAUSES)[number];

export const connectionTestResultSchema = z.object({
  ok: z.boolean(),
  /** The value the failed step points at; null when it passed, or when none of the five is to blame. */
  field: z.enum(CONNECT_FIELDS).nullable().default(null),
  /** What more there is to say of why it failed; null where the field says it all. */
  cause: z.enum(TEST_CAUSES).nullable().default(null),
  steps: z.array(testStepSchema),
  ranAt: z.string(),
  /**
   * The settings the test read, by name (`testedSettings` in shared/settings.ts): its result holds only while they are
   * the saved settings (`connectionState` in client/connection-state.ts). Empty for a test of entered values.
   */
  ranWith: z.record(z.string(), z.unknown()),
});
export type ConnectionTestResult = z.output<typeof connectionTestResultSchema>;
/** The result as the daemon answers it: each step's detail a `LogText`. */
export type ConnectionTestAnswer = z.input<typeof connectionTestResultSchema>;

/**
 * Values typed but not saved. `identity` is the client ID and secret typed, which travel in this call only and are kept
 * nowhere, or the files that hold them, which the test then reads: those stored in the app, or files of the user's own.
 */
const enteredConnectionSchema = z.object({
  infisicalUrl: z.string().max(2048),
  projectId: z.string().max(256),
  proxyUrl: z.string().max(2048),
  identity: z.union([
    z.object({ clientId: z.string().max(1024), clientSecret: z.string().max(4096) }),
    z.object({ clientIdFile: z.string().max(1024), clientSecretFile: z.string().max(1024) }),
  ]),
});
export type EnteredConnection = z.output<typeof enteredConnectionSchema>;

/**
 * Checks the setup step by step, with one login and a test session revoked right away: the saved one, or the values of
 * `entered`, which are not saved and stand neither in the answer (no step has a detail) nor in the log.
 */
export const testConnectionRpc = defineRpc({
  name: "agentbox.test-connection",
  input: z.object({ entered: enteredConnectionSchema.optional() }),
  output: connectionTestResultSchema,
});

export const proxyCaStatusSchema = z.object({
  /** configured: the CA path setting is used as is. fetched: from the proxy. missing: none yet. */
  mode: z.enum(["configured", "fetched", "missing"]),
  path: z.string().nullable(),
  fingerprint: z.string().nullable(),
  validTo: z.string().nullable(),
  fetchedAt: z.string().nullable(),
  changed: z.object({ at: z.string(), previous: z.string() }).nullable(),
  error: errorText.nullable(),
  plainHttp: z.boolean(),
});
export type ProxyCaStatus = z.output<typeof proxyCaStatusSchema>;
/** The status as the daemon answers it: its error a `LogText`. */
export type ProxyCaAnswer = z.input<typeof proxyCaStatusSchema>;

/** The proxy CA the plugin hands to launches; can fetch it again or hide the change notice. */
export const proxyCaRpc = defineRpc({
  name: "agentbox.proxy-ca",
  input: z.object({ refresh: z.boolean().optional(), dismissChange: z.boolean().optional() }),
  output: proxyCaStatusSchema,
});

export const credentialsStatusSchema = z.object({
  /** When the credentials entered in the app were stored; null when none are. */
  storedAt: z.string().nullable(),
  /** Where they are stored. */
  dir: z.string(),
  clientIdFile: z.string(),
  clientSecretFile: z.string(),
  /** The settings point at the stored files. */
  inUse: z.boolean(),
  /** The settings name other files, the user's own: they stay in use until the settings name the stored ones. */
  setByHand: z.boolean(),
  /**
   * Stored, but the settings lead to neither file, by whatever path: what a *Store* cut off before its settings were
   * written leaves beside files of the user's own. False where that can't be known: the settings can't be read, or one
   * of their paths can't be followed.
   */
  unused: z.boolean(),
});

export type CredentialsStatus = z.output<typeof credentialsStatusSchema>;

export const credentialsRpc = defineRpc({
  name: "agentbox.credentials",
  input: z.object({}),
  output: credentialsStatusSchema,
});

/**
 * Stores the identity's client ID and secret as files on the daemon host. They travel in this
 * call only, never in the settings document, and are never sent back.
 */
export const saveCredentialsRpc = defineRpc({
  name: "agentbox.credentials.save",
  input: z.object({
    clientId: z.string().max(1024),
    clientSecret: z.string().max(4096),
    /** The Infisical they were entered for and tested at: the plugin sends them to no other. */
    infisicalUrl: z.string().max(2048),
    /**
     * The settings name files of the user's own, and the app has them name the stored ones right after this: without
     * it such a save is refused, with it those files stay in use until the settings are written.
     */
    besideOwnFiles: z.boolean().optional(),
  }),
  output: z.object({
    clientIdFile: z.string(),
    clientSecretFile: z.string(),
    storedAt: z.string(),
    /** Sessions of the old credentials that could not be revoked; they stay valid until they expire. */
    unrevoked: z.number().int().nonnegative().default(0),
  }),
});

export const deleteCredentialsRpc = defineRpc({
  name: "agentbox.credentials.delete",
  input: z.object({}),
  output: z.object({ removed: z.boolean(), unrevoked: z.number().int().nonnegative().default(0) }),
});

/**
 * Deletes the pair stored at `storedAt`, and only while the settings lead to neither of its files; else nothing is
 * deleted and `removed` is false: they name it by now, it can't be known whether they do, or another pair was stored since.
 */
export const deleteUnusedCredentialsRpc = defineRpc({
  name: "agentbox.credentials.delete-unused",
  input: z.object({ storedAt: z.string().max(64) }),
  output: z.object({ removed: z.boolean() }),
});

/** A preview base as `previewBase` takes it (`shared/preview-base.ts`). */
const previewBaseSchema = z.custom<PreviewBase>((value) => previewBase(value) !== null);

/** A box home no record gives to a project: its box name, its folder and when that last changed, null when unknown. */
const homeWithoutRecordSchema = z.object({
  name: z.string().regex(BOX_NAME_PATTERN),
  folder: z.string(),
  changedAt: z.string().nullable(),
});
export type HomeWithoutRecord = z.output<typeof homeWithoutRecordSchema>;

/**
 * The built-in boxes Podman lists, read anew for each call (calls at the same time share a read
 * that began after they asked). `available` is false when there is no list: no Podman on the PATH, or
 * it failed; the daemon log says why. `imageWork` is there when it came to that only because the plugin's own work on the
 * box image held Podman for too long: `boxes` are then those of the last list, read at `checkedAt`, or, with `available`
 * false, there is none to show and they are still being read. A daemon before it never sends it, an app before it shows
 * the last list as any other. `jobs`
 * are the box actions under way and those that ended in the last 10 minutes (one per box, the
 * latest), read after the list. `starter` says whether the setup says what the boxes protect here (invariant LW4): in
 * built-in mode with a box list (server/boxes.ts). `image` is the box image's state (`shared/box-image.ts`), only with
 * Podman there.
 * `attachmentsOld` names, in box mode in built-in mode, the listed boxes that mount other attachment folders of Paseo
 * than those there now (server/attachment-folders.ts): attachments from the app reach them once they are set up again.
 * `caMissing` names the boxes without the proxy's CA whose project gets services of Agent Vault, such as one made before
 * Agent Vault was connected: they reach no service until they are set up again (invariant B29).
 * `homesWithoutRecord` lists, in box mode, the box homes no record gives to a project: *Create Box* of such a name asks
 * first what becomes of it (`HomeChoice` in `shared/box-actions.ts`).
 * `updates` is what waits for an update, *Update All* and each box's failed update (`shared/box-updates.ts`), null while
 * that is not known; `weekly` is the weekly update's last and next time, null likewise.
 * `memory` is the host's memory and what each running box uses and may use of it (`shared/box-memory.ts`).
 * `idleStopped` names the boxes the daemon stopped as nothing ran in them (`shared/box-idle.ts`), while they stand still.
 * `previewBase` is the base of built-in boxes' previews (`shared/preview-base.ts`), the one the daemon gives
 * `PREVIEW_URL`; every box's preview is one `safePreview` keeps at it, and the app opens a preview only at it.
 */
export const boxesRpc = defineRpc({
  name: "agentbox.boxes",
  input: z.object({}),
  output: z
    .object({
      available: z.boolean(),
      imageWork: z.literal(true).optional(),
      boxes: z.array(boxSchema),
      /** Entries of the list left out: invalid, a name given twice, or past the first 1000. */
      skipped: z.number().int().nonnegative(),
      checkedAt: z.string(),
      jobs: z.array(boxJobSchema),
      starter: z.boolean(),
      image: boxImageSchema.nullable(),
      attachmentsOld: cappedArray(z.string().regex(BOX_NAME_PATTERN), MAX_BOXES),
      caMissing: cappedArray(z.string().regex(BOX_NAME_PATTERN), MAX_BOXES),
      homesWithoutRecord: cappedArray(homeWithoutRecordSchema, MAX_BOXES),
      updates: boxUpdatesSchema.nullable(),
      weekly: boxWeeklySchema.nullable(),
      memory: boxMemoryViewSchema,
      idleStopped: idleStoppedSchema,
      projectOwners: projectOwnersSchema,
      previewBase: previewBaseSchema,
    })
    .refine(({ boxes, previewBase }) => previewsSafe(boxes, previewBase), "a preview not safe at the preview base"),
});
export type BoxesResult = z.output<typeof boxesRpc.output>;

/**
 * What the host and each running box use right now (`shared/resources.ts`), for the *Resources* screen, which asks every
 * few seconds while it is open. Only reads, and measures only when asked. Never an error: `boxes` is null while
 * Podman gives no list, and the *Boxes* tab says why.
 */
export const resourcesRpc = defineRpc({
  name: "agentbox.resources",
  input: z.object({}).strict(),
  output: resourcesSchema,
});

/**
 * What listens in the box `name` right now (`shared/box-ports.ts`), for its opened row, which asks while it is open. Only
 * reads. Never an error: `ports` is null for a box that can't be asked.
 */
export const boxPortsRpc = defineRpc({
  name: "agentbox.boxes.ports",
  input: z.object({ name: z.string().regex(BOX_NAME_PATTERN) }).strict(),
  output: boxPortsSchema,
});

/**
 * What keeps the box `name` from its update right now (`shared/box-programs.ts`), for its opened row and the dialog of
 * *Force Update*, which ask while they are open. Only reads. Never an error: `holds` is null for a box that can't be asked,
 * and for one that waits for nothing of the kind.
 */
export const boxProgramsRpc = defineRpc({
  name: "agentbox.boxes.programs",
  input: z.object({ name: z.string().regex(BOX_NAME_PATTERN) }).strict(),
  output: boxProgramsSchema,
});

/**
 * Starts a box action (`shared/box-actions.ts`) and answers at once, since Paseo gives up on a
 * plugin call after 30 s and creating a box can take minutes. How the job goes shows in the boxes
 * answer. Never an error for a request it does not start: the answer says why.
 */
export const boxActionRpc = defineRpc({
  name: "agentbox.boxes.action",
  input: boxActionInputSchema,
  output: boxActionAnswerSchema,
});

/**
 * *Update* of a box, *Update All* and the end of waiting (`shared/box-updates.ts`, `server/box-updates.ts`). Answers once
 * what was asked for is kept, never waiting for a build or a box; how it goes shows in the boxes answer's `updates`.
 */
export const boxUpdateRpc = defineRpc({
  name: "agentbox.boxes.update",
  input: boxUpdateInputSchema,
  output: boxUpdateAnswerSchema,
});

/**
 * Starts building the box image of the built-in Podman way (`server/box-image.ts`), sent only from the tab's build
 * dialog, and answers at once; the build shows in the boxes answer's `image`. Takes nothing: the Containerfile, the
 * image name and Podman's arguments are the plugin's own.
 */
export const boxImageBuildRpc = defineRpc({
  name: "agentbox.boxes.image.build",
  input: z.object({}).strict(),
  output: boxActionAnswerSchema,
});

/**
 * The setup checklist (S5, "Setup checklist", `shared/setup-checklist.ts`): the host's lines as the daemon judges them
 * now, in the tab's order. Only reads: it changes nothing on the host. An error when the facts could not be read in
 * time.
 */
export const setupRpc = defineRpc({
  name: "agentbox.setup",
  input: z.object({}).strict(),
  output: z.object({ lines: cappedArray(setupLineSchema, SETUP_CHECKS.length) }),
});
export type SetupResult = z.output<typeof setupRpc.output>;

/** Why *Set Up Box Mode…* did not start the setup: the line does not offer it now, or `systemd-run` failed. */
export const BOX_MODE_SETUP_REFUSALS = ["unavailable", "failed"] as const;
export type BoxModeSetupRefusal = (typeof BOX_MODE_SETUP_REFUSALS)[number];

/**
 * Starts box mode's setup (`server/box-mode-setup.ts`), sent only from the confirm of the box mode line's dialog, and
 * answers once the setup's own unit runs; the daemon restarts in it. Takes nothing: every argument of the setup comes
 * from the daemon's environment and its own process, never from a request or the settings.
 */
export const boxModeSetupRpc = defineRpc({
  name: "agentbox.setup.box-mode",
  input: z.object({}).strict(),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true) }),
    z.object({ ok: z.literal(false), reason: z.enum(BOX_MODE_SETUP_REFUSALS) }),
  ]),
});

/** A folder a command can name (`plainFolder`). */
const placeFolder = z.string().max(4096).refine(plainFolder);

const boxModePlaceSchema: z.ZodType<BoxModePlace> = z.object({
  unit: z.string().max(256).regex(SERVICE_NAME).nullable(),
  home: placeFolder.nullable(),
  paseoHome: placeFolder.nullable(),
  roots: cappedArray(placeFolder, MAX_PLACE_ROOTS),
  boxHomes: placeFolder.nullable(),
  worktrees: placeFolder.nullable(),
  states: cappedArray(z.object({ path: placeFolder, state: z.enum(FOLDER_STATES).nullable() }), MAX_PLACE_ROOTS + 1),
  left: z.object({ guard: z.boolean(), service: z.boolean() }),
});

/**
 * The folders and the service box mode's guide names in its commands (`shared/box-mode-commands.ts`). Only reads. Null
 * in box mode: the daemon runs as the boxes' user there, so nothing it says goes into a command.
 */
export const boxModePlaceRpc = defineRpc({
  name: "agentbox.setup.box-mode.place",
  input: z.object({}).strict(),
  output: z.object({ place: boxModePlaceSchema.nullable() }),
});

/**
 * Why *Turn Off…* did not turn Paseo's agent tools off: not here (box mode, whose starter asks each provider's own
 * switch), Paseo answered that it doesn't, or no answer of its came, so they may be off all the same.
 */
export const AGENT_TOOLS_OFF_REFUSALS = ["unavailable", "refused", "unanswered"] as const;
export type AgentToolsOffRefusal = (typeof AGENT_TOOLS_OFF_REFUSALS)[number];

/** Turns Paseo's agent tools off for every agent of the host, sent only from the confirm of its dialog (B297). */
export const agentToolsOffRpc = defineRpc({
  name: "agentbox.setup.agent-tools-off",
  input: z.object({}).strict(),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true) }),
    z.object({ ok: z.literal(false), reason: z.enum(AGENT_TOOLS_OFF_REFUSALS) }),
  ]),
});
