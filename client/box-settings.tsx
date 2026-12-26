import { useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { SettingsRow, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { BOX_MEMORY } from "../shared/box-memory";
import { PREVIEWS_MAX } from "../shared/box-record";
import { boxSettingsDefinition, DEFAULT_BOX_SETTINGS, type BoxSettings } from "../shared/box-settings";
import { IDLE_OPTIONS, idleHoursIn } from "./box-idle-view";
import { memoryChoices } from "./box-memory-view";
import { BOX_TEXTS } from "./boxes-texts";
import { unreadSettingsHint } from "./boxes-view";
import { useDialogWrite } from "./dialog-write";
import { loaded } from "./known";
import { ReadingSection, Section } from "./list";
import { RemoveRow } from "./remove-row";
import { useSettingsUpdater } from "./settings-store";
import { resetAndSay, resetOffered } from "./settings-update";
import { AttentionCard, Button, Dialog, DialogButtons, DialogFacts, DialogText } from "./visuals";

/** The boxes' settings: as far as they are known (`saved`), how to change them, and what helps where they can't be read. */
export function useBoxSettings() {
  const document = useSettings(boxSettingsDefinition);
  const update = useSettingsUpdater<BoxSettings>(document);
  // A ready document without values holds the default.
  const saved = loaded<BoxSettings>(
    document.status === "ready" ? { status: "ready", values: document.values ?? DEFAULT_BOX_SETTINGS } : document,
  );
  return { saved, update, reload: () => void document.reload(), resetOffer: resetOffered(document) };
}

const UPDATES = (["off", "weekly"] as const).map((value) => ({
  label: BOX_TEXTS.settings.updatesOptions[value],
  value,
}));
const COUNTS = Array.from({ length: PREVIEWS_MAX }, (_, i) => String(i + 1));

/**
 * The Boxes tab's settings, in a card with the edge of the tab's others: written to their own document at once, never a
 * request to a box (B18). One that can't be read says so, is read again, and is reset only where it is offered (D5).
 */
export function BoxSettingsSection({
  saved,
  update,
  reload,
  resetOffer,
  updatesHint,
  hostMemory,
  memorySaved,
  theme,
}: ReturnType<typeof useBoxSettings> & {
  /** What stands under *Update boxes automatically*, by its choice (`weeklyHint`). */
  updatesHint(updates: BoxSettings["updates"]): string;
  /** The host's memory in bytes; null while it is not known. */
  hostMemory: number | null;
  /** Called once a new limit is saved, which the daemon gives the running boxes. */
  memorySaved(): void;
  theme: PluginTheme;
}) {
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const T = BOX_TEXTS.settings;
  const choose = async (change: Partial<BoxSettings>): Promise<boolean> => {
    const saved = await update((settings) => ({ ...settings, ...change }));
    if (!saved) toast.error(T.notSaved);
    return saved;
  };
  const chooseMemory = async (value: string) => {
    const memory = BOX_MEMORY.find((gb) => String(gb) === value);
    if (memory !== undefined && (await choose({ memory }))) memorySaved();
  };
  const chooseIdle = (value: string) => {
    const idleHours = idleHoursIn(value);
    if (idleHours !== undefined) void choose({ idleHours });
  };
  // Off at once; on only from its dialog, which says what that downloads every week.
  const chooseUpdates = (value: string) => {
    if (value === "weekly") setAsking(true);
    else void choose({ updates: "off" });
  };
  if (saved.state === "reading") return <ReadingSection title={T.title} rows={4} lines="strong" theme={theme} />;
  return (
    <Section title={T.title} theme={theme}>
      <AttentionCard lines="strong" theme={theme}>
        {saved.state === "read" ? (
          // Not a fragment: the card draws its line between its own children only.
          [
            <SettingsSelect
              key="previews"
              label={T.previews}
              hint={T.previewsHint}
              value={String(saved.value.previews)}
              options={COUNTS.map((count) => ({ label: count, value: count }))}
              onValueChange={(count) => void choose({ previews: Number(count) })}
            />,
            <SettingsSelect
              key="memory"
              label={T.memory}
              hint={T.memoryHint}
              value={String(saved.value.memory)}
              options={memoryChoices(hostMemory, saved.value.memory).map((gb) => ({
                label: BOX_TEXTS.memory.size(gb),
                value: String(gb),
              }))}
              onValueChange={(value) => void chooseMemory(value)}
            />,
            <SettingsSelect
              key="idle"
              label={T.idle}
              hint={T.idleHint(saved.value.idleHours)}
              value={String(saved.value.idleHours)}
              options={IDLE_OPTIONS}
              onValueChange={chooseIdle}
            />,
            <SettingsSelect
              key="updates"
              label={T.updates}
              hint={updatesHint(saved.value.updates)}
              value={saved.value.updates}
              options={UPDATES}
              onValueChange={chooseUpdates}
            />,
          ]
        ) : (
          <SettingsRow label={T.unread} hint={unreadSettingsHint(resetOffer)}>
            <Button size="small" label={T.reload} onPress={reload} theme={theme} />
          </SettingsRow>
        )}
        {resetOffer !== null ? (
          <RemoveRow
            label={T.restore}
            hint={T.restoreHint}
            dialog={T.resetDialog}
            write={() => resetAndSay(resetOffer, toast)}
            theme={theme}
          />
        ) : null}
      </AttentionCard>
      {asking ? (
        <WeeklyAsk write={() => choose({ updates: "weekly" })} close={() => setAsking(false)} theme={theme} />
      ) : null}
    </Section>
  );
}

/** Asks before the weekly update is turned on; a component of its own, so a late answer closes nothing (D4). */
function WeeklyAsk({ write, close, theme }: { write(): Promise<boolean>; close(): void; theme: PluginTheme }) {
  const { busy, send } = useDialogWrite(close);
  const T = BOX_TEXTS.settings.weeklyDialog;
  return (
    <Dialog title={T.title} close={close}>
      <DialogText text={T.text} theme={theme} />
      <DialogFacts facts={T.facts} theme={theme} />
      <DialogButtons
        confirm={T.confirm}
        work={{ word: T.working, now: busy }}
        onConfirm={() => send(write)}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
