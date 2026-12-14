// One way a dialog writes (D4): it acts on a write only once the write answered true, one write at a time, and
// never after it is gone. Every dialog that writes settings hands its write to `useDialogWrite`; none closes itself
// or empties a field after a write (the source check "D4: no screen acts on a write's answer itself").
import { useEffect, useRef, useState } from "react";
import { logFailure } from "./settings-update";

/** What a dialog's writes share: whether one runs, and whether the dialog is still shown. */
export interface DialogWriteState {
  busy: boolean;
  mounted: boolean;
}

/** What a dialog does once its write answered true: `then` (such as emptying a field), and it closes unless `stay`. */
export interface AfterWrite {
  then?(): void;
  stay?: boolean;
}

/** A dialog's writes: `busy` while one runs (every button and field of the dialog is then disabled), and `send`. */
export interface DialogWrite {
  busy: boolean;
  /** Sends a write unless one runs; once it answered true, and only while the dialog is shown, runs `after`. */
  send(write: () => Promise<boolean>, after?: AfterWrite): void;
}

/**
 * The logic of `useDialogWrite`, without React: does nothing while a write runs; else marks the dialog busy (`show`),
 * awaits the write and clears busy, and only when it answered true and the dialog is still shown runs `then` and,
 * unless `stay`, `close`. A dialog no longer shown is never closed later, so a late answer cannot close a dialog
 * opened since, and its busy flag is not shown. On false the dialog and its fields stay; the write says why. A write
 * that rejects or throws counts as false (its error logged once), so this never rejects.
 */
export async function sendDialogWrite(
  state: DialogWriteState,
  show: (busy: boolean) => void,
  close: () => void,
  write: () => Promise<boolean>,
  after: AfterWrite = {},
): Promise<void> {
  if (state.busy) return;
  state.busy = true;
  show(true);
  let ok = false;
  try {
    ok = (await write()) === true;
  } catch (error) {
    // The screens' writes never reject; one that does still leaves the dialog as it was.
    logFailure("write", error);
  } finally {
    state.busy = false;
    if (state.mounted) show(false);
  }
  if (!ok || !state.mounted) return;
  after.then?.();
  if (after.stay !== true) close();
}

/** One flag and one way to write for a dialog that `close` closes (see `sendDialogWrite`). */
export function useDialogWrite(close: () => void): DialogWrite {
  const [busy, setBusy] = useState(false);
  const state = useRef<DialogWriteState>({ busy: false, mounted: true });
  const closeNow = useRef(close);
  closeNow.current = close;
  useEffect(() => {
    state.current.mounted = true;
    return () => {
      state.current.mounted = false;
    };
  }, []);
  return {
    busy,
    send: (write, after) => void sendDialogWrite(state.current, setBusy, () => closeNow.current(), write, after),
  };
}
