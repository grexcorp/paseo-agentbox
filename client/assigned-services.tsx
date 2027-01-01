import { useMemo, type ReactNode } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import { CatalogIndex } from "../shared/assignment";
import type { CatalogService } from "../shared/rpc";
import { assignedView, USE_INSTEAD, type AssignedView, type ServiceChange } from "./assigned-services-view";
import type { CardLines } from "./colors";
import { List, MoreRows, RowMore, type ListRow } from "./list";

/** A project's services as `assignedView` gives them, worked out again only when the list or the catalog changed. */
export function useAssigned(
  services: readonly CatalogService[],
  entries: readonly string[],
): { index: CatalogIndex; view: AssignedView } {
  // One index per catalog, shared by every drawing and every press.
  const index = useMemo(() => new CatalogIndex(services), [services]);
  const view = useMemo(() => assignedView(index, entries), [index, entries]);
  return { index, view };
}

/** The rows of the flat list: a switch per service, what is not granted any more, then each bundle to take whole. */
export function serviceRows({
  view,
  change,
  disabled,
  theme,
}: {
  view: AssignedView;
  change(change: ServiceChange): void;
  disabled: boolean;
  theme: PluginTheme;
}): ListRow[] {
  if (view.total === 0 && view.gone.length === 0)
    return [
      {
        key: "none",
        title: "No services granted yet",
        line: { text: "Grant this host's machine identity a bundle or a service in Infisical" },
      },
    ];
  return [
    ...view.services.map(({ service, on, line, locked, use }): ListRow =>
      use !== null
        ? {
            key: `service:${service}`,
            title: service,
            line,
            action: { label: USE_INSTEAD, disabled, onPress: () => change({ kind: "use", service }) },
            more: <RowMore notes={[use]} actions={[]} theme={theme} />,
          }
        : {
            key: `service:${service}`,
            title: service,
            line,
            toggle: {
              on,
              label: service,
              disabled: disabled || locked,
              onChange: (next) => change({ kind: next ? "on" : "off", service }),
            },
          },
    ),
    ...(view.more === null ? [] : [{ key: "more", title: "More left out", line: { text: view.more } }]),
    // Not granted, so no switch that would show it as on: it can only go.
    ...view.gone.map(({ entry, title, line }): ListRow => ({
      key: `gone:${entry}`,
      title,
      line,
      action: { label: "Remove", disabled, onPress: () => change({ kind: "remove", entry }) },
    })),
    ...view.bundles.map(({ bundle, whole, line, locked }): ListRow => ({
      key: `bundle:${bundle}`,
      title: `Whole bundle ${bundle}`,
      line,
      toggle: {
        on: whole,
        label: `Whole bundle ${bundle}`,
        disabled: disabled || locked,
        onChange: (next) => change({ kind: next ? "whole" : "none", bundle }),
      },
    })),
  ];
}

/** The rows with what a change does to agents that run, said before them. */
export function Framed({
  lines,
  note,
  rows,
  theme,
}: {
  /** The card line of the tab (L7), or null in what a row of the project's sheet opens, which is in a card already. */
  lines: CardLines | null;
  note: string;
  rows: readonly ListRow[];
  theme: PluginTheme;
}): ReactNode {
  const said = <RowMore notes={[note]} actions={[]} theme={theme} />;
  return lines === null ? (
    <>
      {said}
      <MoreRows rows={rows} theme={theme} />
    </>
  ) : (
    <List rows={rows} first={said} lines={lines} theme={theme} />
  );
}
