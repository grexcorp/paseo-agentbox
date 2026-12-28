import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import {
  SettingsInput as PaseoInput,
  SettingsRow as PaseoRow,
  SettingsSelect as PaseoSelect,
  SettingsSwitch as PaseoSwitch,
  type SettingsInputProps,
  type SettingsRowProps,
  type SettingsSelectProps,
  type SettingsSwitchProps,
} from "@getpaseo/plugin/client/ui";
import { missingPadding, type Placed } from "./shapes";

/*
 * Paseo's settings rows as the plugin draws them, the one place that takes them from Paseo (the import allowlist, L12).
 * Paseo gives a row the padding of a card. In one of its own cards that holds others, as its page of a plugin has one for
 * each host, it also pulls every row out to that card's edge, by as much as the padding: in a card of the plugin its text
 * then lies on the edge. Paseo tells a plugin nothing of that place, so each row here measures how much room one of Paseo's
 * has where it stands, and gets what it lacks (invariant L29).
 */

/** How wide the mark is that stands at a row's end to be measured. */
const MARK = 10;

/** What only measures: neither read nor pressed. */
const hidden = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
  "aria-hidden": true,
  pointerEvents: "none",
} as const;

/** Where a view stands: at once on the web, and in the phone app as soon as it answers. */
function placeOf(view: View | null, then: (place: Placed) => void): void {
  if (view === null) return;
  const { getBoundingClientRect } = view as { getBoundingClientRect?(): Placed };
  if (getBoundingClientRect !== undefined) then(getBoundingClientRect.call(view));
  else view.measureInWindow((left, _top, width) => then({ left, width }));
}

/**
 * A row with a card's padding: a row of Paseo without a word, drawn without height, is measured before anything is seen,
 * and again when the place changes its size, as where it stood hidden first.
 */
function Inset({ children }: { children: ReactNode }) {
  const box = useRef<View>(null);
  const mark = useRef<View>(null);
  const [missing, setMissing] = useState(0);
  const measure = () =>
    placeOf(box.current, (around) =>
      placeOf(mark.current, (end) => {
        const found = missingPadding(around, end, MARK);
        if (found !== null) setMissing(found);
      }),
    );
  useLayoutEffect(measure, []);
  return (
    <View onLayout={measure}>
      <View ref={box} {...hidden} style={{ height: 0, overflow: "hidden" }}>
        <PaseoRow label="">
          <View ref={mark} style={{ width: MARK, height: 1, flexShrink: 0 }} />
        </PaseoRow>
      </View>
      <View style={{ paddingHorizontal: missing }}>{children}</View>
    </View>
  );
}

export function SettingsRow(props: SettingsRowProps) {
  return (
    <Inset>
      <PaseoRow {...props} />
    </Inset>
  );
}

export function SettingsSelect<Value extends string>(props: SettingsSelectProps<Value>) {
  return (
    <Inset>
      <PaseoSelect {...props} />
    </Inset>
  );
}

export function SettingsSwitch(props: SettingsSwitchProps) {
  return (
    <Inset>
      <PaseoSwitch {...props} />
    </Inset>
  );
}

export function SettingsInput(props: SettingsInputProps) {
  return (
    <Inset>
      <PaseoInput {...props} />
    </Inset>
  );
}
