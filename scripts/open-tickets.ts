/**
 * "What is open": every open ticket under the project folder's `.scratch/` as one table (prefix and number, title,
 * status, the fields `Blocked by`, `Parallel mit` and `Große Dateien`, and whether it is free to start), the next free
 * number in each folder, and the pull requests that are open or named by an open ticket, in their state on GitHub.
 * Runs in the project folder and in a worktree of it (scripts/worktree.sh): both read the project folder's `.scratch/`.
 * The prefixes are those of docs/agents/issue-tracker.md, "Prefixes"; the pull requests come from `gh`.
 *
 *   npm run tickets
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export interface PullRequest {
  number: number;
  title: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
}

/** GitHub's pull requests; either call may throw when GitHub cannot be asked. */
export interface Pulls {
  open(): PullRequest[];
  get(number: number): PullRequest | undefined;
}

interface Folder {
  name: string;
  prefix: string;
  /** The prefix and the other names a ticket of this folder is written with, longest first. */
  names: string[];
}

interface Ticket {
  folder: Folder;
  number: string;
  id: string;
  title: string;
  status: string;
  fields: Map<string, string>;
}

const FIELDS = ["Blocked by", "Parallel mit", "Große Dateien"] as const;
const CLOSED = new Set(["resolved", "wontfix"]);
/** Words in a `Blocked by` line that name no condition of their own. */
const FILLER = new Set(["und", "and", "bis", "merge", "von", "gemergt", "merged", "ticket", "nach", "after"]);
const NONE = new Set(["none", "keine", "keinem", "nichts", "-"]);

/** The folders of the prefix table: `| <prefix> | \`.scratch/<folder>/\` | <other names, comma separated> |`. */
function foldersOf(prefixTable: string): Map<string, Folder> {
  const folders = new Map<string, Folder>();
  for (const line of prefixTable.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    const path = cells[2] ?? "";
    if (!path.startsWith("`.scratch/") || !path.endsWith("/`")) continue;
    const name = path.slice("`.scratch/".length, -"/`".length);
    const prefix = cells[1] ?? name;
    const others = (cells[3] ?? "")
      .split(",")
      .map((other) => other.trim())
      .filter(Boolean);
    folders.set(name, { name, prefix, names: [prefix, ...others].sort((a, b) => b.length - a.length) });
  }
  return folders;
}

/** A ticket's reference: prefix and number glued for a prefix of capitals only (B27), else with a space (S6 04). */
function idOf(prefix: string, number: string): string {
  return /^[A-Z]+$/.test(prefix) ? `${prefix}${number}` : `${prefix} ${number}`;
}

/**
 * The value of each `**Field:**` line, and of each plain `Status:` line and the like for the fields read here (the
 * form docs/agents/issue-tracker.md describes), with the lines that continue it, as one line.
 */
