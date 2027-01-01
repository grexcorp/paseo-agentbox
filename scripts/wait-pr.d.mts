// Types for scripts/wait-pr.mjs, so the TypeScript tests can import it.
export const CODES: { good: 0; bad: 1; usage: 2; noAnswer: 3; timeUp: 4 };
export interface PullRequest {
  state: "OPEN" | "MERGED" | "CLOSED";
  isInMergeQueue: boolean;
  mergeStateStatus: string;
  headRefOid: string;
  autoMergeRequest: { enabledAt: string } | null;
  commits: {
    nodes: {
      commit: {
        oid: string;
        checkSuites: { nodes: { status: string; workflowRun: { url: string } | null }[] };
        statusCheckRollup: {
          contexts: {
            nodes: { name?: string; conclusion?: string | null; context?: string; state?: string }[];
          };
        } | null;
      };
    }[];
  };
}
export interface End {
  code: number;
  text: string;
  looks?: number;
  dropped?: boolean;
  red?: MainRun;
}
export interface MainRun {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
}
export class NoPullRequest extends Error {}
export function ciEnd(pr: PullRequest, head: string, seen?: boolean): End | null;
export function mergeEnd(pr: PullRequest): End | null;
export function mainEnd(runs: MainRun[]): End | null;
export function wait(
  options: (
    | { what: "ci" | "merge"; head: string; ask: () => PullRequest | Promise<PullRequest> }
    | { what: "main"; ask: () => MainRun[] | Promise<MainRun[]> }
  ) & {
    sleep: (ms: number) => Promise<void>;
    now: () => number;
  },
): Promise<End>;
