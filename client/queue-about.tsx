import { useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import type { HeadInfo } from "./list";
import { LIST_TEXTS, titleCase } from "./ui-texts";
import { AttentionCard, Prose } from "./visuals";

/** What stands behind the info sign, open by itself where nobody has used the queue yet. */
export function useAbout(title: string, lines: readonly string[], unused: boolean, theme: PluginTheme): HeadInfo {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? unused;
  return {
    label: titleCase(LIST_TEXTS.about(title)),
    open: shown,
    onToggle: () => setOpen(!shown),
    children: (
      <AttentionCard theme={theme} lines="strong">
        <Prose lines={lines} theme={theme} />
      </AttentionCard>
    ),
  };
}
