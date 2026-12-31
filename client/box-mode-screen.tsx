import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import type { BoxImageLine } from "../shared/box-image";
import type { BoxModePlace, TypedFolders } from "../shared/box-mode-commands";
import { boxModePlaceRpc, boxModeSetupRpc, type SetupResult } from "../shared/rpc";
import { LanguageOffer, useBuildLanguages } from "./box-languages";
import { afterLoads } from "./box-languages-view";
import { useBoxList } from "./box-list";
import { BOX_MODE_TEXTS } from "./box-mode-texts";
import {
  boxModeDialog,
  boxModeGuide,
  chooseView,
  foldersDialog,
  foldersFilled,
  settingUpNow,
  turnOffDialog,
  unitOf,
  type CommandDialog,
  type GuideButton,
  type GuideRow,
} from "./box-mode-view";
import { BOX_TEXTS } from "./boxes-texts";
import type { TabProject } from "./boxes-view";
import { mutedTextColor } from "./colors";
import { useCopy } from "./copy";
import type { Known } from "./known";
import { BOX_MODE_PLACE_KEY, SETUP_KEY } from "./keys";
import { List, ReadingSection, RowMore, Section, type HeadInfo, type ListRow, type RowAction } from "./list";
import { readAgainHead, useReadAgain } from "./read-again";
import { latest } from "./sb-route-reads";
import { useSetup } from "./setup-read";
import { openDocs } from "./setup-view";
import { SPACE } from "./shapes";
import { useTabProjects } from "./tab-projects";
import { LIST_TEXTS, titleCase } from "./ui-texts";
import { AttentionCard, Dialog, DialogButtons, DialogFacts, DialogText, Facts, Labelled, Page } from "./visuals";
import { Field } from "./words";

/*
 * The *Box mode* screen (invariant BM44): what box mode brings and costs, the steps to it and the way back. What it shows
 * comes from `client/box-mode-view.ts`. It only copies commands, which the user runs in a terminal; the one thing it asks
 * the daemon for is the setup itself, after its dialog, by the same request and rule as ever (BM29).
 */

const T = BOX_MODE_TEXTS;
/** The folders are read anew with the checks, so one press reads both. */
const KEYS = [SETUP_KEY];

interface Asked {
  kind: "choose" | "give" | "setUp" | "turnOff" | "takeBack";
  /** The state whose step asked (`BoxModeGuide.at`); null from elsewhere. */
  at: string | null;
}

export function BoxModeScreen(props: PluginScreenProps) {
  // Another host has folders and a state of its own.
  return <BoxModePage key={props.host.id} {...props} />;
}

