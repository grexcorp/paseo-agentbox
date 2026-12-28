import { entryLabel } from "../shared/assignment";
import type { At, Connection, Deciding } from "./connections-change";
import { failing, reasonOf, type Thing } from "./connections-focus";
import type { ConnectionsModel } from "./connections-model";
import { idLabel } from "./connections-sheet-view";
import { CONNECTION_TEXTS } from "./connections-texts";
import type { RowLine } from "./list";

/*
 * The choice of the projects connected to what is in the middle of the Connections page, worked out without React: who
 * uses a service, who runs with an account, who may message a project. Each row is one connection, and what its switch
 * may do is what `deciding` says of it.
 */

const T = CONNECTION_TEXTS.change;

/** One project of the choice. */
export interface ChoiceRow {
  project: string;
  title: string;
  /** `set`: the settings name it and it gives nothing, so its row has *Remove* and no switch, which would show it as on. */
  at: At;
  line: RowLine | null;
  /** It can't be changed now. */
  locked: boolean;
  /** The switch read aloud. */
  says: string;
  connection: Connection;
}

export interface ChoiceView {
  title: string;
  /** What keeps every project from being chosen, said once above them. */
  above: string | null;
  rows: ChoiceRow[];
}

/** The projects for `to` (a service, an account, or a project to be messaged), each with a switch that is on exactly where it is so; null once what it is about is gone. */
export function choiceView(to: Thing, model: ConnectionsModel, by: Deciding): ChoiceView | null {
  const account = to.kind === "account" ? model.accounts.find((a) => a.name === to.key) : undefined;
  const target = to.kind === "project" ? model.projects.find((p) => p.id === to.key) : undefined;
  if ((to.kind === "account" && account === undefined) || (to.kind === "project" && target === undefined)) return null;
  const connectionOf = (project: string): Connection =>
    to.kind === "service"
      ? { kind: "use", project, entry: to.key }
      : to.kind === "account"
        ? { kind: "account", project, account: to.key }
        : { kind: "message", project, to: to.key };
  const any = connectionOf("");
  const above = by.barred(any, false) ?? by.barred(any, true);
  // Why a route that is set doesn't work, by the project it comes from.
  const fails = new Map(
    (target?.routes?.in ?? []).flatMap((r) => (failing(r) ? [[r.from.id, reasonOf(r, r.from.id)] as const] : [])),
  );
  const row = (project: string, title: string, how: string | null): ChoiceRow => {
    const connection = connectionOf(project);
    const at = by.at(connection);
    const { no } = by.decide(connection, at === "off");
    const off = no === null || no === above ? null : no;
    const line: RowLine | null =
      at === "set"
        ? { look: to.kind === "service" ? CONNECTION_TEXTS.page.gone : by.decide(connection, true).no }
        : fails.has(project)
          ? { look: fails.get(project)! }
          : off !== null
            ? { text: off }
            : how === null
              ? null
              : { text: how };
    return { project, title, at, line, locked: no !== null, says: by.says(connection, true), connection };
  };
  /** What else a project's row says: how it gets the service or which account it has now. */
  const howOf = ({ id, account: runs, entries, how }: ConnectionsModel["projects"][number]): string | null => {
    const connection = connectionOf(id);
    if (to.kind === "service") {
      const through = by.at(connection) === "on" ? by.bundlesFor(id, to.key) : [];
      if (through.length === 0 || entries?.some(({ entry }) => entry === to.key)) return null;
      return T.fromBundle(through.map(entryLabel).join(", "));
    }
    if (to.kind === "project") return null;
    if (by.at(connection) === "on") return runs?.name === to.key ? null : how;
    return runs === null ? CONNECTION_TEXTS.noAccount : T.runsWith(runs.label);
  };
  const gone = (target?.routes?.in ?? []).filter(({ from }) => !from.listed);
  return {
    title:
      to.kind === "service"
        ? T.chooseUse(entryLabel(to.key))
        : account !== undefined
          ? T.chooseAccount(account.label)
          : T.chooseFrom(target!.title),
    above,
    rows: [
      ...model.projects.filter((p) => p !== target).map((p) => row(p.id, p.title, howOf(p))),
      ...gone.map(({ from }) => row(from.id, idLabel(from.title), null)),
    ],
  };
}
