import { useSettings } from "@getpaseo/plugin/client";
import { SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { boxSettingsDefinition, DEFAULT_BOX_SETTINGS, type BoxSettings } from "../shared/box-settings";
import { PREVIEWS_MAX } from "../shared/box-record";
import { BOX_TEXTS } from "./boxes-texts";
import { Section } from "./list";
import { useSettingsUpdater } from "./settings-store";
import { AttentionCard } from "./visuals";

/** The boxes' settings as saved, and how to change them; `values` is null while they are not read. */
export function useBoxSettings() {
  const document = useSettings(boxSettingsDefinition);
  const update = useSettingsUpdater<BoxSettings>(document);
  // A ready document without values holds the default.
  const values = document.status === "ready" ? (document.values ?? DEFAULT_BOX_SETTINGS) : null;
  return { values, update };
}

const COUNTS = Array.from({ length: PREVIEWS_MAX }, (_, i) => String(i + 1));

/** The Boxes tab's settings, in a card with the edge of the tab's others: written to their own document at once, never a request to a box (B18). */
export function BoxSettingsSection({
  values,
  update,
  theme,
}: ReturnType<typeof useBoxSettings> & { theme: PluginTheme }) {
  const toast = useToast();
  const T = BOX_TEXTS.settings;
  const choose = async (previews: number) => {
    if (!(await update((saved) => ({ ...saved, previews })))) toast.error(T.notSaved);
  };
  return (
    <Section title={T.title} theme={theme}>
      <AttentionCard lines="strong" theme={theme}>
        <SettingsSelect
          label={T.previews}
          hint={T.previewsHint}
          value={String((values ?? DEFAULT_BOX_SETTINGS).previews)}
          options={COUNTS.map((count) => ({ label: count, value: count }))}
          disabled={values === null}
          onValueChange={(count) => void choose(Number(count))}
        />
      </AttentionCard>
    </Section>
  );
}
