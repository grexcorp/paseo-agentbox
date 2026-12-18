import type { PluginTheme } from "@getpaseo/plugin";
import type { RoutePill as Pill } from "./connections-list";
import { ROUTE_WORDS } from "./sb-routes";
import { StatusPill, WordSlot } from "./visuals";

/**
 * A route's state on its pill, in a slot as wide as the widest of the route words, so a pill that changes moves nothing
 * beside it: the one route pill of the Connections tab, in More's lines, the list by routes and the sheet's ticks. A
 * slot without a pill (a route not set) keeps its width.
 */
export function RoutePill({
  pill,
  align,
  theme,
}: {
  pill: Pill | null;
  align: "flex-start" | "flex-end";
  theme: PluginTheme;
}) {
  const sizers = ROUTE_WORDS.map((word) => <StatusPill key={word} tone="muted" label={word} theme={theme} />);
  return (
    <WordSlot
      sizers={sizers}
      shown={pill === null ? null : <StatusPill tone={pill.tone} label={pill.word} theme={theme} />}
      align={align}
    />
  );
}
