import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { BOX_TEXTS } from "./boxes-texts";
import { useCopy } from "./copy";
import { List, RowMore, Section, type ListRow, type RowAction, type RowNote } from "./list";
import { useNav } from "./nav";
import type { ReadAgainView } from "./read-again";
import {
  openDocs,
  type PutAway,
  type SetupButton,
  type SetupDoes,
  type SetupRequest,
  type SetupView,
} from "./setup-view";
import { Facts, StatusPill } from "./visuals";

/*
 * The setup checklist in the Boxes tab (S5, "Setup checklist"): what it shows comes from `setupView`. Its checks only
 * read; the requests that change something, each after its dialog but the last, are the image build, sent by the tab's build dialog (`onBuild` opens it),
 * box mode's setup, sent by the tab's box mode dialog (`onSetUpBoxMode` opens it), turning off Paseo's agent tools
 * (`onTurnOffAgentTools` opens its dialog), the boxes' Git name (`onGitIdentity` opens its dialog), and the saved setting that this
 * computer needs no Agent Vault (`onNotNeeded`).
 */

export function SetupSection({
  view,
  again,
  theme,
  onBuild,
  onSetUpBoxMode,
  onTurnOffAgentTools,
  onGitIdentity,
  onNotNeeded,
  onDismiss,
}: {
  view: SetupView;
  /** Reads the checks again, with the box list: what *Try Again* does. */
  again: ReadAgainView & { press(): void };
  theme: PluginTheme;
  onBuild(): void;
  onSetUpBoxMode(): void;
  onTurnOffAgentTools(): void;
  onGitIdentity(): void;
  /** Saves that this computer needs no Agent Vault. */
  onNotNeeded(): void;
  /** Puts away why the build or box mode's setup did not start, that the agent tools weren't turned off, or that *Not Needed* wasn't saved. */
  onDismiss(of: SetupRequest | PutAway): void;
}) {
  const nav = useNav();
  const toast = useToast();
  const words = BOX_TEXTS.setup;
  const { report, rest } = view;
  const copy = useCopy();
  const press = (does: SetupDoes) => {
    if (does.kind === "docs")
      return void openDocs(does.link, openExternalUrl)?.catch(() => toast.error(words.pageFailed));
    if (does.kind === "copy") return copy(does.text, words.commandCopied, words.commandNotCopied);
    if (does.kind === "tab") return nav.openTab(does.tab);
    if (does.kind === "build") return onBuild();
    if (does.kind === "boxMode") return onSetUpBoxMode();
    if (does.kind === "agentTools") return onTurnOffAgentTools();
    if (does.kind === "gitIdentity") return onGitIdentity();
    if (does.kind === "notNeeded") return onNotNeeded();
    return again.press();
  };
  /** Whether a button's reading again is under way: its row says so then. */
  const reading = (button: SetupButton | null) => button?.does.kind === "again" && again.disabled;
  const actionOf = (button: SetupButton): RowAction => ({
    label: button.label,
    outside: button.does.kind === "docs",
    disabled: button.disabled || reading(button),
    onPress: () => press(button.does),
  });
  const notesAt = (key: string): RowNote[] =>
    view.notes.flatMap(({ of, at, text }) =>
      at === key ? [{ key: of, tone: "danger", text, onDismiss: () => onDismiss(of) }] : [],
    );
  const rows = view.steps.map(({ key, tone, title, line, button, opens }): ListRow => {
    const row = {
      key,
      ...(tone === null ? {} : { lead: { tone } }),
      title,
      line: reading(button) ? { state: { word: BOX_TEXTS.checking, dot: "busy" } as const } : line,
      action: button === null ? null : actionOf(button),
      notes: notesAt(key),
    };
    if (opens === null) return row;
    if ("tab" in opens) return { ...row, go: () => nav.openTab(opens.tab) };
    const { more, said, link, buttons = [] } = opens;
    const notes = said === undefined ? [more] : [more, said];
    const actions = buttons.map(actionOf);
    return {
      ...row,
      more: <RowMore notes={notes} link={{ href: link, about: title }} actions={actions} theme={theme} />,
    };
  });
  if (rest !== null)
    rows.push({
      key: rest.key,
      ...(rest.done ? {} : { lead: { tone: "success" } }),
      title: rest.title,
      line: { text: rest.stage },
      notes: notesAt(rest.key),
      more: (
        <RowMore
          notes={rest.means}
          link={{ href: rest.link, about: BOX_TEXTS.stage.about }}
          actions={rest.buttons.map(actionOf)}
          theme={theme}
        >
          <Facts
            facts={rest.facts.map(({ label, value, pill }) => ({
              label,
              value,
              ...(pill === null ? {} : { pill: <StatusPill {...pill} theme={theme} /> }),
            }))}
            theme={theme}
          />
        </RowMore>
      ),
    });
  return (
    <Section
      title={view.title}
      action={
        report === null
          ? null
          : { label: words.copyReport, icon: "Copy", onPress: () => copy(report, words.copied, words.notCopied) }
      }
      theme={theme}
    >
      <List rows={rows} next={view.next} lines="strong" theme={theme} />
    </Section>
  );
}
