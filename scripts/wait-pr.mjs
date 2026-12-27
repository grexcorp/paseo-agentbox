// Waits for a pull request and says how it ended, so a chat starts one background command and ends its turn:
// `node scripts/wait-pr.mjs ci <n>` for the checks of the commit checked out here, right after its push;
// `node scripts/wait-pr.mjs merge <n>` once it is in the merge queue. The exit code is the answer (`CODES`), so no
// pipe may follow it. `gh pr checks --watch` is not enough: right after a push it shows the last commit's checks or
// none, a job that needs others is listed only once they ended, and nothing of it tells when the queue drops a pull
// request.
import { spawnSync } from "node:child_process";

/**
 * The exit codes: it went well; it did not; the command does not fit (no such pull request, another commit checked
 * out); GitHub cannot be asked; still open when the time was up.
 */
export const CODES = { good: 0, bad: 1, usage: 2, noAnswer: 3, timeUp: 4 };

const EVERY_MS = 60_000;
const LIMIT_MS = 90 * 60_000;
/** Failed questions in a row after which the wait ends: one lost connection says nothing about the pull request. */
const LOST = 5;
const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"]);

const QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
  state isInMergeQueue mergeStateStatus headRefOid autoMergeRequest{enabledAt}
  commits(last:1){nodes{commit{oid
    checkSuites(first:50){nodes{status workflowRun{url}}}
    statusCheckRollup{contexts(first:100){nodes{... on CheckRun{name conclusion} ... on StatusContext{context state}}}}
  }}}}}}`;

const short = (oid) => oid.slice(0, 7);
const closed = { code: CODES.bad, text: "closed without a merge" };
const conflict = { code: CODES.bad, text: "it has a conflict with main", looks: 2 };

/**
 * How the checks of `head` stand: null while they run. `seen`: whether an earlier look showed the pull request at
 * `head`; until then GitHub may still show the commit before the push. `looks` of an end, here and in `mergeEnd`: how
 * many looks in a row must give it before it counts, for what GitHub also shows for a moment on the way.
 */
export function ciEnd(pr, head, seen = true) {
  const commit = pr.commits.nodes[0]?.commit;
  if (pr.headRefOid !== head || commit?.oid !== head) {
    const text = `it is at ${short(pr.headRefOid)}, checked out beside this script is ${short(head)}`;
    return { code: CODES.usage, text, looks: seen || pr.state !== "OPEN" ? 1 : 4 };
  }
  if (pr.state === "CLOSED") return closed;
  // A suite without a workflow run belongs to an app that may never report.
  const runs = commit.checkSuites.nodes.filter((suite) => suite.workflowRun);
  if (runs.length === 0 && pr.state === "MERGED") return { code: CODES.bad, text: "merged, and no check ran" };
  // GitHub starts no run for a pull request with a conflict.
  if (runs.length === 0) return pr.mergeStateStatus === "DIRTY" ? conflict : null;
  if (runs.some((suite) => suite.status !== "COMPLETED")) return null;
  const checks = commit.statusCheckRollup?.contexts.nodes ?? [];
  const red = checks.filter((check) => FAILED.has(check.conclusion ?? check.state)).map((c) => c.name ?? c.context);
  const where = runs.map((suite) => suite.workflowRun.url).join(" ");
  if (checks.length === 0) return { code: CODES.bad, text: `no check ran: ${where}` };
  if (red.length > 0) return { code: CODES.bad, text: `red: ${red.join(", ")}: ${where}` };
  return { code: CODES.good, text: `green: ${checks.length} checks of ${short(head)}` };
}

/** How the merge ended: null while the pull request is in the queue or waits for its checks to enter it. */
export function mergeEnd(pr) {
  if (pr.state === "MERGED") return { code: CODES.good, text: "merged" };
  if (pr.state === "CLOSED") return closed;
  if (pr.isInMergeQueue) return null;
  if (pr.mergeStateStatus === "DIRTY") return conflict;
  if (pr.autoMergeRequest) {
    const ci = ciEnd(pr, pr.headRefOid);
    return ci?.code === CODES.bad ? ci : null;
  }
  // Just merged, not in the queue yet, or dropped from it: the next look tells.
  return { code: CODES.bad, text: "not in the merge queue and not merged", looks: 2, dropped: true };
}

/** What `ask` throws when GitHub did answer, and asking again would change nothing. */
export class NoPullRequest extends Error {}

/** Asks with `ask` until `what` ("ci" or "merge") has ended: its code and one line. */
export async function wait({ what, head, ask, sleep, now }) {
  const start = now();
  let lost = 0;
  let seen = false;
  let last = null;
  let looks = 0;
  for (;;) {
    let pr;
    try {
      pr = await ask();
      lost = 0;
    } catch (error) {
      if (error instanceof NoPullRequest) return { code: CODES.usage, text: error.message };
      if (++lost >= LOST) return { code: CODES.noAnswer, text: `GitHub cannot be asked: ${error.message}` };
    }
    if (pr) {
      const end = what === "ci" ? ciEnd(pr, head, seen) : mergeEnd(pr);
      seen ||= pr.headRefOid === head;
      looks = end && end.text === last ? looks + 1 : 1;
      last = end?.text ?? null;
      if (end && looks >= (end.looks ?? 1)) return end;
    }
    if (now() - start >= LIMIT_MS) return { code: CODES.timeUp, text: "still open when the time was up" };
    await sleep(EVERY_MS);
  }
}

/** The stdout of a program that ended well, run in this script's checkout; throws with what it said else. */
function output(program, args) {
  const { status, error, stdout, stderr } = spawnSync(program, args, {
    cwd: import.meta.dirname,
    encoding: "utf8",
    timeout: 60_000,
  });
  if (error) throw error;
  if (status !== 0) throw new Error(stderr.trim() || `${program} exited with ${status}`);
  return stdout;
}

function askGitHub(number) {
  const args = ["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-F", `number=${number}`];
  try {
    return JSON.parse(output("gh", [...args, "-f", `query=${QUERY}`])).data.repository.pullRequest;
  } catch (error) {
    if (/Could not resolve to a PullRequest/.test(error.message)) throw new NoPullRequest("no such pull request");
    throw error;
  }
}

/** The queue's last run of the pull request, as one line. */
function lastQueueRun(number) {
  const runs = JSON.parse(output("gh", ["api", "repos/{owner}/{repo}/actions/runs?event=merge_group&per_page=50"]));
  const run = runs.workflow_runs.find((one) => one.head_branch.includes(`/pr-${number}-`));
  return run ? `${run.conclusion ?? run.status}: ${run.html_url}` : "no run of the queue found";
}

if (import.meta.main) {
  const [what, number] = process.argv.slice(2);
  if (!["ci", "merge"].includes(what) || !/^[1-9]\d*$/.test(number ?? "")) {
    console.error("usage: node scripts/wait-pr.mjs ci|merge <pull request number>");
    process.exit(CODES.usage);
  }
  // Set first, so an error on the way never ends as "red": Node's own code for it is 1.
  process.exitCode = CODES.noAnswer;
  try {
    const { code, text, dropped } = await wait({
      what,
      head: what === "ci" ? output("git", ["rev-parse", "HEAD"]).trim() : "",
      ask: () => askGitHub(number),
      sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
      now: Date.now,
    });
    process.exitCode = code;
    console.log(`#${number} ${text}`);
    if (dropped) console.log(lastQueueRun(number));
  } catch (error) {
    console.error(error.message);
  }
}