function BoxModePage({ theme, host, layout }: PluginScreenProps) {
  const toast = useToast();
  const copy = useCopy();
  const queryClient = useQueryClient();
  const checks = useSetup();
  const readPlace = useRpc(boxModePlaceRpc);
  // Read after each answer of the checks and shown with that answer alone: new checks never stand beside old folders.
  const read = latest(
    useQuery({
      queryKey: [...BOX_MODE_PLACE_KEY, checks.query.dataUpdatedAt],
      queryFn: async () => ({ place: (await readPlace({})).place, checks: checks.query.data! }),
      enabled: checks.query.data !== undefined,
      placeholderData: (before: { place: BoxModePlace | null; checks: SetupResult } | undefined) => before,
    }),
  );
  const answer: Known<SetupResult> =
    checks.answer.state === "read" && read.state === "read"
      ? { state: "read", value: read.value.checks }
      : checks.answer;
  const place: Known<BoxModePlace | null> = read.state === "read" ? { state: "read", value: read.value.place } : read;
  // Whether the box image was ever built here, so the setup's dialog offers the boxes' languages with the first build.
  const { answer: boxes } = useBoxList(host.id);
  const { projects } = useTabProjects(host.id);
  const setUpBoxMode = useRpc(boxModeSetupRpc);
  const again = useReadAgain(KEYS);
  const [sent, setSent] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [copiedAt, setCopiedAt] = useState<string | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [explained, setExplained] = useState<boolean | null>(null);
  const [backOpen, setBackOpen] = useState(false);
  const guide = boxModeGuide(answer, place, { sent: sent || settingUpNow(checks.answer), copiedAt });
  const values = place.state === "read" ? place.value : null;

  /** Copies a command; one of the step to do now (`at`) is noted there once it was. */
  const copyCommand = (text: string, at: string | null) =>
    copy(text, BOX_TEXTS.setup.commandCopied, BOX_TEXTS.setup.commandNotCopied, () => {
      if (at !== null) setCopiedAt(at);
    });
  /** The one place box mode's setup is sent: only from its dialog's confirm. */
  async function sendSetUp() {
    const { refusals } = T.setUp;
    setSent(true);
    setRefused(null);
    let refusal: string | null;
    try {
      const result = await setUpBoxMode({});
      refusal = result.ok ? null : refusals[result.reason];
    } catch {
      refusal = refusals.error;
    }
    // Also after a refusal or an error: the setup may have started all the same, and the checks then say so.
    await queryClient.refetchQueries({ queryKey: SETUP_KEY }).catch(() => undefined);
    setRefused(refusal);
    setSent(false);
  }
  const press = ({ does }: GuideButton, at: string | null) => {
    if (does.kind === "copy") return copyCommand(does.text, at);
    if (does.kind === "docs")
      return void openDocs(does.link, openExternalUrl)?.catch(() => toast.error(BOX_TEXTS.setup.pageFailed));
    if (does.kind === "again") return again.press();
    return setAsked({ kind: does.kind, at });
  };
  const actionOf = (button: GuideButton, at: string | null = null): RowAction => ({
    label: button.label,
    outside: button.does.kind === "docs",
    disabled: button.disabled === true || (button.does.kind === "again" && again.disabled),
    onPress: () => press(button, at),
  });
  const stepRow = (row: GuideRow): ListRow => ({
    ...rowOf(row, guide?.at),
    // A step whose turn has not come has a mark too, so all titles start at one edge.
    lead: row.tone === null ? { icon: "Circle" } : { tone: row.tone },
  });
  const rowOf = ({ key, title, line, button, more }: GuideRow, at: string | null = null): ListRow => ({
    key,
    title,
    line,
    action: button === null ? null : actionOf(button, at),
    notes:
      key === "setUp" && refused !== null
        ? [{ key: "refused", tone: "danger", text: refused, onDismiss: () => setRefused(null) }]
        : [],
    ...(more === null
      ? {}
      : {
          more: (
            <RowMore
              notes={more.notes}
              link={{ href: more.link, about: title }}
              actions={more.buttons.map((one) => actionOf(one))}
              theme={theme}
            />
          ),
        }),
  });
  const open = explained ?? guide?.fresh ?? false;
  const about: HeadInfo = {
    label: titleCase(LIST_TEXTS.about(T.about.title)),
    open,
    onToggle: () => setExplained(!open),
    children: (
      <AttentionCard theme={theme} lines="strong">
        <Facts facts={T.about.facts} theme={theme} />
      </AttentionCard>
    ),
  };
  const close = () => setAsked(null);
  const copyAsked = (text: string) => copyCommand(text, asked?.at ?? null);
  const command: CommandDialog | null =
    asked?.kind === "turnOff"
      ? turnOffDialog()
      : (asked?.kind === "give" || asked?.kind === "takeBack") && values !== null
        ? foldersDialog(asked.kind, values)
        : null;
  return (
    <ScrollView contentContainerStyle={{ padding: SPACE.l }}>
      <View style={{ width: "100%", maxWidth: 860, alignSelf: "center" }}>
        <Page compact={layout.compact}>
          {guide === null ? (
            <ReadingSection title={T.section.on} rows={5} lines="strong" theme={theme} />
          ) : (
            <>
              <Section title={guide.title} action={readAgainHead(again)} info={about} theme={theme}>
                <List rows={guide.rows.map(stepRow)} next={guide.next} lines="strong" theme={theme} />
              </Section>
              {guide.back.length === 0 ? null : (
                <Section
                  title={T.back.section}
                  fold={{ open: backOpen, onToggle: () => setBackOpen(!backOpen) }}
                  theme={theme}
                >
                  {backOpen ? <List rows={guide.back.map((row) => rowOf(row))} lines="strong" theme={theme} /> : null}
                </Section>
              )}
            </>
          )}
        </Page>
      </View>
      {asked?.kind === "choose" && values !== null ? (
        <ChooseModal place={values} projects={projects} copy={copyAsked} close={close} theme={theme} />
      ) : null}
      {command === null ? null : <CommandModal dialog={command} copy={copyAsked} close={close} theme={theme} />}
      {asked?.kind === "setUp" ? (
        <SetUpModal
          unit={unitOf(answer)}
          image={boxes.state === "read" ? boxes.value.image : null}
          setUp={() => void sendSetUp()}
          close={close}
          theme={theme}
        />
      ) : null}
    </ScrollView>
  );
}

