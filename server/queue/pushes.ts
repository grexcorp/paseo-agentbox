// The words of the queue's pushes. They name the project and the number of an entry, never its title or its text, which
// may hold anything and would show on a locked screen.
import { QUEUE_PUSH_KIND } from "../../shared/queue-rpc";
import type { PluginHost } from "../stop";
import type { WAITS_MS } from "./planner";

export type QueuePush =
  /** The queue stands still, because of the entry `number`, or of something else (null). */
  | { what: "stopped"; number: number | null }
  | { what: "waits"; number: number; long: keyof typeof WAITS_MS }
  | { what: "interrupted"; count: number };

function said(push: QueuePush): string {
  switch (push.what) {
    case "stopped":
      return push.number === null ? "the queue has stopped" : `the queue has stopped at entry ${push.number}`;
    case "waits":
      return `entry ${push.number} has waited for you for ${push.long === "2h" ? 2 : 24} hours`;
    case "interrupted":
      return `a restart interrupted ${push.count === 1 ? "1 entry" : `${push.count} entries`}`;
  }
}

const BODY = {
  stopped: "Nothing starts until you have had a look. Chats at work go on.",
  waits: "It keeps its place until you close it.",
  interrupted: "Their chats go on once you tell them to.",
} as const;

/** The push as Paseo sends it; `project` is the project's name, null while not known, `agentId` the chat it opens. */
export function queuePush(
  push: QueuePush,
  project: string | null,
  agentId: string | null,
): Parameters<PluginHost["notify"]>[0] {
  const text = `${project ?? "Agentbox"}: ${said(push)}`;
  return {
    title: text,
    body: BODY[push.what],
    // Without a chat to open it opens the tab (`openPushTab` in client/nav.tsx).
    ...(agentId === null ? { data: { kind: QUEUE_PUSH_KIND } } : { open: { type: "agent" as const, agentId } }),
  };
}
