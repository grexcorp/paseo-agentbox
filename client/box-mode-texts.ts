import { BUILD_TAKES } from "./boxes-texts";

/*
 * The words of the *Box mode* screen (invariant BM44), its row in the Boxes tab and its entry in the search. What the
 * box mode line itself says stands in shared/setup-checklist.ts, once for the screen and the report.
 */

const TERMINAL = "Run it in a terminal on this computer, not in one of Paseo's.";

export const BOX_MODE_TEXTS = {
  /** The screen's title and what opens it. */
  title: "Box mode",
  /** The quiet line of its row in the Boxes tab, by how far the setup is. */
  row: {
    reading: "Checking…",
    failed: "Whether Paseo runs in it couldn't be read",
    off: "Not set up; it keeps Paseo apart from what boxes write",
    begun: (done: number, all: number) => `Setup begun, ${done} of ${all} steps done`,
    settingUp: "Setting up…",
    on: "Paseo runs in it",
    old: "Paseo runs in it, but its files here are older than the plugin",
    stuck: "Its setup stopped halfway",
    outside: "Set up, but Paseo runs without it",
    broken: "Paseo runs in it, but something is missing",
    cannot: "This computer can't run it",
    notHere: "It can't be set up from here",
  },
  /** What it brings and what it costs, open by itself until the setup is begun. */
  about: {
    title: "box mode",
    facts: [
      {
        label: "What it is",
        value: "Paseo runs as the boxes' user, so nothing an agent leaves in a project ever runs as you",
      },
      {
        label: "You get",
        value: "Boxes can't reach this computer's own network addresses, and the queue can work",
      },
      {
        label: "You give up",
        value: "You no longer write in the project folders yourself, and only Claude and Codex run",
      },
      {
        label: "Network",
        value:
          "You reach this computer's own services at localhost only, and boxes reach none of them, such as a Git server here",
      },
      {
        label: "You need",
        value: "A terminal here as the user Paseo runs as, the nftables package (nft), and sudo for one command",
      },
      { label: "Restarts", value: "Paseo restarts twice, and agents and terminals end each time" },
      { label: "Way back", value: "Go back, below the steps; chats made in box mode don't come back with you" },
    ],
  },
  /** The head over the steps. */
  section: { left: (count: number) => `Set up · ${count} ${count === 1 ? "step" : "steps"} left`, on: "Status" },
  /** The line of a step that waits for the one before it, and of one just copied. */
  later: "After the step above",
  copied: "Copied: run it on this computer, then press Check Again",
  unread: { title: "Read box mode's state again", line: "It couldn't be read" },
  cannot: { title: "This computer can't run box mode", line: "The kernel or a tool lacks something" },
  notHere: { title: "Box mode can't be set up from here", line: "Something in how Paseo runs here is in the way" },
  on: { title: "Box mode is on", line: "Paseo runs in it" },
  steps: {
    folders: {
      title: "Name the folders",
      line: "Paseo's service has to know them; Paseo restarts",
      done: "Projects, worktrees and box homes",
      button: "Choose Folders…",
      /** Where the home folder's or Paseo's own path can't stand in a command. */
      byHand: "A path here has characters no command takes",
    },
    give: {
      title: "Give the folders to the boxes",
      line: "You no longer write in them yourself then",
      done: "They belong to the boxes' user",
      button: "Give Folders…",
      never: {
        line: "One of them is never given away",
        more: (path: string) =>
          `${path} holds your own files or Paseo's, so the boxes' user never gets it. Choose the folders anew without it.`,
      },
      others: {
        line: "One of them can't be given to the boxes",
        more: (path: string) =>
          `${path} belongs to another user, or a link leads to it. Choose a folder of your own, by the path without the link.`,
      },
      unknown: "Whose they are couldn't be read",
    },
    ready: { title: "Get this computer ready", done: "Terminals run box mode's paseo" },
    setUp: {
      title: "Set up box mode",
      line: "Paseo restarts and then runs as the boxes' user",
      done: "Paseo runs as the boxes' user",
      button: "Set Up Box Mode…",
    },
    guard: {
      title: "Turn on the network guard",
      line: "Nothing starts until then; it needs sudo once",
      more: "Run the command as the user Paseo ran as before box mode. As another user, write that user's name after --user and ~name for ~, as in sudo ~name/.local/…",
    },
  },
  /** *Choose Folders…*: the command that names the folders. */
  choose: {
    title: "Choose Folders",
    what: `The command names these folders in Paseo's service and restarts Paseo. ${TERMINAL}`,
    fields: {
      projects: { label: "Projects", hint: "Holds the folders of all your projects", example: "e.g. /srv/projects" },
      worktrees: { label: "Worktrees", hint: "New worktrees go here", example: "e.g. /srv/worktrees" },
      boxHomes: { label: "Box homes", hint: "Logins and chats of the boxes", example: "e.g. /srv/box-homes" },
    },
    problems: {
      missing: "Enter a folder.",
      path: "Write the whole path, starting with /, with only letters, digits and . _ - + @ in it.",
      home: "Choose a folder in your home, not the home itself.",
      hidden: "Choose a folder that isn't hidden; those hold your keys and programs.",
      paseo: "Choose a folder outside Paseo's own.",
      nested: "Choose a folder beside the others.",
      project: "This is a project itself. Choose the folder that holds it, or move it into one first.",
      /** Folders the boxes have already, which the new ones leave out. */
      given: (names: string) => `The boxes have ${names} already. Keep it here, or take it back first under Go back.`,
    },
    ends: { label: "Running now", value: "Agents and terminals end when Paseo restarts" },
    files: { label: "Files", value: "Nothing is given away yet" },
    worktrees: {
      label: "Worktrees now",
      value: "They stay where they are, and no box runs in them; archive them first",
    },
    /** The projects that lie in none of the folders, or are one. */
    outside: (names: string) => ({
      label: "Left out",
      value: `No box for projects not inside these folders: ${names}`,
    }),
    confirm: "Copy Command",
  },
  /** *Give Folders…*: the command that hands them over. */
  give: {
    title: "Give Folders",
    what: `The command gives these folders, with everything in them, to the boxes' user. ${TERMINAL}`,
    folders: "Folders",
    facts: [
      { label: "First", value: "Stop what runs in them, also the boxes" },
      { label: "For you", value: "You read only what everyone may read, and write nothing there" },
      { label: "Linked files", value: "Each gets a copy of its own, which takes disk space" },
      { label: "If it is cut off", value: "Run it again; it goes on" },
      { label: "Way back", value: "Go back, below the steps" },
    ],
    confirm: "Copy Command",
  },
  /** *Set Up Box Mode…*: the dialog before the setup starts, and why it may not have. */
  setUp: {
    title: "Set Up Box Mode",
    what:
      "Box mode runs Paseo as the boxes' user, so Paseo reads and saves box files safely and runs nothing a box wrote. " +
      "The setup restarts Paseo, and the app connects again after about a minute.",
    /** What else it means, one line each under `what`. */
    ends: { label: "Running now", value: "Agents and terminals end when Paseo restarts" },
    providers: {
      label: "Providers",
      value: "Only Claude and Codex; the setup turns every other one off in Paseo's config",
    },
    folder: { label: "Paseo's folder", value: "Handed to the boxes' user" },
    /** The setup's confirm agrees to the image build too, as box mode builds the image at its start (B38). */
    image: {
      label: "Box image",
      value: `Built once Paseo runs again, where it's missing. ${BUILD_TAKES}, and a few GB of disk space`,
    },
    /** The daemon's systemd user service the setup stops, as the box mode line names it. */
    stops: (unit: string) => ({
      label: "Paseo's service",
      value: `The setup stops and turns off ${unit}, with everything that runs in it; box mode has a service of its own`,
    }),
    guard: { label: "Afterwards", value: "Nothing starts until the network guard is on, the last step here" },
    fails: {
      label: "If it fails",
      value: "A failed check changes nothing; after a failed step everything is put back and Paseo runs as before",
    },
    back: { label: "Way back", value: "Go back, below the steps; it brings Paseo back as it was" },
    confirm: "Set Up Box Mode",
    /** Why the request did not start the setup, by its fixed reason. */
    refusals: {
      unavailable: "Box mode can't be set up right now. The steps here say why.",
      failed: "The setup couldn't start. The daemon log says why.",
      error: "That didn't work. Try again.",
    },
  },
  /** The way back, folded away at the end. */
  back: {
    section: "Go back",
    off: { title: "Turn off box mode", line: "Paseo runs as before box mode again", button: "Turn Off…" },
    guard: { title: "Turn off the network guard", line: "It stays on until you end it, which needs sudo" },
    folders: {
      title: "Take the folders back",
      line: "The boxes can't write in them any more",
      button: "Take Back…",
    },
    service: { title: "Take the folders out of the service", line: "Paseo restarts once more; run it outside Paseo" },
  },
  turnOff: {
    title: "Turn Off Box Mode",
    what: `The command brings Paseo back as it was before box mode. ${TERMINAL}`,
    facts: [
      { label: "Running now", value: "Agents and terminals end when Paseo restarts" },
      {
        label: "Put aside",
        value: "Chats, projects and settings made in box mode, in a folder beside Paseo's",
      },
      { label: "Boxes", value: "Those made in box mode go, and their homes stay" },
      { label: "If it is cut off", value: "Run it again; it goes on" },
      { label: "Afterwards", value: "This page then leads through the rest: the network guard and the folders" },
    ],
    confirm: "Copy Command",
  },
  takeBack: {
    title: "Take Folders Back",
    what: `The command gives these folders back to you. ${TERMINAL}`,
    folders: "Folders",
    facts: [{ label: "First", value: "Delete the boxes left in the Boxes tab, as they can't work in them any more" }],
    confirm: "Copy Command",
  },
} as const;
