import {
  bundleOf,
  CatalogIndex,
  entryLabel,
  expandEntries,
  isBundleEntry,
  stillAssigned,
  type SwitchOnClash,
} from "../shared/assignment";
import { accountLabel, accountOrder, setProjectAccount, type ClaudeSettings } from "../shared/claude-settings";
import type { CatalogService } from "../shared/rpc";
import { sameData } from "../shared/same-data";
import { assignedServices, canAddProject, type Changed, type Settings as VaultSettings } from "../shared/settings";
import type { Lists } from "../shared/switchboard/rpc";
import {
  removeRoute,
  sameProjectAllowed,
  setRoute,
  setSameProject,
  type MessagesChange,
  type Settings as MessagesSettings,
} from "../shared/switchboard/settings";
import { changeProjectServices, type ServiceChange } from "./assigned-services-view";
import type { TabProject } from "./boxes-view";
import { idLabel, routeTerms, type Lost } from "./connections-sheet-view";
import { CONNECTION_TEXTS } from "./connections-texts";
import type { Known } from "./known";
import type { JobRead } from "./sb-job-reads";
import { lockedText, phaseView, wordedRefusal } from "./sb-phase";
import { sentences } from "./ui-texts";

/*
 * What a change of one connection of the Connections page is, worked out without React: what it does, the sentence that
 * says so, what forbids it, what goes with it, and its write. One place decides it (`deciding`), whoever asks: a cross
 * beside a row, a switch in the choice of projects, Undo. Each write is one of the changes the project's sheet makes,
 * applied to the document as saved by then. Names and fixed words only (N2).
 */

const T = CONNECTION_TEXTS.change;

/**
 * Two things of the page that are or may be connected, by the project whose settings say so: it may use a service or a
 * bundle (`entry`, as stored), it runs with an account, its agents may message those of `to` (itself: within it).
 */
export type Connection = { project: string } & (
  { kind: "use"; entry: string } | { kind: "account"; account: string } | { kind: "message"; to: string }
);

/** One connection as one word, to compare and to look up by. */
export function connectionKey(c: Connection): string {
  return JSON.stringify([c.kind, c.project, c.kind === "use" ? c.entry : c.kind === "account" ? c.account : c.to]);
}

/** The part of its project a connection stands in, as `projectWrite` names it. */
export const partOf = (c: Connection): Write["part"] =>
  c.kind === "use" ? "services" : c.kind === "account" ? "account" : "messages";

/** `on`: it is there. `set`: the settings name it, but it gives nothing (a service that is gone, a route always refused). */
export type At = "on" | "off" | "set";

/** One write of a part of a project, as `projectWrite` names the part; `make` runs on the document as saved by then. */
export type Write = { project: string } & (
  | { part: "services"; make(doc: VaultSettings): Changed<VaultSettings> }
  | { part: "account"; make(doc: ClaudeSettings): Changed<ClaudeSettings> }
  | { part: "messages"; make(doc: MessagesSettings): MessagesChange }
);

/** A change that can be made. */
export interface Making {
  /** What it does, before it is made: "Let web-shop use figma". */
  does: string;
  /** What it did: "web-shop can use figma". */
  says: string;
  /** What more it did, in a row's quiet line. */
  note: string | null;
  /** The services agents at work lose with it, by name: it asks first while there are such agents. */
  loses: string[];
  /** The settings that go with a route: it asks first. */
  lost: Lost[];
  write: Write;
}

/** What is asked before a change, in a dialog with a red button. */
export interface Question {
  title: string;
  text: string;
  facts: Lost[];
  confirm: string;
}

export type Decision = { no: string } | ({ no: null } & Making);

export interface ChangeInputs {
  /** Every project Paseo lists for this host. */
  projects: readonly TabProject[];
  vault: Known<VaultSettings>;
  /** The services Infisical gave (`listedServices`). */
  catalog: Known<readonly CatalogService[]>;
  claude: Known<ClaudeSettings>;
  messages: Known<MessagesSettings>;
  jobStatus: Known<JobRead>;
  lists: Known<Lists>;
}

export interface Deciding {
  /** Whether the connection is there; `off` while that is not known. */
  at(c: Connection): At;
  /** What making (`on`) or taking away the connection does, or why it can't be done now. */
  decide(c: Connection, on: boolean): Decision;
  /** What forbids it for every project alike, whatever each has; null while nothing does. */
  barred(c: Connection, on: boolean): string | null;
  /** The sentence once it is there, or gone. */
  says(c: Connection, on: boolean): string;
  /** What a project is called: its title, or its ID in short where Paseo no longer lists it. */
  nameOf(project: string): string;
  /** The whole bundles a project gets a service through, in their order. */
  bundlesFor(project: string, service: string): string[];
  /** The question before a change that takes more than it says (`working`: how many agents are at work, null: not known). */
  question(c: Connection, what: Pick<Making, "says" | "loses" | "lost">, working: number | null): Question;
  /**
   * An Undo tried on the settings as read: why it is refused, and the services agents at work lose by it (`stillAssigned`,
   * as the plugin decides it).
   */
  trying(undo: Write): { problem: string | null; loses: string[] };
}

