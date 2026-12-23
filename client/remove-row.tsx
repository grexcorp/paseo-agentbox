import { useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsRow } from "@getpaseo/plugin/client/ui";
import { useDialogWrite } from "./dialog-write";
import { Button, Dialog, DialogButtons, DialogText } from "./visuals";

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
  /** What it says while it does it ("Removing…"). */
  working: string;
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
      <SettingsRow label={label} hint={hint}>
        <Button
          size="small"
          label={dialog.open}
          disabled={disabled || asking}
          onPress={() => setAsking(true)}
          theme={theme}
        />
      </SettingsRow>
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
        <DialogText key={line} text={line} theme={theme} />
      ))}
      {(dialog.items ?? []).map((item) => (
        <DialogText key={item} text={item} tone="quiet" theme={theme} />
      ))}
      <DialogButtons
        kind="delete"
        confirm={dialog.confirm}
        work={{ word: dialog.working, now: busy }}
        onConfirm={() => send(write)}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
