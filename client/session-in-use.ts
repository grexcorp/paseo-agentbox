import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { messageOf } from "../shared/one-line";
import { renewRpc, type ProjectStatus } from "../shared/rpc";
import { count } from "./count";
import { CATALOG_KEY, statusKey } from "./keys";
import type { ListRow, RowNote } from "./list";

/*
 * The row *Session in use* with *Renew Session*, the same in a workspace's panel and in a project's sheet, and the
 * presses it is made with.
 */

/** What a press left to say; null where the rows show it by themselves. */
export type Said = Pick<RowNote, "tone" | "text"> | null;

/** The presses of rows about one project, one at a time. */
export interface RowPresses {
  /** One is under way. */
  busy: boolean;
  /** The row whose press last left something to say, until that is dismissed or another begins. */
  saidAt: string | null;
  /** Runs what the row `key` was pressed for; meanwhile its line says `word`. */
  press(key: string, word: string, run: () => Promise<Said>): Promise<void>;
  /** The row with what its press does or left to say, the latter under the row `noteAt` where that is not its own. */
  drawn(row: ListRow, noteAt?: string | null): ListRow;
}

/** `failed`: what a press that failed says in place of why, where the reason may not stand: it can name an address. */
export function useRowPresses(projectId: string, failed?: string): RowPresses {
  const queryClient = useQueryClient();
  /** The press under way: the row it was made in, and what that says meanwhile. */
  const [work, setWork] = useState<{ key: string; word: string } | null>(null);
  /** What became of the last press, until it is dismissed. */
  const [said, setSaid] = useState<{ key: string; tone: RowNote["tone"]; text: string } | null>(null);
  const saidAt = said === null ? null : said.key;
  return {
    busy: work !== null,
    saidAt,
    press: async (key, word, run) => {
      setWork({ key, word });
      setSaid(null);
      try {
        const outcome = await run();
        setSaid(outcome && { key, ...outcome });
      } catch (error) {
        setSaid({ key, tone: "danger", text: failed ?? messageOf(error) });
      } finally {
        setWork(null);
        void queryClient.invalidateQueries({ queryKey: statusKey(projectId) });
      }
    },
    drawn: (row, noteAt = saidAt) => ({
      ...row,
      line: work?.key === row.key ? { state: { word: work.word, dot: "busy" } } : row.line,
      notes: said !== null && noteAt === row.key ? [{ ...said, onDismiss: () => setSaid(null) }] : [],
    }),
  };
}

/** The row for `presses.drawn`; `disabled` while another press or a change of the services is under way. */
export function useSessionInUse({
  projectId,
  status,
  disabled,
  press,
}: {
  projectId: string;
  /** The project's status as last read; undefined before. */
  status: ProjectStatus | undefined;
  disabled: boolean;
  press: RowPresses["press"];
}): ListRow {
  const queryClient = useQueryClient();
  const renew = useRpc(renewRpc);
  const newSession = async (): Promise<Said> => {
    const { agents } = await renew({ projectId });
    // The plugin read the service list anew for it.
    void queryClient.invalidateQueries({ queryKey: CATALOG_KEY });
    if (agents === 0) return { tone: "success", text: "Fetched a new session." };
    const change = `${count(agents, "agent")} ${agents === 1 ? "changes" : "change"}`;
    return { tone: "success", text: `Fetched a new session. ${change} over once idle.` };
  };
  return {
    key: "renew",
    title: "Session in use",
    line: { text: "Renewing fetches one with the latest services; agents change over once idle" },
    action: {
      label: "Renew Session",
      disabled: disabled || !status || status.assigned.length === 0,
      onPress: () => void press("renew", "Renewing…", newSession),
    },
  };
}
