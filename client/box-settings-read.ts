import { useSettings } from "@getpaseo/plugin/client";
import { boxSettingsDefinition, DEFAULT_BOX_SETTINGS, type BoxSettings } from "../shared/box-settings";
import { loaded } from "./known";
import { useSettingsUpdater } from "./settings-store";
import { resetOffered } from "./settings-update";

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
