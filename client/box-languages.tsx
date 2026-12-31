import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useToast } from "@getpaseo/plugin/client/ui";
import { inOrder, type BoxLanguage } from "../shared/box-languages";
import type { BoxImageLine } from "../shared/box-image";
import {
  asksLanguages,
  lackedOf,
  languageFacts,
  languageLoads,
  missingText,
  rowsOfLanguages,
  withLanguages,
  withPicked,
  type MissingLanguages,
} from "./box-languages-view";
import { useBoxSettings } from "./box-settings-read";
import { BOX_TEXTS } from "./boxes-texts";
import type { CardLines } from "./colors";
import { useDialogWrite } from "./dialog-write";
import { BOXES_KEY } from "./keys";
import { List } from "./list";
import { SPACE } from "./shapes";
import { Dialog, DialogButtons, DialogFacts, DialogText } from "./visuals";

/*
 * The languages of the boxes (B53), chosen in a dialog of the boxes' settings, and where the box image is built first
 * (the build dialog and box mode's): one choice (`useLanguageChoice`) and one picker (`LanguagePicker`). Which image the boxes get from it is the daemon's work.
 */

/** The languages ticked in a dialog that `close` closes, and the one place they are saved. */
export function useLanguageChoice(close: () => void) {
  const { saved, update } = useBoxSettings();
  const { busy, send } = useDialogWrite(close);
  const toast = useToast();
  const queryClient = useQueryClient();
  /** What was ticked here; null until the first press, so till then the dialog follows what is saved. */
  const [ticked, setTicked] = useState<readonly BoxLanguage[] | null>(null);
  const chosen = saved.state === "read" ? inOrder(saved.value.languages) : null;
  const picked = chosen === null ? null : (ticked ?? chosen);
  const save = async (): Promise<boolean> => {
    // Untouched, it leaves the settings as they are by then, also where another app chose meanwhile.
    const ok = await update(ticked === null ? (settings) => settings : withLanguages(ticked));
    if (!ok) toast.error(BOX_TEXTS.settings.notSaved);
    // The boxes answer says anew which of them are out of date.
    else void queryClient.refetchQueries({ queryKey: BOXES_KEY }).catch(() => undefined);
    return ok;
  };
  return {
    /** What stands ticked, and what is saved; null while the settings are not read. */
    picked,
    saved: chosen,
    reading: saved.state === "reading",
    busy,
    toggle: (language: BoxLanguage) => {
      if (picked !== null) setTicked(withPicked(picked, language));
    },
    /** Saves the choice, then does `then`: only once it is saved, and only while the dialog is shown. */
    confirm: (then?: () => void) => send(save, { then }),
  };
}
export type LanguageChoice = ReturnType<typeof useLanguageChoice>;

/** A tick for each language there is, or why there is nothing to tick. */
export function LanguagePicker({
  choice: { picked, reading, busy, toggle },
  lines,
  theme,
}: {
  choice: LanguageChoice;
  lines: CardLines;
  theme: PluginTheme;
}) {
  if (picked === null)
    return (
      <DialogText
        text={reading ? BOX_TEXTS.checking : BOX_TEXTS.languages.unread}
        tone={reading ? "quiet" : "wrong"}
        theme={theme}
      />
    );
  return (
    <List
      rows={rowsOfLanguages().map(({ key, title, line }) => ({
        key,
        title,
        line: { text: line },
        tick: { on: picked.includes(key), disabled: busy, onToggle: () => toggle(key) },
      }))}
      lines={lines}
      theme={theme}
    />
  );
}

/** *Choose Languages*: which the boxes get, what that means, and what the box image lacks of those chosen. */
export function LanguagesModal({
  missing,
  close,
  lines,
  theme,
}: {
  missing: MissingLanguages;
  close(): void;
  lines: CardLines;
  theme: PluginTheme;
}) {
  const T = BOX_TEXTS.languages;
  const choice = useLanguageChoice(close);
  const lacks = lackedOf(choice.saved ?? [], missing);
  return (
    <Dialog title={T.title} close={close}>
      <DialogText text={T.what} theme={theme} />
      {lacks.length === 0 ? null : <DialogText text={missingText(lacks)} tone="wrong" theme={theme} />}
      <LanguagePicker choice={choice} lines={lines} theme={theme} />
      <DialogFacts facts={[...T.facts, ...languageFacts(choice.picked ?? [])]} theme={theme} />
      <DialogButtons
        confirm={T.confirm}
        disabled={choice.picked === null}
        work={{ word: T.working, now: choice.busy }}
        onConfirm={() => choice.confirm()}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/**
 * The languages in a dialog that `close` closes and whose verb builds the box image: offered as `asksLanguages` says of
 * `image`, and then saved before the build. Once offered they stay, so no later read takes away what was ticked.
 */
export function useBuildLanguages(image: BoxImageLine | null, close: () => void) {
  const choice = useLanguageChoice(close);
  const offered = useRef(false);
  if (asksLanguages(image)) offered.current = true;
  const picker = offered.current ? choice : null;
  return {
    picker,
    /** What the saved languages add to the dialog's downloads; where they are offered, the offer says it of those ticked. */
    loads: picker === null ? languageLoads(choice.saved ?? []) : [],
    /** The choice is offered but can't be read, so nothing can be saved nor built. */
    unread: picker !== null && picker.picked === null,
    busy: choice.busy,
    confirm: (build: () => void) => {
      if (picker !== null) return picker.confirm(build);
      close();
      build();
    },
  };
}

/**
 * The languages where the box image is built first, free to leave as they are, with what those ticked mean; nothing where
 * they are not offered. Last in the dialog: what its verb does comes first, and a tick moves nothing above it.
 */
export function LanguageOffer({
  languages: { picker },
  lines,
  theme,
}: {
  languages: ReturnType<typeof useBuildLanguages>;
  lines: CardLines;
  theme: PluginTheme;
}) {
  const T = BOX_TEXTS.languages.offer;
  if (picker === null) return null;
  return (
    <>
      <View style={{ gap: SPACE.s }}>
        <View style={{ gap: SPACE.xs }}>
          <DialogText text={T.what} theme={theme} />
          <DialogText text={T.later} tone="quiet" theme={theme} />
        </View>
        <LanguagePicker choice={picker} lines={lines} theme={theme} />
      </View>
      <DialogFacts facts={languageFacts(picker.picked ?? [])} theme={theme} />
    </>
  );
}