function fieldsOf(text: string): Map<string, string> {
  const fields = new Map<string, string>();
  let current: string | undefined;
  for (const line of text.split("\n")) {
    const field =
      /^\*\*([^*:]+):?\*\*:?(.*)$/.exec(line) ?? /^(Status|Blocked by|Parallel mit|Große Dateien):(.*)$/.exec(line);
    if (field) {
      current = field[1]!.trim();
      fields.set(current, field[2]!.trim());
    } else if (current !== undefined && line.trim() !== "" && !/^[#|>-]/.test(line.trim())) {
      fields.set(current, `${fields.get(current)} ${line.trim()}`.trim());
    } else {
      current = undefined;
    }
  }
  return fields;
}

function ticketsIn(scratch: string, folders: Map<string, Folder>): { tickets: Ticket[]; next: Map<Folder, string> } {
  const tickets: Ticket[] = [];
  const next = new Map<Folder, string>();
  for (const name of readdirSync(scratch).sort()) {
    const issues = join(scratch, name, "issues");
    if (!existsSync(issues) || !statSync(issues).isDirectory()) continue;
    const folder = folders.get(name) ?? { name, prefix: name, names: [name] };
    let highest = 0;
    for (const entry of readdirSync(issues)) {
      const number = /^(\d+)-/.exec(entry)?.[1];
      if (number === undefined) continue;
      highest = Math.max(highest, Number(number));
      if (!entry.endsWith(".md") || !statSync(join(issues, entry)).isFile()) continue;
      const text = readFileSync(join(issues, entry), "utf8");
      const heading = /^# (.*)$/m.exec(text)?.[1] ?? entry;
      const fields = fieldsOf(text);
      tickets.push({
        folder,
        number,
        id: idOf(folder.prefix, number),
        title: heading.replace(/^\d+: */, "").trim(),
        status: /^[a-z-]*/.exec(fields.get("Status") ?? "")?.[0] ?? "",
        fields,
      });
    }
    next.set(folder, String(highest + 1).padStart(2, "0"));
  }
  return { tickets, next };
}

/** A word without the dots and colons around it. */
function trimDots(word: string): string {
  let start = 0;
  let end = word.length;
  while (start < end && ".:".includes(word[start]!)) start++;
  while (end > start && ".:".includes(word[end - 1]!)) end--;
  return word.slice(start, end);
}

/** A `Blocked by` line read as references: the tickets and pull requests it names, and whether it says more. */
function blockersOf(
  line: string,
  own: Folder,
  folders: Folder[],
): { tickets: { folder: Folder; number: string }[]; pulls: number[]; more: boolean } {
  const tickets: { folder: Folder; number: string }[] = [];
  const pulls: number[] = [];
  let more = false;
  // Links and notes in parentheses explain a reference; they name none. A link loses its target first, then its text.
  // Each round takes the innermost pair, so a link inside a note goes too.
  let plain = line.replace(/`[^`]*`/g, " ");
  for (let before = ""; before !== plain;) {
    before = plain;
    plain = plain.replace(/\([^()]*\)/g, " ").replace(/\[[^[\]]*\]/g, " ");
  }
  const glued = (word: string) =>
    folders
      .flatMap((candidate) => candidate.names.map((prefix) => ({ candidate, prefix })))
      .sort((a, b) => b.prefix.length - a.prefix.length)
      .find(({ prefix }) => word.startsWith(prefix) && /^\d{2}$/.test(word.slice(prefix.length)));
  for (const part of plain.split(/[,;]/)) {
    let folder = own;
    let last: number | undefined;
    let range = false;
    // A folder's name not yet followed by a number: `R16` names folder R16 before a number, else ticket 16 of R.
    let pending: string | undefined;
    const add = (into: Folder, number: number) => {
      const from = range && last !== undefined && into === folder ? last + 1 : number;
      for (let n = from; n <= number; n++) tickets.push({ folder: into, number: String(n).padStart(2, "0") });
      folder = into;
      last = number;
      range = false;
    };
    const settle = () => {
      if (pending === undefined) return;
      const ticket = glued(pending);
      if (ticket) add(ticket.candidate, Number(pending.slice(ticket.prefix.length)));
      else more = true;
      pending = undefined;
    };
    for (const raw of part.split(/\s+/)) {
      const word = trimDots(raw);
      if (word === "") continue;
      if (NONE.has(word.toLowerCase()) && tickets.length === 0 && pulls.length === 0) continue;
      if (/^\d{2}$/.test(word)) {
        pending = undefined;
        add(folder, Number(word));
        continue;
      }
      settle();
      if (/^#\d+$/.test(word)) {
        pulls.push(Number(word.slice(1)));
        continue;
      }
      if (word.toLowerCase() === "bis") {
        range = true;
        continue;
      }
      if (FILLER.has(word.toLowerCase())) continue;
      const name = word.endsWith("-Ticket") ? word.slice(0, -"-Ticket".length) : word;
      const named = folders.find((candidate) => candidate.names.includes(name));
      if (named) {
        pending = name;
        folder = named;
        continue;
      }
      const ticket = glued(word);
      if (ticket) {
        add(ticket.candidate, Number(word.slice(ticket.prefix.length)));
        continue;
      }
      more = true;
    }
    settle();
  }
  return { tickets, pulls, more };
}

/** A table cell: one line, its bars escaped. */
function cell(text: string): string {
  return text.replace(/\s+/g, " ").replaceAll("|", "\\|").trim();
}

function row(cells: string[]): string {
  return `| ${cells.map(cell).join(" | ")} |`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The report for the tickets in `scratch`, with the prefixes of `prefixTable` and the pull requests of `pulls`. */
export function report(scratch: string, prefixTable: string, pulls: Pulls): string {
  const folders = foldersOf(prefixTable);
  const { tickets, next } = ticketsIn(scratch, folders);
  const allFolders = [...new Set([...folders.values(), ...next.keys()])];
  const byKey = new Map(tickets.map((ticket) => [`${ticket.folder.name}/${ticket.number}`, ticket]));
  const open = tickets.filter((ticket) => !CLOSED.has(ticket.status)).sort((a, b) => (a.id < b.id ? -1 : 1));

  // A pull request GitHub cannot name stays unknown: a ticket waiting on it is check.
  const pull = (number: number): PullRequest | undefined => {
    try {
      return pulls.get(number);
    } catch {
      return undefined;
    }
  };

  const named = new Map<number, string[]>();
  const lines = [
    "## Open tickets",
    "",
    "Free: yes when every ticket and pull request it is blocked by is resolved or merged, check when the line names more.",
    "",
    row(["Ticket", "Title", "Status", ...FIELDS, "Free"]),
    row(["---", "---", "---", "---", "---", "---", "---"]),
  ];
  for (const ticket of open) {
    const blockedBy = ticket.fields.get("Blocked by") ?? "";
    const blockers = blockersOf(blockedBy, ticket.folder, allFolders);
    for (const number of `${ticket.fields.get("Status") ?? ""} ${blockedBy}`.match(/#\d+/g) ?? []) {
      const list = named.get(Number(number.slice(1))) ?? [];
      if (!list.includes(ticket.id)) list.push(ticket.id);
      named.set(Number(number.slice(1)), list);
    }
    const ticketStates = blockers.tickets.map(({ folder, number }) => byKey.get(`${folder.name}/${number}`)?.status);
    const pullStates = blockers.pulls.map((number) => pull(number)?.state);
    const free =
      ticketStates.some((state) => state !== undefined && state !== "resolved") ||
      pullStates.some((state) => state !== undefined && state !== "MERGED")
        ? "no"
        : blockers.more || ticketStates.includes(undefined) || pullStates.includes(undefined)
          ? "check"
          : "yes";
    lines.push(row([ticket.id, ticket.title, ticket.status, ...FIELDS.map((f) => ticket.fields.get(f) ?? ""), free]));
  }

  lines.push("", "## Next free number", "", row(["Prefix", "Folder", "Next"]), row(["---", "---", "---"]));
  for (const [folder, number] of [...next].sort(([a], [b]) => (a.prefix < b.prefix ? -1 : 1)))
    lines.push(row([folder.prefix, folder.name, number]));

  lines.push("", "## Pull requests", "");
  let failure: string | undefined;
  let shown: PullRequest[] = [];
  try {
    shown = pulls.open();
  } catch (error) {
    failure = errorText(error);
  }
  for (const number of named.keys()) {
    const found = shown.some((known) => known.number === number) ? undefined : pull(number);
    if (found) shown.push(found);
  }
  if (failure !== undefined) {
    lines.push(`GitHub could not be asked: ${failure}`, "");
    return lines.join("\n");
  }
  lines.push(row(["PR", "State", "Title", "Named in"]), row(["---", "---", "---", "---"]));
  for (const found of shown.sort((a, b) => a.number - b.number)) {
    const state = found.state === "OPEN" ? (found.isDraft ? "draft" : "open") : found.state.toLowerCase();
    lines.push(row([`#${found.number}`, state, found.title, (named.get(found.number) ?? []).join(", ")]));
  }
  lines.push("");
  return lines.join("\n");
}

/** `gh` with JSON output; throws with its error text when it fails. */
function gh(args: string[]): unknown {
  const result = spawnSync("gh", [...args, "--json", "number,title,state,isDraft"], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `gh exited with ${result.status}`);
  return JSON.parse(result.stdout);
}

function main(): void {
  const root = join(import.meta.dirname, "..");
  const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: root,
    encoding: "utf8",
  });
  if (common.status !== 0) throw new Error(`git rev-parse failed: ${common.stderr.trim()}`);
  const scratch = join(dirname(common.stdout.trim()), ".scratch");
  const prefixTable = readFileSync(join(root, "docs", "agents", "issue-tracker.md"), "utf8");
  const cache = new Map<number, PullRequest | undefined>();
  const pulls: Pulls = {
    open: () => gh(["pr", "list", "--state", "open", "--limit", "100"]) as PullRequest[],
    get: (number) => {
      if (!cache.has(number)) cache.set(number, gh(["pr", "view", String(number)]) as PullRequest);
      return cache.get(number);
    },
  };
  process.stdout.write(report(scratch, prefixTable, pulls));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
