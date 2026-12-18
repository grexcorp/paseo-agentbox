import { useMemo, useState } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import {
  CatalogIndex,
  describeLeftOut,
  bundleOf,
  describeSwitchOnClash,
  entryLabel,
  expandEntries,
  isBundleEntry,
  NOT_GRANTED,
  preferService,
  setSingleService,
  setWholeBundle,
  switchServiceOn,
  type SwitchOnClash,
} from "../shared/assignment";
import { assignmentEntrySchema } from "../shared/settings";
import type { CatalogService } from "../shared/rpc";
import { count } from "./count";
import { CoverageBand } from "./visuals";
import { MAX_PREFER_ROWS, names, pickerView, type PickerCard } from "./bundle-picker-view";

function serviceHint(service: CatalogService): string {
  const parts = [service.type === "mcp" ? "MCP" : "HTTP"];
  if (service.hostPattern) parts.push(service.hostPattern);
  if (service.description) parts.push(service.description);
  return parts.join(" · ");
}

/**
 * Services grouped by access bundle, one card each. The bar on the card's top edge fills with the share
 * of the bundle that is assigned, so a few single services never look like "nothing". The switch takes the whole bundle, which
 * also covers services added to it later; "Single services" opens the bundle to pick one by one.
 */
export function BundlePicker({
  services,
  entries,
  onChange,
  disabled,
  theme,
}: {
  services: readonly CatalogService[];
  entries: readonly string[];
  /**
   * Gets a function from the latest saved entries to the new ones, which may differ from `entries`
   * when another window saved meanwhile; resolves once the change is saved.
   */
  onChange(change: (entries: readonly string[]) => string[]): Promise<unknown> | void;
  disabled?: boolean;
  theme: PluginTheme;
}) {
  const toast = useToast();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // One index per catalog, shared by every drawing and every switch of this list.
  const index = useMemo(() => new CatalogIndex(services), [services]);
  const { cards, reached, dropped, chosenHosts } = useMemo(() => pickerView(index, entries), [index, entries]);

  if (services.length === 0 && dropped.length === 0) {
    return (
      <SettingsCard>
        <SettingsRow
          label="No services granted yet"
          hint="Grant this host's machine identity an access bundle in Infisical, then refresh the service list."
        />
      </SettingsCard>
    );
  }

  const toggleOpen = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const serviceSwitch = (key: string, service: CatalogService) => {
    const isOn = reached.has(service.name);
    const conflicts = isOn ? [] : chosenHosts.conflicts(service);
    const through = entries.filter((e) => isBundleEntry(e) && service.bundles.includes(bundleOf(e))).map(bundleOf);
    return (
      <SettingsSwitch
        key={`${key}/${service.name}`}
        label={service.name}
        hint={
          conflicts[0]
            ? `Shares ${conflicts[0].keys.join(", ")} with ${conflicts.map((c) => c.b).join(", ")}; one session cannot hold both`
            : through.length > 0
              ? `Comes with the whole bundle ${through.join(", ")}. Switching it off picks the rest of that bundle one by one.`
              : serviceHint(service)
        }
        value={isOn}
        disabled={disabled || conflicts.length > 0}
        onValueChange={(value) => {
          // The switch was offered for the list on screen; the saved list may by now use a service
          // this one clashes with. Then the list stays as it is and the toast says why.
          let clash: SwitchOnClash | null = null;
          void Promise.resolve(
            onChange((latest) => {
              if (!value) return setSingleService(latest, service.name, false, index);
              const on = switchServiceOn(latest, service.name, index);
              clash = on.clash;
              return on.entries;
            }),
          ).then(() => {
            if (clash) toast.error(describeSwitchOnClash(clash));
          });
        }}
      />
    );
  };

  const card = ({
    group,
    whole,
    on,
    total,
    segments,
    leftOut: groupLeftOut,
    preview,
    prefer,
    moreLeftOut,
  }: PickerCard) => {
    const key = group.bundle ?? "";

    if (group.bundle === null) {
      return (
        <SettingsCard key={key}>
          <View>
            <CoverageBand segments={segments} whole={false} theme={theme} />
            <SettingsRow
              label="Without a bundle"
              hint={on.length > 0 ? `${on.length} of ${total} assigned` : `${count(total, "service")}, none assigned`}
            />
          </View>
          {group.services.map((service) => serviceSwitch(key, service))}
        </SettingsCard>
      );
    }

    const bundle = group.bundle;
    const isOpen = open.has(key);
    const storable = assignmentEntrySchema.safeParse(`bundle:${bundle}`).success;
    const state = whole
      ? on.length < total
        ? `Whole bundle, ${on.length} of ${total} services usable`
        : `Whole bundle, also services added to it later`
      : on.length > 0
        ? `${on.length} of ${total}: ${names(on)}`
        : `Not assigned · ${count(total, "service")}: ${names(group.services.map((s) => s.name))}`;
    return (
      <SettingsCard key={key}>
        <View>
          <CoverageBand segments={segments} whole={whole} theme={theme} />
          <SettingsSwitch
            label={bundle}
            hint={[
              state,
              ...preview.map((l) => `Switching it on: ${describeLeftOut(l)}`),
              storable ? "" : "This bundle name cannot be stored; pick its services one by one.",
            ]
              .filter(Boolean)
              .join(" ")}
            error={groupLeftOut.length > 0 ? groupLeftOut.map(describeLeftOut).join(" ") : null}
            value={whole}
            disabled={disabled || (!whole && !storable)}
            onValueChange={(value) => onChange((latest) => setWholeBundle(latest, bundle, value, index))}
          />
        </View>
        {prefer.map(({ leftOut: l, hint }) => (
          <SettingsAction
            key={`use-${l.service}`}
            label={`Use ${l.service} instead`}
            hint={hint}
            actionLabel="Use"
            disabled={disabled}
            onPress={() =>
              onChange((latest) =>
                // Only while it is still left out in the saved list; another change may have solved it.
                expandEntries(latest, index).leftOut.some((x) => x.service === l.service)
                  ? preferService(latest, l.service, index)
                  : [...latest],
              )
            }
          />
        ))}
        {moreLeftOut > 0 ? (
          prefer.length > 0 ? (
            <SettingsRow label={`and ${moreLeftOut} more left out`} />
          ) : (
            <SettingsRow
              label={`${count(moreLeftOut, "service")} left out`}
              hint={`“Use … instead” is offered for the first ${MAX_PREFER_ROWS} left out, on the cards above`}
            />
          )
        ) : null}
        <SettingsAction
          label="Single services"
          hint={
            isOpen ? undefined : whole ? "See what the bundle brings, or pick parts of it" : "Pick services one by one"
          }
          actionLabel={isOpen ? "Less" : "Choose"}
          onPress={() => toggleOpen(key)}
        />
        {isOpen ? group.services.map((service) => serviceSwitch(key, service)) : null}
      </SettingsCard>
    );
  };

  return (
    <>
      {cards.map(card)}
      {dropped.length > 0 ? (
        <SettingsCard>
          {dropped.map((entry) => (
            <SettingsSwitch
              key={`dropped-${entry}`}
              label={entryLabel(entry)}
              hint="No longer granted to this host's identity, or renamed in Infisical. New sessions leave it out."
              error={NOT_GRANTED}
              value
              disabled={disabled}
              onValueChange={(value) => {
                // The write says its own failure (a toast) and never rejects (updateChanged).
                if (!value) void onChange((latest) => latest.filter((e) => e !== entry));
              }}
            />
          ))}
        </SettingsCard>
      ) : null}
    </>
  );
}
