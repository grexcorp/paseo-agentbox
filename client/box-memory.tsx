import { useState } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import type { BoxMemory } from "../shared/box-memory";
import type { BoxSettings } from "../shared/box-settings";
import { memoryDialog, withOwnMemory } from "./box-memory-view";
import { useDialogWrite } from "./dialog-write";
import { SPACE } from "./shapes";
import { Choice, Dialog, DialogButtons, DialogFacts, DialogText } from "./visuals";

/** The memory one box may use: as all boxes, or a limit of its own. Saved in the boxes' settings, which the daemon applies. */
export function MemoryModal({
  name,
  title,
  settings,
  host,
  apply,
  close,
  theme,
}: {
  name: string;
  /** The title of the box's row. */
  title: string;
  settings: BoxSettings;
  /** The host's memory in bytes; null while it is not known. */
  host: number | null;
  /** Saves the change over the settings as saved by then; answers true once it is written. */
  apply(change: (saved: BoxSettings) => BoxSettings): Promise<boolean>;
  close(): void;
  theme: PluginTheme;
}) {
  const dialog = memoryDialog(settings, host, name, title);
  const [chosen, setChosen] = useState<BoxMemory | null>(dialog.current);
  const { busy, send } = useDialogWrite(close);
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <View accessibilityRole="radiogroup" style={{ gap: SPACE.xs }}>
        {dialog.choices.map(({ memory, label }) => (
          <Choice
            key={memory ?? "all"}
            label={label}
            chosen={chosen === memory}
            disabled={busy}
            onChoose={() => setChosen(memory)}
            theme={theme}
          />
        ))}
      </View>
      <DialogFacts facts={dialog.facts} theme={theme} />
      <DialogButtons
        confirm={dialog.confirm}
        work={{ word: dialog.working, now: busy }}
        onConfirm={() => send(() => apply(withOwnMemory(name, chosen)))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
