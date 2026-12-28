import type { ClaudeSettings } from "../shared/claude-settings";
import { setProjectAccount } from "../shared/claude-settings";
import { sameData } from "../shared/same-data";
import { canAddProject, type Changed, type Settings as VaultSettings } from "../shared/settings";
import {
  MAX_LIST,
  ROUTE_WRITE_TEXTS,
  type PairRule,
  type Refusal,
  type Settings as MessagesSettings,
} from "../shared/switchboard/settings";
import type { Write } from "./connections-change";
import { CONNECTION_TEXTS } from "./connections-texts";
import { notHereRefusal } from "./sb-phase";

/*
 * What a change of a connection wrote, kept beside its write, so it can be taken back: the one part of the document it
 * touched, as it was right before and right after, on the document it was made on. Undo puts that part back exactly as
 * it was, and only where it is still as the change left it: what was changed there since stays, and Undo says so. Where
 * it is as it was already there is nothing to write.
 */

/** One part of a document a change touches: read from it as data, and put back as an older document had it. */
interface Part<Doc, Problem> {
  of(doc: Doc): unknown;
  /** Whether what the part names or falls back to in `was` is still there and the same in `doc`. */
  holds(doc: Doc, was: Doc): boolean;
  put(doc: Doc, was: Doc): Changed<Doc, Problem>;
}

/** A write that keeps what it changed. */
export interface Tracked {
  write: Write;
  /** What takes the change back; null while it changed nothing: not written yet, refused, or it was so already. */
  undo(): Write | null;
}

/**
 * `make`, keeping the document it was last made on: a write is made again where another window saved first, and only the
 * last one is saved. Where the part comes out as it was, the document is given back as it came, so nothing is written.
 * Where it stands already as it was last made, it is made: saved and only the answer lost, or another window did the
 * same. Which of the two can't be told, so there is no Undo.
 */
function keeping<Doc, Problem>(make: (doc: Doc) => Changed<Doc, Problem | string>, part: Part<Doc, Problem | string>) {
  let last: { was: Doc; left: unknown } | null = null;
  return {
    make: (doc: Doc): Changed<Doc, Problem | string> => {
      const before = last;
      last = null;
      if (before !== null && sameData(part.of(doc), before.left)) return { values: doc, problem: null };
      const changed = make(doc);
      if (changed.problem !== null) return changed;
      const left = part.of(changed.values);
      if (sameData(part.of(doc), left)) return { values: doc, problem: null };
      last = { was: doc, left };
      return changed;
    },
    back: () => {
      if (last === null) return null;
      const { was, left } = last;
      return (doc: Doc): Changed<Doc, Problem | string> => {
        const now = part.of(doc);
        if (part.holds(doc, was)) {
          // Back already, as where it was saved and the answer was lost: there is nothing left to write.
          if (sameData(now, part.of(was))) return { values: doc, problem: null };
          if (sameData(now, left)) return part.put(doc, was);
        }
        return { values: doc, problem: CONNECTION_TEXTS.change.since };
      };
    },
  };
}

/** `write`, with what it changed kept for Undo; `to`: the project a route goes to, where the write is of one. */
export function tracked(write: Write, to: string | null): Tracked {
  const { project } = write;
  switch (write.part) {
    case "services": {
      const { make, back } = keeping(write.make, servicesOf(project));
      return { write: { ...write, make }, undo: () => withMake(back(), (made) => ({ ...write, make: made })) };
    }
    case "account": {
      const { make, back } = keeping(write.make, accountOf(project));
      return { write: { ...write, make }, undo: () => withMake(back(), (made) => ({ ...write, make: made })) };
    }
    case "messages": {
      const { make, back } = keeping(write.make, routeOf(project, to ?? project));
      return { write: { ...write, make }, undo: () => withMake(back(), (made) => ({ ...write, make: made })) };
    }
  }
}

const withMake = <T>(made: T | null, write: (made: T) => Write): Write | null => (made === null ? null : write(made));

const own = <T>(record: Readonly<Record<string, T>>, id: string): T | null =>
  Object.hasOwn(record, id) ? record[id]! : null;

/** `record` with what `was` has for `id`, and without `id` where it has nothing. */
function asIn<T>(record: Readonly<Record<string, T>>, was: Readonly<Record<string, T>>, id: string): Record<string, T> {
  if (Object.hasOwn(was, id)) return { ...record, [id]: was[id]! };
  const { [id]: _now, ...rest } = record;
  return rest;
}

/** A project's own list of services, or that it follows the defaults: then only while they are what they were. */
const servicesOf = (project: string): Part<VaultSettings, string> => ({
  of: (doc) => own(doc.assignments, project),
  holds: (doc, was) => Object.hasOwn(was.assignments, project) || sameData(doc.defaultServices, was.defaultServices),
  put: (doc, was) => ({
    values: { ...doc, assignments: asIn(doc.assignments, was.assignments, project) },
    problem: null,
  }),
});

/** A project's own account with its order after that, or that it follows the active one: then only while that is the same. */
const accountOf = (project: string): Part<ClaudeSettings, string> => ({
  of: (doc) => [own(doc.projectAccounts, project), own(doc.projectOrders, project)],
  holds: (doc, was) => {
    if (!Object.hasOwn(was.projectAccounts, project)) return doc.activeAccount === was.activeAccount;
    // An account taken off the list since is not given again.
    const now = new Set(doc.accounts.map(({ name }) => name));
    const named = new Set([was.projectAccounts[project]!, ...(own(was.projectOrders, project) ?? [])]);
    return was.accounts.every(({ name }) => !named.has(name) || now.has(name));
  },
  put: (doc, was) => {
    const account = own(was.projectAccounts, project);
    if (account !== null && doc.accounts.some(({ name }) => name === account)) {
      const { problem } = setProjectAccount(doc, project, account);
      if (problem !== null) return { values: doc, problem };
    }
    return {
      values: {
        ...doc,
        projectAccounts: asIn(doc.projectAccounts, was.projectAccounts, project),
        projectOrders: asIn(doc.projectOrders, was.projectOrders, project),
      },
      problem: null,
    };
  },
});

/** Every rule of the route from a project to another, and for one within a project its switch. */
const routeOf = (from: string, to: string): Part<MessagesSettings, Refusal> => {
  const ofRoute = (rule: PairRule) => rule.fromProject === from && rule.toProject === to;
  return {
    of: (doc) => [doc.pairs.filter(ofRoute), from === to ? own(doc.allowSameProject, from) : null],
    holds: () => true,
    put: (doc, was) => {
      const refused = (problem: Refusal) => ({ values: doc, problem });
      const elsewhere = notHereRefusal(doc);
      if (elsewhere !== null) return refused(elsewhere);
      const pairs = doc.pairs.filter((rule) => !ofRoute(rule));
      // Each back at its place, so the list reads as before; where others came or went, as near to it as there is.
      was.pairs.forEach((rule, at) => {
        if (ofRoute(rule)) pairs.splice(at, 0, rule);
      });
      if (pairs.length > MAX_LIST) return refused(ROUTE_WRITE_TEXTS.full);
      if (from !== to) return { values: { ...doc, pairs }, problem: null };
      if (Object.hasOwn(was.allowSameProject, from) && !canAddProject(doc.allowSameProject, from))
        return refused(ROUTE_WRITE_TEXTS.projectsFull);
      return {
        values: { ...doc, pairs, allowSameProject: asIn(doc.allowSameProject, was.allowSameProject, from) },
        problem: null,
      };
    },
  };
};
