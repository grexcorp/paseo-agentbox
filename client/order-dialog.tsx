import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { MAX_ORDER, setAccountOrder, type ClaudeSettings } from "../shared/claude-settings";
import type { Changed } from "../shared/settings";
import { accountMark } from "./claude-view";
import { useDialogWrite } from "./dialog-write";
import { PlaceList, type PlaceButton } from "./list";
import {
  movedBy,
  ORDER_FULL,
  ORDER_LEFT_OUT,
  ORDER_TEXT,
  orderDialog,
  orderItems,
  orderPress,
  type OrderItem,
} from "./order-view";
import { SAVE_TEXTS } from "./ui-texts";
import { Dialog, DialogButtons, DialogText } from "./visuals";

/** The buttons of an account in the order; after a press the focus stays with the account that moved. */
type Press = "up" | "down" | "out";
const ICONS: Readonly<Record<Press, string>> = { up: "ArrowUp", down: "ArrowDown", out: "X" };

/**
 * The dialog that orders the accounts agents go on with at a limit: for all, or for one `project`. Each account is moved
 * one place at a press, so it works alike by touch, by keyboard and read aloud; only *Save Order* writes.
 */
export function OrderDialog({
  project,
  values,
  saveChanged,
  close,
  theme,
}: {
  project: { id: string; title: string } | null;
  values: ClaudeSettings;
  saveChanged(change: (values: ClaudeSettings) => Changed<ClaudeSettings>): Promise<boolean>;
  close(): void;
  theme: PluginTheme;
}) {
  const view = orderDialog(values, project);
  // Undefined until something was moved, so a change made elsewhere meanwhile still shows.
  const [typed, setTyped] = useState<readonly string[] | undefined>(undefined);
  const { busy, send } = useDialogWrite(close);
  const { order, rest } = orderItems(values, typed ?? view.names);
  const names = order.map(({ name }) => name);
  const id = project?.id ?? null;
  const buttons = useRef(new Map<string, View>());
  const [pressed, setPressed] = useState<{ name: string; press: Press } | null>(null);
  useEffect(() => {
    if (pressed === null) return;
    // At an end its button can't be pressed any more: the other one then.
    const other: Press = pressed.press === "up" ? "down" : "up";
    (
      buttons.current.get(`${pressed.name}:${pressed.press}`) ?? buttons.current.get(`${pressed.name}:${other}`)
    )?.focus();
  }, [pressed]);
  const move = (place: number, by: -1 | 1) => {
    setTyped(movedBy(names, place, by));
    setPressed({ name: names[place]!, press: by === -1 ? "up" : "down" });
  };
  const off = (place: number, press: Press) =>
    press === "up" ? place === 0 : press === "down" ? place === order.length - 1 : order.length === 1;
  const button = (name: string, place: number, press: Press, onPress: () => void): PlaceButton => ({
    icon: ICONS[press],
    label: orderPress(order[place]!, press),
    disabled: busy || off(place, press),
    onPress,
    held: (view: View | null) => {
      if (view === null || off(place, press)) buttons.current.delete(`${name}:${press}`);
      else buttons.current.set(`${name}:${press}`, view);
    },
  });
  const row = ({ name, title, slot, line }: OrderItem) => ({ key: name, mark: accountMark(title, slot), title, line });
  return (
    <Dialog title={view.title} close={() => (busy ? undefined : close())}>
      <DialogText text={ORDER_TEXT} theme={theme} />
      <PlaceList
        rows={order.map((item, i) => ({
          ...row(item),
          place: i + 1,
          buttons: [
            button(item.name, i, "up", () => move(i, -1)),
            button(item.name, i, "down", () => move(i, 1)),
            button(item.name, i, "out", () => setTyped(names.filter((name) => name !== item.name))),
          ],
        }))}
        theme={theme}
      />
      {rest.length === 0 ? null : (
        <View>
          <DialogText text={names.length < MAX_ORDER ? ORDER_LEFT_OUT : ORDER_FULL} tone="quiet" theme={theme} />
          <PlaceList
            rows={rest.map((item) => ({
              ...row(item),
              place: null,
              buttons: [
                {
                  icon: "Plus",
                  label: `Add ${item.title} at the end`,
                  disabled: busy || names.length >= MAX_ORDER,
                  onPress: () => setTyped([...names, item.name]),
                },
              ],
            }))}
            theme={theme}
          />
        </View>
      )}
      <DialogButtons
        confirm="Save Order"
        disabled={names.length === 0 || (view.set && names.join() === view.names.join())}
        work={{ word: SAVE_TEXTS.saving, now: busy }}
        onConfirm={() => send(() => saveChanged((v) => setAccountOrder(v, id, names)))}
        close={close}
        aside={
          view.back === null
            ? null
            : {
                label: view.back,
                disabled: busy,
                onPress: () => send(() => saveChanged((v) => setAccountOrder(v, id, null))),
              }
        }
        theme={theme}
      />
    </Dialog>
  );
}
