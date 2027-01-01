import { useEffect, useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { useToast } from "@getpaseo/plugin/client/ui";
import { BOX_MEMORY } from "../shared/box-memory";
import { PREVIEWS_MAX } from "../shared/box-record";
import type { BoxSettings } from "../shared/box-settings";
import { SNAPSHOT_LIMITS_GB } from "../shared/box-snapshots";
import { FILE_LIMIT_OPTIONS, fileLimitIn } from "./box-files-view";
import { IDLE_OPTIONS, idleHoursIn } from "./box-idle-view";
import { afterLoads, languageLoads, languagesHint, type MissingLanguages } from "./box-languages-view";
import { memoryChoices } from "./box-memory-view";
import type { useBoxSettings } from "./box-settings-read";
import { BOX_TEXTS } from "./boxes-texts";
import { unreadSettingsHint } from "./boxes-view";
import { useDialogWrite } from "./dialog-write";
import { chosenGit, gitHint } from "./git-identity-view";
import { ReadingSection, Section } from "./list";
import { SettingsRow, SettingsSelect } from "./paseo-rows";
import { RemoveRow } from "./remove-row";
import { resetAndSay } from "./settings-update";
import { SNAPSHOT_SPACES, SNAPSHOTS_TEXTS } from "./snapshots-view";
import { LIST_TEXTS } from "./ui-texts";
import { AttentionCard, Button, Dialog, DialogButtons, DialogFacts, DialogText } from "./visuals";

const UPDATES = (["off", "weekly"] as const).map((value) => ({
  label: BOX_TEXTS.settings.updatesOptions[value],
  value,
}));
const SNAPSHOTS = (["off", "on"] as const).map((value) => ({
  label: SNAPSHOTS_TEXTS.settings.options[value],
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
  languagesMissing,
  changeLanguages,
  changeGit,
  theme,
}: ReturnType<typeof useBoxSettings> & {
  /** What stands under *Update boxes automatically*, by its choice (`weeklyHint`). */
  updatesHint(updates: BoxSettings["updates"]): string;
  /** The host's memory in bytes; null while it is not known. */
  hostMemory: number | null;
  /** Called once a new limit is saved, which the daemon gives the running boxes. */
  memorySaved(): void;
  /** The chosen languages the box image lacks, as far as that is known. */
  languagesMissing: MissingLanguages;
  /** Opens the dialog that chooses the boxes' languages. */
  changeLanguages(): void;
  /** Opens the dialog that takes the boxes' Git name and e-mail. */
  changeGit(): void;
  theme: PluginTheme;
}) {
  const toast = useToast();
  /** The change a dialog asks about before it is saved. */
  const [asking, setAsking] = useState<"updates" | "snapshots" | null>(null);
  // Dropped once the settings can't be read any more, as `dialogShown` does with the tab's: it never reopens unasked.
  const dropped = asking !== null && saved.state !== "read";
  useEffect(() => {
    if (dropped) setAsking(null);
  }, [dropped]);
  const T = BOX_TEXTS.settings;
  const S = SNAPSHOTS_TEXTS.settings;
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
  const chooseFileLimit = (value: string) => {
    const fileLimitMb = fileLimitIn(value);
    if (fileLimitMb !== undefined) void choose({ fileLimitMb });
  };
  // Off at once; on only from its dialog, which says what that downloads every week or takes on the disk.
  const chooseUpdates = (value: string) => {
    if (value === "weekly") setAsking("updates");
    else void choose({ updates: "off" });
  };
  const chooseSnapshots = (value: string) => {
    if (value === "on") setAsking("snapshots");
    else void choose({ snapshots: "off" });
  };
  const chooseSpace = (value: string) => {
    const snapshotGb = SNAPSHOT_LIMITS_GB.find((gb) => String(gb) === value);
    if (snapshotGb !== undefined) void choose({ snapshotGb });
  };
  if (saved.state === "reading") return <ReadingSection title={T.title} rows={9} lines="strong" theme={theme} />;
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
              key="fileLimit"
              label={T.fileLimit}
              hint={T.fileLimitHint}
              value={String(saved.value.fileLimitMb)}
              options={FILE_LIMIT_OPTIONS}
              onValueChange={chooseFileLimit}
            />,
            <SettingsSelect
              key="updates"
              label={T.updates}
              hint={updatesHint(saved.value.updates)}
              value={saved.value.updates}
              options={UPDATES}
              onValueChange={chooseUpdates}
            />,
            <SettingsSelect
              key="snapshots"
              label={S.label}
              hint={S.hint[saved.value.snapshots]}
              value={saved.value.snapshots}
              options={SNAPSHOTS}
              onValueChange={chooseSnapshots}
            />,
            <SettingsSelect
              key="snapshotGb"
              label={S.space}
              hint={S.spaceHint}
              value={String(saved.value.snapshotGb)}
              options={SNAPSHOT_SPACES}
              onValueChange={chooseSpace}
            />,
            <SettingsRow
              key="languages"
              label={BOX_TEXTS.languages.row}
              hint={languagesHint(saved.value.languages, languagesMissing)}
            >
              <Button
                size="small"
                label={BOX_TEXTS.languages.change}
                accessibilityLabel={LIST_TEXTS.actionOn(BOX_TEXTS.languages.change, BOX_TEXTS.languages.row)}
                onPress={changeLanguages}
                theme={theme}
              />
            </SettingsRow>,
            <SettingsRow key="git" label={BOX_TEXTS.git.row} hint={gitHint(chosenGit(saved.value))}>
              <Button
                size="small"
                label={BOX_TEXTS.git.change}
                accessibilityLabel={LIST_TEXTS.actionOn(BOX_TEXTS.git.change, BOX_TEXTS.git.row)}
                onPress={changeGit}
                theme={theme}
              />
            </SettingsRow>,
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
      {asking === "updates" && saved.state === "read" ? (
        <TurnOn
          texts={T.weeklyDialog}
          facts={afterLoads(T.weeklyDialog.facts, languageLoads(saved.value.languages))}
          write={() => choose({ updates: "weekly" })}
          close={() => setAsking(null)}
          theme={theme}
        />
      ) : null}
      {asking === "snapshots" && saved.state === "read" ? (
        <TurnOn
          texts={S.dialog}
          facts={S.dialog.facts(saved.value.snapshotGb)}
          write={() => choose({ snapshots: "on" })}
          close={() => setAsking(null)}
          theme={theme}
        />
      ) : null}
    </Section>
  );
}

/**
 * Asks before something that goes on by itself is turned on; a component of its own, so a late answer closes nothing
 * (D4).
 */
function TurnOn({
  texts,
  facts,
  write,
  close,
  theme,
}: {
  texts: typeof BOX_TEXTS.settings.weeklyDialog | typeof SNAPSHOTS_TEXTS.settings.dialog;
  facts: ReadonlyArray<{ label: string; value: string }>;
  write(): Promise<boolean>;
  close(): void;
  theme: PluginTheme;
}) {
  const { busy, send } = useDialogWrite(close);
  return (
    <Dialog title={texts.title} close={close}>
      <DialogText text={texts.text} theme={theme} />
      <DialogFacts facts={facts} theme={theme} />
      <DialogButtons
        confirm={texts.confirm}
        work={{ word: texts.working, now: busy }}
        onConfirm={() => send(write)}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
