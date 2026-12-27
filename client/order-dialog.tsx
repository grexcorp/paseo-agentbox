import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { MAX_ORDER, setAccountOrder, type ClaudeSettings } from "../shared/claude-settings";
import type { Changed } from "../shared/settings";
import { accountMark } from "./claude-view";
import { mutedTextColor, quietTextColor } from "./colors";
import { useDialogWrite } from "./dialog-write";
import { cardDivider } from "./edges";
import { movedBy, ORDER_FULL, ORDER_LEFT_OUT, ORDER_TEXT, orderDialog, orderItems, type OrderItem } from "./order-view";
import { ROW, SPACE, TARGET } from "./shapes";
import { SAVE_TEXTS } from "./ui-texts";
import { AccountMark, Dialog, DialogButtons, DialogText, useControlSizing } from "./visuals";
import { grow, Words } from "./words";

/** The buttons of an account in the order; after a press the focus stays with the account that moved. */
type Press = "up" | "down" | "out";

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
  const button = (name: string, press: Press, icon: string, label: string, off: boolean, onPress: () => void) => (
    <PlaceButton
      icon={icon}
      label={label}
      disabled={busy || off}
      onPress={onPress}
      held={(view) => {
        if (view === null || off) buttons.current.delete(`${name}:${press}`);
        else buttons.current.set(`${name}:${press}`, view);
      }}
      theme={theme}
    />
  );
  return (
    <Dialog title={view.title} close={() => (busy ? undefined : close())}>
      <DialogText text={ORDER_TEXT} theme={theme} />
      <View>
        {order.map((item, i) => (
          <Item key={item.name} item={item} place={i + 1} ruled={i > 0} theme={theme}>
            {button(item.name, "up", "ArrowUp", `Move ${item.title} up from place ${i + 1}`, i === 0, () =>
              move(i, -1),
            )}
            {button(
              item.name,
              "down",
              "ArrowDown",
              `Move ${item.title} down from place ${i + 1}`,
              i === order.length - 1,
              () => move(i, 1),
            )}
            {button(item.name, "out", "X", `Take ${item.title} out`, order.length === 1, () =>
              setTyped(names.filter((name) => name !== item.name)),
            )}
          </Item>
        ))}
      </View>
      {rest.length === 0 ? null : (
        <View>
          <DialogText text={names.length < MAX_ORDER ? ORDER_LEFT_OUT : ORDER_FULL} tone="quiet" theme={theme} />
          {rest.map((item, i) => (
            <Item key={item.name} item={item} place={null} ruled={i > 0} theme={theme}>
              <PlaceButton
                icon="Plus"
                label={`Add ${item.title} at the end`}
                disabled={busy || names.length >= MAX_ORDER}
                onPress={() => setTyped([...names, item.name])}
                theme={theme}
              />
            </Item>
          ))}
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

/** An account of the dialog: its place, its mark, its name with a quiet line, and what a press does at its end. */
function Item({
  item,
  place,
  ruled,
  theme,
  children,
}: {
  item: OrderItem;
  place: number | null;
  ruled: boolean;
  theme: PluginTheme;
  children: ReactNode;
}) {
  const { px } = grow(theme);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: ROW.minHeight[useControlSizing()],
        ...(ruled ? cardDivider(theme, "paseo") : {}),
      }}
    >
      <Words
        theme={theme}
        size="small"
        line="small"
        style={{ width: px(24), color: quietTextColor(theme.colors), fontVariant: ["tabular-nums"] }}
      >
        {place === null ? "" : String(place)}
      </Words>
      <AccountMark mark={accountMark(item.title, item.slot)} theme={theme} />
      <View style={{ flex: 1, minWidth: 0, marginLeft: SPACE.m, paddingVertical: SPACE.s }}>
        <Words theme={theme} size="base" line="base" style={{ color: theme.colors.foreground }}>
          {item.title}
        </Words>
        {item.line === null ? null : (
          <Words theme={theme} size="small" line="small" style={{ color: quietTextColor(theme.colors) }}>
            {item.line}
          </Words>
        )}
      </View>
      {children}
    </View>
  );
}

/** One of an account's buttons: only its icon, named aloud with the account. */
function PlaceButton({
  icon,
  label,
  disabled,
  onPress,
  held,
  theme,
}: {
  icon: string;
  label: string;
  disabled: boolean;
  onPress(): void;
  held?: (view: View | null) => void;
  theme: PluginTheme;
}) {
  const target = Math.max(TARGET[useControlSizing()], SPACE.xl + SPACE.s);
  return (
    <Pressable
      ref={held}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{ width: target, height: target, alignItems: "center", justifyContent: "center" }}
    >
      <Icon
        name={icon}
        size={grow(theme).px(ROW.lead)}
        color={disabled ? mutedTextColor(theme.colors) : theme.colors.foreground}
      />
    </Pressable>
  );
}
