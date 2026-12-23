import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { BOX_TEXTS } from "./boxes-texts";
import { List, RowMore, Section, type ListRow, type RowAction } from "./list";
import { useNav } from "./nav";
import type { ReadAgainView } from "./read-again";
import { openDocs, type SetupButton, type SetupView } from "./setup-view";
import { Facts } from "./visuals";

/*
 * The setup checklist in the Boxes tab (S5, "Setup checklist"): what it shows comes from `setupView`. It only reads;
 * its requests that change something are the image build, sent by the tab's build dialog (`onBuild` opens it), and
 * box mode's setup, sent by the tab's box mode dialog (`onSetUpBoxMode` opens it).
 */

export function SetupSection({
  view,
  again,
  theme,
  onBuild,
  onSetUpBoxMode,
}: {
  view: SetupView;
  /** Reads the checks again, with the box list: what *Try Again* does. */
  again: ReadAgainView & { press(): void };
  theme: PluginTheme;
  onBuild(): void;
  onSetUpBoxMode(): void;
}) {
  const nav = useNav();
  const toast = useToast();
  const words = BOX_TEXTS.setup;
  const { report, rest } = view;
  const copy = (text: string) =>
    void copyText(text).then(
      () => toast.show(words.copied),
      () => toast.error(words.notCopied),
    );
  const press = ({ act, link }: SetupButton) => {
    if (act === "again") return again.press();
    if (act === "build") return onBuild();
    if (act === "boxMode") return onSetUpBoxMode();
    if (act === "docs") return void openDocs(link, openExternalUrl)?.catch(() => toast.error(words.pageFailed));
    return nav.openTab("settings");
  };
  const actionOf = (button: SetupButton): RowAction => ({
    label: button.label,
    outside: button.act === "docs",
    disabled: button.disabled || (button.act === "again" && again.disabled),
    onPress: () => press(button),
  });
  const rows: ListRow[] = view.steps.map(({ key, tone, title, line, button }) => ({
    key,
    lead: { tone },
    title,
    line: button?.act === "again" && again.disabled ? { state: { word: BOX_TEXTS.checking, dot: "busy" } } : line,
    action: button === null ? null : actionOf(button),
  }));
  if (rest !== null)
    rows.push({
      key: "rest",
      lead: { tone: "success" },
      title: rest.title,
      line: { text: rest.stage },
      more: (
        <RowMore
          notes={rest.means}
          link={{ href: rest.link, about: BOX_TEXTS.stage.about }}
          actions={rest.buttons.map(actionOf)}
          theme={theme}
        >
          <Facts facts={rest.facts} theme={theme} />
        </RowMore>
      ),
    });
  return (
    <Section
      title={view.title}
      action={report === null ? null : { label: words.copyReport, icon: "Copy", onPress: () => copy(report) }}
      theme={theme}
    >
      <List rows={rows} next={view.next} lines="strong" theme={theme} />
    </Section>
  );
}
