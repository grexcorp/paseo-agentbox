import type { ReactNode } from "react";
import { Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Modal } from "@getpaseo/plugin/client/ui";
import { typeScale } from "./type-scale";
import { Button } from "./visuals";

/*
 * The dialog that asks before one step, shared by the tabs (Boxes' Set Up Again and its profile and memory changes,
 * Messages' Copy Again where the job was switched back), with the pieces its neighbours draw too: the text and the row
 * of Cancel and the verb. What it asks comes from a view model; the tab says what Confirm does.
 */

/** What a dialog asks: its question as the title, what happens, and the verb that confirms. */
export interface ConfirmWords {
  title: string;
  text: string;
  confirm: string;
}

/** The word that leaves a dialog without doing anything. */
const CANCEL = "Cancel";

/** Cancel first, then the verb. */
export function Actions({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>{children}</View>;
}

export function Body({ text, theme }: { text: string; theme: PluginTheme }) {
  const scale = typeScale(theme.fontSize);
  return <Text style={{ color: theme.colors.foreground, fontSize: scale.base, lineHeight: scale.baseLine }}>{text}</Text>;
}

/** What happens, then Cancel or the verb: Cancel and closing only close it; the verb closes it, then confirms. */
export function ConfirmModal({ words, theme, close, onConfirm }: { words: ConfirmWords; theme: PluginTheme; close(): void; onConfirm(): void }) {
  return (
    <Modal title={words.title} open onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>
        <Body text={words.text} theme={theme} />
        <Actions>
          <Button label={CANCEL} onPress={close} theme={theme} />
          <Button
            kind="primary"
            label={words.confirm}
            onPress={() => {
              close();
              onConfirm();
            }}
            theme={theme}
          />
        </Actions>
      </Modal.Content>
    </Modal>
  );
}
