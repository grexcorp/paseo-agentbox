/** React Query keys shared by the plugin's screens. */
export const CATALOG_KEY = ["agentbox", "catalog"];
/** The last connection test's result (client/connection-test.tsx). */
export const CONNECTION_TEST_KEY = ["agentbox", "connection-test"];
/** Every project's status; `statusKey` is one project's. */
export const STATUS_KEY = ["agentbox", "status"];
export const statusKey = (projectId: string) => [...STATUS_KEY, projectId];
/** Whether the agents of a project's box are signed in, for its sheet, while the box is there. */
export const signInKey = (projectId: string, there: boolean) => ["agentbox", "sign-in", projectId, there];
export const CLAUDE_STATUS_KEY = ["agentbox", "claude-status"];
export const BOXES_KEY = ["agentbox", "boxes"];
/** What listens in a box, for its opened row in the Boxes tab. */
export const boxPortsKey = (box: string | null) => ["agentbox", "box-ports", box];
/** What keeps a box from its update, for its opened row and the dialog that forces it. */
export const boxProgramsKey = (box: string | null) => ["agentbox", "box-programs", box];
/** What the hosts and their running boxes use, for the Resources screen; `resourcesKey` is one host's. */
export const RESOURCES_KEY = ["agentbox", "resources"];
export const resourcesKey = (host: string) => [...RESOURCES_KEY, host];
/** The projects of another host, as Paseo lists them there. */
export const hostProjectsKey = (host: string) => ["agentbox", "host-projects", host];
/** What the Files screen reads of the boxes' files: a box's places, and the list of a folder in one. */
export const BOX_FILES_KEY = ["agentbox", "box-files"];
export const boxPlacesKey = (box: string) => [...BOX_FILES_KEY, box, "places"];
export const boxFolderKey = (box: string, at: { place: string; path: readonly string[] } | null) => [
  ...BOX_FILES_KEY,
  box,
  "folder",
  at?.place ?? null,
  ...(at?.path ?? []),
];
/** The snapshots of a box, for the Snapshots screen. */
export const BOX_SNAPSHOTS_KEY = ["agentbox", "box-snapshots"];
export const boxSnapshotsKey = (box: string) => [...BOX_SNAPSHOTS_KEY, box];
/** The setup checklist of the Boxes tab. */
export const SETUP_KEY = ["agentbox", "setup"];
/** What the daemon names to box mode's guide, read after each read of the checklist. */
export const BOX_MODE_PLACE_KEY = ["agentbox", "box-mode-place"];
/** The queue of tasks as the daemon says it is, for the Queue tab and the Overview; `queueTextKey` is one entry's whole task. */
export const QUEUE_KEY = ["agentbox", "queue"];
export const queueTextKey = (number: number) => ["agentbox", "queue-text", number];
/** Paseo's schedule list as the Switchboard part reads it, for the Scheduled runs tab. */
export const SB_SCHEDULES_KEY = ["agentbox", "sb", "schedules"];
/** The Switchboard part's reads for the Messages tab and the Overview (the threads also for the threads screen): where the job is, the listener, the token, the routes' notes, the threads. */
export const SB_JOB_KEY = ["agentbox", "sb", "job"];
export const SB_LISTENER_KEY = ["agentbox", "sb", "listener"];
export const SB_TOKEN_KEY = ["agentbox", "sb", "token"];
export const SB_PAIR_NOTES_KEY = ["agentbox", "sb", "pair-notes"];
export const SB_THREADS_KEY = ["agentbox", "sb", "threads"];
/** Whether the threads screen has something to show, for the sidebar's row. */
export const SB_THREADS_THERE_KEY = ["agentbox", "sb", "threads-there"];
/** The Switchboard part's reads for the Connections tab's sheet: Paseo's lists (projects with root paths, providers), the agent schedules, a project's instructions. */
export const SB_LISTS_KEY = ["agentbox", "sb", "lists"];
export const SB_AGENT_SCHEDULES_KEY = ["agentbox", "sb", "agent-schedules"];
export const sbInstructionsKey = (projectId: string, revision: string | null) => [
  "agentbox",
  "sb",
  "instructions",
  projectId,
  revision,
];
