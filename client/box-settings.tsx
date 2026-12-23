import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { SettingsRow, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { PREVIEWS_MAX } from "../shared/box-record";
import { boxSettingsDefinition, DEFAULT_BOX_SETTINGS, type BoxSettings } from "../shared/box-settings";
import { BOX_TEXTS } from "./boxes-texts";
import { loaded } from "./known";
import { ReadingSection, Section } from "./list";
import { RemoveRow } from "./remove-row";
import { useSettingsUpdater } from "./settings-store";
import { resetAndSay, resetOffered } from "./settings-update";
import { AttentionCard, Button } from "./visuals";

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
  theme,
}: ReturnType<typeof useBoxSettings> & { theme: PluginTheme }) {
  const toast = useToast();
  const T = BOX_TEXTS.settings;
  const choose = async (previews: number) => {
    if (!(await update((settings) => ({ ...settings, previews })))) toast.error(T.notSaved);
  };
  if (saved.state === "reading") return <ReadingSection title={T.title} rows={1} lines="strong" theme={theme} />;
  return (
    <Section title={T.title} theme={theme}>
      <AttentionCard lines="strong" theme={theme}>
        {saved.state === "read" ? (
          <SettingsSelect
            label={T.previews}
            hint={T.previewsHint}
            value={String(saved.value.previews)}
            options={COUNTS.map((count) => ({ label: count, value: count }))}
            onValueChange={(count) => void choose(Number(count))}
          />
        ) : (
          <SettingsRow label={T.unread} hint={T.unreadHint}>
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
    </Section>
  );
}
