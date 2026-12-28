import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { claudeBackRpc } from "../shared/claude-rpc";
import { accountOrder, setProjectAccount, type ClaudeSettings } from "../shared/claude-settings";
import { messageOf } from "../shared/one-line";
import type { Changed } from "../shared/settings";
import { accountOptions } from "./claude-view";
import { CLAUDE_STATUS_KEY } from "./keys";
import { RowMore, type RowAction } from "./list";
import { CHANGE_ORDER, orderOffered, SET_OWN_ORDER, USE_ORDER_FOR_ALL, type HomeRow } from "./order-view";
import { SettingsSelect } from "./paseo-rows";
import { showAnew } from "./read-again";

/** Which Claude account a project's agents get, as its sheet and the Claude accounts tab change it. */
interface Given {
  id: string;
  values: ClaudeSettings;
  /** Saves a change that may be refused, and says the refusal or a failed write; true once saved. */
  saveChanged(change: (values: ClaudeSettings) => Changed<ClaudeSettings>): Promise<boolean>;
  /** A change of it is still being saved. */
  saving: boolean;
}

/** A project's order at a limit: the one for all, or its own, with the way back to the one for all. */
export function ProjectOrder({
  id,
  values,
  saveChanged,
  saving,
  order,
  theme,
}: Given & { order(): void; theme: PluginTheme }) {
  const { own } = accountOrder(values, id);
  if (!orderOffered(values, own)) return null;
  return own ? (
    <RowMore
      actions={[
        { label: CHANGE_ORDER, disabled: saving, onPress: order },
        {
          label: USE_ORDER_FOR_ALL,
          disabled: saving,
          onPress: () => void saveChanged((v) => setProjectAccount(v, id, null)),
        },
      ]}
      theme={theme}
    />
  ) : (
    <RowMore
      notes={["At a limit it goes on in the order for all projects"]}
      actions={[{ label: SET_OWN_ORDER, disabled: saving, onPress: order }]}
      theme={theme}
    />
  );
}

const ACTIVE = "__active__";

/** The choice of a project's account: one of its own, or the active one. */
export function ProjectAccount({ id, label, values, saveChanged, saving }: Given & { label: string }) {
  return (
    <SettingsSelect
      label={label}
      disabled={saving}
      value={values.projectAccounts[id] ?? ACTIVE}
      options={[{ label: "The active account", value: ACTIVE }, ...accountOptions(values.accounts)]}
      onValueChange={(value) => void saveChanged((v) => setProjectAccount(v, id, value === ACTIVE ? null : value))}
    />
  );
}

/** The way back of a project (null: of the agents without one) that was moved to another account at a limit. */
export function useWayBack(): (id: string | null, home: Pick<HomeRow, "back">) => RowAction | null {
  const goBack = useRpc(claudeBackRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [going, setGoing] = useState<ReadonlySet<string | null>>(new Set());
  const send = async (id: string | null) => {
    setGoing((all) => new Set([...all, id]));
    try {
      await showAnew(queryClient, CLAUDE_STATUS_KEY, () => goBack({ projectId: id }));
    } catch (error) {
      toast.error(messageOf(error));
    } finally {
      setGoing((all) => new Set([...all].filter((other) => other !== id)));
    }
  };
  return (id, { back }) =>
    back === null ? null : { label: back, disabled: going.has(id), onPress: () => void send(id) };
}
