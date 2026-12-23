import { useState } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsAction } from "@getpaseo/plugin/client/ui";
import { quietTextColor } from "./colors";
import { useDialogWrite } from "./dialog-write";
import { DIALOG_TEXTS } from "./ui-texts";
import { Button, Dialog } from "./visuals";
import { Words } from "./words";

/*
 * The one settings row that takes something away for good: its button only opens a dialog, which names the thing and
 * says what goes and what that means for agents, and only the red button there writes. So no press deletes at once
 * (L13), and every deletion asks the same way.
 */

/** What the row's button and its dialog say. */
export interface RemoveDialog {
  /** The row's button; it opens the dialog, so it ends with "…". */
  open: string;
  /** Asks with the thing's name. */
  title: string;
  /** What goes, and what that means for agents. */
  text: readonly string[];
  /** What goes, one quiet line each, where it is more than the title names. */
  items?: readonly string[];
  /** The red button: the verb and the thing. */
  confirm: string;
}

export function RemoveRow({
  label,
  hint,
  dialog,
  disabled = false,
  write,
  theme,
}: {
  label: string;
  hint?: string;
  dialog: RemoveDialog;
  disabled?: boolean;
  /** Takes it away; true once it is gone (then the dialog closes), else it said why in a toast and the dialog stays. */
  write(): Promise<boolean>;
  theme: PluginTheme;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <SettingsAction
        label={label}
        hint={hint}
        actionLabel={dialog.open}
        disabled={disabled || asking}
        onPress={() => setAsking(true)}
      />
      {asking ? <RemoveAsk dialog={dialog} write={write} close={() => setAsking(false)} theme={theme} /> : null}
    </>
  );
}

/** The dialog that asks, a component of its own: cancelled while it writes, it is gone, so a late answer closes nothing (D4). */
function RemoveAsk({
  dialog,
  write,
  close,
  theme,
}: {
  dialog: RemoveDialog;
  write(): Promise<boolean>;
  close(): void;
  theme: PluginTheme;
}) {
  const { busy, send } = useDialogWrite(close);
  return (
    <Dialog title={dialog.title} close={close}>
      {dialog.text.map((line) => (
        <Words key={line} theme={theme} size="base" line="base" style={{ color: theme.colors.foreground }}>
          {line}
        </Words>
      ))}
      {(dialog.items ?? []).map((item) => (
        <Words key={item} theme={theme} size="small" line="small" style={{ color: quietTextColor(theme.colors) }}>
          {item}
        </Words>
      ))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
        <Button label={DIALOG_TEXTS.cancel} onPress={close} theme={theme} />
        <Button kind="delete" label={dialog.confirm} disabled={busy} onPress={() => send(write)} theme={theme} />
      </View>
    </Dialog>
  );
}