/** Everything the page may change of its connections, decided from the documents and lists as read. Pure; make it once per state of them. */
export function deciding(inputs: ChangeInputs): Deciding {
  const listed = new Map(inputs.projects.map((p) => [p.id, p]));
  const nameOf = (id: string) => listed.get(id)?.title ?? idLabel(id);
  const vault = inputs.vault.state === "read" ? inputs.vault.value : null;
  const claude = inputs.claude.state === "read" ? inputs.claude.value : null;
  const messages = inputs.messages.state === "read" ? inputs.messages.value : null;
  const index = inputs.catalog.state === "read" ? new CatalogIndex(inputs.catalog.value) : null;
  const phase = messages === null ? null : phaseView(messages, inputs.jobStatus);
  const terms = messages === null ? null : routeTerms(messages, inputs.lists);
  const accounts = new Set(claude?.accounts.map((a) => a.name));

  /** What a list of entries reaches, worked out once per list: many projects share the defaults. */
  const runs = new Map<string, ReturnType<typeof expandEntries>>();
  const runOf = (entries: readonly string[], catalog: CatalogIndex) => {
    const key = entries.join(" ");
    let run = runs.get(key);
    if (run === undefined) runs.set(key, (run = expandEntries(entries, catalog)));
    return run;
  };
  const entriesOf = (project: string) => (vault === null ? [] : assignedServices(vault, project));
  /** The whole bundles a project gets `entry` through. */
  const bundlesFor = (project: string, entry: string): string[] => {
    const holds = new Set(index?.first(entry)?.bundles);
    return entriesOf(project).filter((e) => isBundleEntry(e) && holds.has(bundleOf(e)));
  };
  const firsts = new Map<string, string | null>();
  /** The account the settings give a project's new agents. */
  const accountOf = (project: string): string | null => {
    if (claude === null) return null;
    let first = firsts.get(project);
    if (first === undefined) firsts.set(project, (first = accountOrder(claude, project).first));
    return first;
  };

  const says: Deciding["says"] = (c, on) => worded(T.says, c, on);
  const worded = (words: (typeof T)["does" | "says"], c: Connection, on: boolean): string => {
    const p = nameOf(c.project);
    if (c.kind === "use") return words.use(p, entryLabel(c.entry), on);
    if (c.kind === "account")
      return words.account(p, claude === null ? c.account : accountLabel(claude, c.account), on);
    return c.to === c.project ? words.within(p, on) : words.message(p, nameOf(c.to), on);
  };

  const at: Deciding["at"] = (c) => {
    if (c.kind === "use") {
      const entries = entriesOf(c.project);
      const named = entries.includes(c.entry);
      if (index === null) return named ? "on" : "off";
      if (isBundleEntry(c.entry)) return !named ? "off" : index.size(bundleOf(c.entry)) > 0 ? "on" : "set";
      return runOf(entries, index).services.includes(c.entry) ? "on" : named ? "set" : "off";
    }
    if (c.kind === "account") return accountOf(c.project) === c.account ? "on" : "off";
    if (terms === null || terms.rulesOf(c.project, c.to).length === 0) return "off";
    // Switched off within the project, its rule allows nothing: it is not there.
    if (c.to === c.project && !sameProjectAllowed(messages!, c.project)) return "off";
    return terms.refusedBy(c.project, c.to, listed.get(c.to)?.rootPath) === null ? "on" : "set";
  };

  const barred: Deciding["barred"] = (c, on) => {
    if (c.kind === "use") {
      if (vault === null)
        return inputs.vault.state === "reading" ? CONNECTION_TEXTS.checking : CONNECTION_TEXTS.vaultUnreadable;
      if (index === null) return inputs.catalog.state === "reading" ? CONNECTION_TEXTS.checking : T.servicesUnread;
      const there = isBundleEntry(c.entry) ? index.size(bundleOf(c.entry)) > 0 : index.first(c.entry) !== undefined;
      return on && !there ? CONNECTION_TEXTS.page.goneFrom(entryLabel(c.entry)) : null;
    }
    if (c.kind === "account") {
      if (claude === null)
        return inputs.claude.state === "reading" ? CONNECTION_TEXTS.checking : CONNECTION_TEXTS.claudeUnreadable;
      return accounts.has(c.account) ? null : T.accountGone;
    }
    if (messages === null || phase === null || terms === null)
      return inputs.messages.state === "reading" ? CONNECTION_TEXTS.checking : CONNECTION_TEXTS.messagesUnreadable;
    if (!phase.settingsWritable) return lockedText(phase);
    if (!on) return null;
    const to = listed.get(c.to);
    if (to === undefined) return CONNECTION_TEXTS.sheet.notListed;
    return to.rootPath === "" ? CONNECTION_TEXTS.sheet.noRootPath : terms.addProblem;
  };

  /** The one change that makes or takes away the connection, given that nothing bars it. */
  const writeOf = (c: Connection, on: boolean): Write => {
    const { project } = c;
    if (c.kind === "use") {
      const change = serviceChange(c.entry, on, at(c));
      const clashed = ({ service, with: others }: SwitchOnClash) =>
        T.clash(nameOf(project), service, others.join(", "));
      return {
        part: "services",
        project,
        make: (doc) => changeProjectServices(doc, project, change, index!, clashed),
      };
    }
    if (c.kind === "account") {
      const { account } = c;
      return {
        part: "account",
        project,
        // Another window may have given the project another account since: that one is not taken away.
        make: (doc) =>
          on || (Object.hasOwn(doc.projectAccounts, project) && doc.projectAccounts[project] === account)
            ? setProjectAccount(doc, project, on ? account : null)
            : { values: doc, problem: T.not.account(nameOf(project), accountLabel(doc, account)) },
      };
    }
    const { to } = c;
    if (to === project)
      return { part: "messages", project, make: (doc) => setSameProject(doc, project, on, terms!.newAgent) };
    return {
      part: "messages",
      project,
      make: on ? (doc) => setRoute(doc, project, to, terms!.newAgent!) : (doc) => removeRoute(doc, project, to),
    };
  };
  /**
   * `write`, refused where another window saved first and more would go with it now than this decision says and is asked
   * by: a route's settings that are not those of before (`lost`), a service that is not among `loses`. What the other
   * window took away itself needs no question.
   */
  const asDecided = (write: Write, c: Connection, on: boolean, loses: readonly string[]): Write => {
    if (on || write.part === "account") return write;
    const refused = <Doc>(doc: Doc) => ({ values: doc, problem: T.elsewhere });
    const { project } = write;
    if (write.part === "services")
      return {
        part: "services",
        project,
        make: (doc) => {
          const made = write.make(doc);
          const lost = lostBy(assignedServices(doc, project), assignedServices(made.values, project));
          return lost.every((service) => loses.includes(service)) ? made : refused(doc);
        },
      };
    const { to } = c as Connection & { kind: "message" };
    const rules = terms!.rulesOf(project, to);
    return {
      part: "messages",
      project,
      make: (doc) => {
        const made = write.make(doc);
        const now = doc.pairs.filter((rule) => rule.fromProject === project && rule.toProject === to);
        return made.problem !== null || now.length === 0 || sameData(now, rules) ? made : refused(doc);
      },
    };
  };

  /**
   * The documents as read, cut to what a change of one project looks at, so trying one costs the same however many
   * projects there are. A record that is full is kept whole for a project not in it, whose change it then refuses.
   */
  const room = <V>(record: Readonly<Record<string, V>>) => {
    const more = canAddProject(record, "");
    return (project: string): Record<string, V> =>
      Object.hasOwn(record, project) ? { [project]: record[project]! } : more ? {} : { ...record };
  };
  const lists = room(vault?.assignments ?? {});
  const chosen = room(claude?.projectAccounts ?? {});
  const within = room(messages?.allowSameProject ?? {});
  /** `write` tried on the settings as read: why it is refused, and what a project's list becomes. */
  const tried = (write: Write, to: string | null): { problem: string | null; entries: string[] | null } => {
    const { project } = write;
    if (write.part === "services") {
      const { values, problem } = write.make({ ...vault!, assignments: lists(project) });
      return { problem, entries: assignedServices(values, project) };
    }
    if (write.part === "account")
      return { problem: write.make({ ...claude!, projectAccounts: chosen(project) }).problem, entries: null };
    const doc = { ...messages!, pairs: [...terms!.rulesOf(project, to!)], allowSameProject: within(project) };
    return { problem: wordedRefusal(write.make(doc).problem, messages!, inputs.jobStatus), entries: null };
  };
  /** The services that agents at work lose once their project's list is `after`. */
  const lostBy = (before: readonly string[], after: readonly string[]): string[] => {
    // Without the list of services nobody can say what the entries reach: what the list loses by name.
    if (index === null) return before.filter((entry) => !after.includes(entry)).map(entryLabel);
    const keeps = stillAssigned(after, runOf(after, index));
    return runOf(before, index).services.filter((service) => !keeps.has(service));
  };

  /** Why there is nothing to make or to take away, or why what is there can't be; null while it can. */
  const settled = (c: Connection, on: boolean): string | null => {
    const is = at(c);
    const p = nameOf(c.project);
    if (c.kind === "account") {
      const own = Object.hasOwn(claude!.projectAccounts, c.project);
      const label = accountLabel(claude!, c.account);
      if (on) return is === "on" ? T.already(says(c, true)) : null;
      if (is !== "on") return T.not.account(p, label);
      if (!own) return T.not.follows(label);
      return claude!.activeAccount === c.account ? T.not.sameActive(label) : null;
    }
    if (on) {
      if (is === "on") return T.already(says(c, true));
      if (c.kind !== "message") return null;
      // What the settings name and never works is taken away first; so is a rule within the project that wouldn't work
      // once it is switched on.
      const pairs = [...terms!.rulesOf(c.project, c.to)];
      if (pairs.length === 0) return null;
      const allowed = { ...messages!, pairs, allowSameProject: { [c.project]: true } };
      return routeTerms(allowed, inputs.lists).refusedBy(c.project, c.to, listed.get(c.to)?.rootPath);
    }
    if (is !== "off") return null;
    if (c.kind === "use") return T.not.use(p, entryLabel(c.entry));
    // A rule within the project that is switched off allows nothing, and goes all the same.
    return terms!.rulesOf(c.project, c.to).length > 0 ? null : T.not.message(p, nameOf(c.to));
  };

  const noteOf = (c: Connection, on: boolean): string | null => {
    const notes: string[] = [];
    if (c.kind === "use") {
      const split = on ? [] : bundlesFor(c.project, c.entry);
      if (split.length > 0) notes.push(T.split(split.map(entryLabel).join(", ")));
      if (!Object.hasOwn(vault!.assignments, c.project)) notes.push(T.ownList);
    }
    if (c.kind === "account" && !on && Object.hasOwn(claude!.projectOrders, c.project)) notes.push(T.orderGone);
    return notes.length === 0 ? null : sentences(notes);
  };

  const made = new Map<string, Decision>();
  const decided = (c: Connection, on: boolean): Decision => {
    const bar = barred(c, on);
    if (bar !== null) return { no: bar };
    if (on && !listed.has(c.project)) return { no: T.projectGone };
    const why = settled(c, on);
    if (why !== null) return { no: why };
    const write = writeOf(c, on);
    // The write itself, tried on the document as read, so whatever it would refuse is said before it is pressed.
    const { problem, entries } = tried(write, c.kind === "message" ? c.to : null);
    if (problem !== null) return { no: problem };
    const loses = entries === null ? [] : lostBy(entriesOf(c.project), entries);
    return {
      no: null,
      does: worded(T.does, c, on),
      says: says(c, on),
      note: noteOf(c, on),
      loses,
      lost: c.kind === "message" && !on ? terms!.lostOf(c.project, c.to) : [],
      write: asDecided(write, c, on, loses),
    };
  };

  return {
    at,
    barred,
    says,
    nameOf,
    bundlesFor,
    question: (c, { says, loses, lost }, working) => {
      if (c.kind !== "message")
        return {
          title: T.ask(nameOf(c.project)),
          text: T.working(working),
          facts: [{ label: T.goes, value: loses.join(", ") }],
          confirm: T.confirm,
        };
      // Both names stand in the text: a phone cuts a long title.
      return {
        title: T.askRoute,
        text: T.askRouteText(says),
        facts: [...lost, { label: T.back, value: T.backBy }],
        confirm: CONNECTION_TEXTS.sheet.askRemove,
      };
    },
    // On the whole documents, so what it says is what the write will say; one that is not read is the write's to refuse.
    trying: (undo) => {
      if (undo.part === "services" && vault !== null) {
        const { values, problem } = undo.make(vault);
        return { problem, loses: lostBy(entriesOf(undo.project), assignedServices(values, undo.project)) };
      }
      if (undo.part === "account" && claude !== null) return { problem: undo.make(claude).problem, loses: [] };
      if (undo.part === "messages" && messages !== null)
        return { problem: wordedRefusal(undo.make(messages).problem, messages, inputs.jobStatus), loses: [] };
      return { problem: null, loses: [] };
    },
    decide: (c, on) => {
      const key = `${on} ${connectionKey(c)}`;
      let decision = made.get(key);
      if (decision === undefined) made.set(key, (decision = decided(c, on)));
      return decision;
    },
  };
}

/** The press on the sheet's flat list that makes or takes away an entry: a bundle falls apart only for one of its services. */
function serviceChange(entry: string, on: boolean, is: At): ServiceChange {
  if (!on && is === "set") return { kind: "remove", entry };
  if (isBundleEntry(entry)) return { kind: on ? "whole" : "none", bundle: bundleOf(entry) };
  return { kind: on ? "on" : "off", service: entry };
}