const FIELDS = ["projects", "worktrees", "boxHomes"] as const satisfies readonly (keyof TypedFolders)[];

/** Names the folders and copies the command that puts them into Paseo's service; nothing typed is sent or saved. */
function ChooseModal({
  place,
  projects,
  copy,
  close,
  theme,
}: {
  place: BoxModePlace;
  projects: readonly TabProject[];
  copy(text: string): void;
  close(): void;
  theme: PluginTheme;
}) {
  const [typed, setTyped] = useState(() => foldersFilled(place, projects));
  const [pressed, setPressed] = useState(false);
  const words = T.choose;
  const view = chooseView(typed, place, projects);
  const confirm = () => {
    setPressed(true);
    if (view.command === null) return;
    close();
    copy(view.command);
  };
  return (
    <Dialog title={words.title} close={close}>
      <DialogText text={words.what} theme={theme} />
      {FIELDS.map((key) => {
        const wrong = pressed ? view.wrong[key] : null;
        const { label, hint, example } = words.fields[key];
        return (
          <Labelled key={key} label={label} theme={theme}>
            <Field
              theme={theme}
              value={typed[key]}
              onChangeText={(text) => setTyped((all) => ({ ...all, [key]: text }))}
              onSubmitEditing={confirm}
              accessibilityLabel={label}
              placeholder={example}
              placeholderTextColor={mutedTextColor(theme.colors)}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus={key === "projects"}
              error={wrong !== null}
            />
            <DialogText text={wrong ?? hint} tone={wrong === null ? "quiet" : "wrong"} theme={theme} />
          </Labelled>
        );
      })}
      <DialogFacts facts={view.facts} theme={theme} />
      <DialogButtons confirm={words.confirm} onConfirm={confirm} close={close} theme={theme} />
    </Dialog>
  );
}

/** Says what a command does, then copies it. */
function CommandModal({
  dialog,
  copy,
  close,
  theme,
}: {
  dialog: CommandDialog;
  copy(text: string): void;
  close(): void;
  theme: PluginTheme;
}) {
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <DialogFacts facts={dialog.facts} theme={theme} />
      <DialogButtons
        confirm={dialog.confirm}
        onConfirm={() => (close(), copy(dialog.command))}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}

/**
 * Box mode's setup, asked first: what box mode is, that Paseo restarts, the service it stops and how to go back; where it
 * builds the first box image also the languages for the boxes, saved before the setup starts.
 */
function SetUpModal({
  unit,
  image,
  setUp,
  close,
  theme,
}: {
  unit: string | null;
  image: BoxImageLine | null;
  setUp(): void;
  close(): void;
  theme: PluginTheme;
}) {
  const dialog = boxModeDialog(unit);
  const languages = useBuildLanguages(image, close);
  return (
    <Dialog title={dialog.title} close={close}>
      <DialogText text={dialog.text} theme={theme} />
      <LanguageOffer languages={languages} lines="strong" theme={theme} />
      <DialogFacts facts={afterLoads(dialog.facts, languages.facts)} theme={theme} />
      <DialogButtons
        confirm={dialog.confirm}
        disabled={languages.unread}
        work={{ word: BOX_TEXTS.languages.working, now: languages.busy }}
        onConfirm={() => languages.confirm(setUp)}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
