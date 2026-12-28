import type { PluginTheme } from "@getpaseo/plugin";
import { useToast } from "@getpaseo/plugin/client/ui";
import type { QueueAnswer, QueueRead, QueueSetting } from "../shared/queue-rpc";
import { QUEUE_CHATS, QUEUE_MEMORY_GB } from "../shared/queue-settings";
import type { Lists } from "../shared/switchboard/rpc";
import type { TabProject } from "./boxes-view";
import type { Known } from "./known";
import { Section } from "./list";
import { SettingsRow, SettingsSelect } from "./paseo-rows";
import { useAbout } from "./queue-about";
import { QUEUE_TEXTS } from "./queue-texts";
import { settingSaid, turnOnView, type Names, type Said } from "./queue-view";
import { RemoveRow } from "./remove-row";
import { AttentionCard, Button, Notice } from "./visuals";

/*
 * What the owner chooses for the queue, in the tab's last card, and before that in the card that sets the queue up. Each
 * choice is saved at once, by the queue's own call, and nothing is chosen for the owner: a mode is never preselected,
 * and a model shown because it is Paseo's own default is saved only with the press that turns the queue on.
 */

const T = QUEUE_TEXTS;
const S = T.setting;

/** What there is to choose from, as Paseo lists it. */
export interface Choices {
  projects: readonly TabProject[];
  models: readonly Choice[];
  modes: readonly Choice[];
  /** Paseo's own choice of a model; null when it has none or its list can't be read. */
  model: string | null;
  /** Whether the lists of models and modes can't be read. */
  unread: boolean;
  names: Names;
}
type Choice = { label: string; value: string };

/** The models and modes of Claude in Paseo's lists. */
export function claudeLists(lists: Known<Lists>): Omit<Choices, "projects"> {
  const claude =
    lists.state === "read" ? lists.value.providers.find(({ provider }) => provider === "claude") : undefined;
  const choice = ({ id, label }: { id: string; label: string }): Choice => ({ value: id, label });
  const [models, modes] = [(claude?.models ?? []).map(choice), (claude?.modes ?? []).map(choice)];
  const names = (of: readonly Choice[]) => new Map(of.map(({ value, label }) => [value, label]));
  return {
    models,
    modes,
    model: claude?.models.find(({ isDefault }) => isDefault)?.id ?? null,
    unread: lists.state === "failed" || (lists.state === "read" && claude === undefined),
    names: { models: names(models), modes: names(modes) },
  };
}

interface Given {
  read: QueueRead;
  choices: Choices;
  /** Nothing can be changed now: a press is under way, or the daemon would refuse it. */
  off: boolean;
  /** The change of the settings under way: which one, and what it says of itself. */
  work: { row?: string; word: string } | null;
  note: Said | null;
  /** Saves one change, saying `word` meanwhile, and answers what came of it; null where nothing was sent. */
  set(setting: QueueSetting, word: string): Promise<QueueAnswer | null>;
  reload: { reading: boolean; press(): void };
  theme: PluginTheme;
}

/** `options` with what is chosen among them, also where Paseo no longer lists it, or a line that asks to choose. */
function optionsOf(options: readonly Choice[], chosen: string | null, name: string | null = null): Choice[] {
  if (chosen === null) return [{ label: S.choose, value: "" }, ...options];
  return options.some(({ value }) => value === chosen)
    ? [...options]
    : [{ label: name ?? chosen, value: chosen }, ...options];
}

/** The quiet line of the row of `does`: what its change under way says, else `hint`. */
const hintOf = ({ work }: Given, does: QueueSetting["do"], hint: string) => (work?.row === does ? work.word : hint);

/** The rows of a project, a model and a mode; an array, as the card draws its line between its own children only. */
function choiceRows(props: Given) {
  const { read, choices, off, set } = props;
  const values = read.settings.is === "read" ? read.settings.values : null;
  const { projects, models, modes } = choices;
  const model = values?.model ?? choices.model;
  const mode = values?.mode ?? null;
  const project = values?.projectId ?? null;
  const save = (setting: QueueSetting) => void set(setting, S.saving);
  const locked = off || values === null;
  return [
    <SettingsSelect
      key="project"
      label={S.project.label}
      hint={hintOf(props, "project", S.project.hint)}
      value={project ?? ""}
      options={optionsOf(
        projects.map(({ id, title }) => ({ label: title, value: id })),
        project,
        read.project?.name ?? null,
      )}
      disabled={locked}
      onValueChange={(projectId) => (projectId === "" ? undefined : save({ do: "project", projectId }))}
    />,
    <SettingsSelect
      key="model"
      label={S.model.label}
      hint={hintOf(props, "model", choices.unread ? S.listUnread : S.model.hint)}
      value={model ?? ""}
      options={optionsOf(models, model)}
      disabled={locked || models.length === 0}
      onValueChange={(chosen) => (chosen === "" ? undefined : save({ do: "model", model: chosen }))}
    />,
    <SettingsSelect
      key="mode"
      label={S.mode.label}
      hint={hintOf(props, "mode", (mode === null ? undefined : S.modes[mode]) ?? S.mode.hint)}
      value={mode ?? ""}
      options={optionsOf(modes, mode)}
      disabled={locked || modes.length === 0}
      onValueChange={(chosen) => (chosen === "" ? undefined : save({ do: "mode", mode: chosen }))}
    />,
  ];
}

/** What a change of the settings does or did, last in their card. */
function saidRows({ note, theme }: Given) {
  return note === null ? [] : [<Notice key="said" tone={note.tone} text={note.text} theme={theme} />];
}

/** The first card of a queue nobody turned on yet: what it needs, and *Turn On*. */
export function SetUpSection(props: Given) {
  const { read, choices, off, set, theme } = props;
  const view = turnOnView(read, choices.model !== null);
  const values = read.settings.is === "read" ? read.settings.values : null;
  const info = useAbout(T.setUp.title, T.info.slice(0, 2), true, theme);
  const model = values?.model === null && choices.model !== null ? { model: choices.model } : {};
  return (
    <Section title={T.setUp.title} info={info} theme={theme}>
      <AttentionCard lines="strong" theme={theme}>
        {[
          ...choiceRows(props),
          <SettingsRow key="on" label={T.setUp.turnOn} hint={hintOf(props, "on", view.hint)}>
            <Button
              kind="main"
              size="small"
              label={T.presses.turnOn.label}
              disabled={off || !view.ready || values === null}
              onPress={() => void set({ do: "on", on: true, ...model }, T.presses.turnOn.busy)}
              theme={theme}
            />
          </SettingsRow>,
          ...saidRows(props),
        ]}
      </AttentionCard>
    </Section>
  );
}

const sizes = ({ min, max }: { min: number; max: number }) =>
  Array.from({ length: max - min + 1 }, (_, i) => String(min + i));
const CHATS = sizes(QUEUE_CHATS).map((value) => ({ label: value, value }));
const MEMORY = sizes(QUEUE_MEMORY_GB).map((value) => ({ label: `${value} GB`, value }));

/** The settings of a queue in use; ones that can't be read say so, and ones that aren't valid can be reset. */
export function QueueSettingsSection(props: Given) {
  const { read, off, set, reload, theme } = props;
  const { settings } = read;
  const toast = useToast();
  if (settings.is !== "read") {
    const invalid = settings.is === "invalid";
    return (
      <Section title={T.settings} theme={theme}>
        <AttentionCard lines="strong" theme={theme}>
          <SettingsRow label={S.unread} hint={invalid ? S.invalidHint : S.unreadHint}>
            {invalid ? (
              <Button size="small" label={T.reload} disabled={reload.reading} onPress={reload.press} theme={theme} />
            ) : (
              <Button
                kind="main"
                size="small"
                label={T.reload}
                disabled={reload.reading}
                onPress={reload.press}
                theme={theme}
              />
            )}
          </SettingsRow>
          {invalid ? (
            <RemoveRow
              label={S.restore}
              hint={S.restoreHint}
              dialog={S.restoreDialog}
              disabled={off}
              // The dialog lies over what the card would say.
              write={async () => {
                const answer = await set({ do: "defaults" }, S.restoreDialog.working);
                const said = answer === null ? null : settingSaid(answer);
                if (said !== null) toast.error(said.text);
                return answer?.is === "done";
              }}
              theme={theme}
            />
          ) : null}
          {saidRows(props)}
        </AttentionCard>
      </Section>
    );
  }
  const { values } = settings;
  return (
    <Section title={T.settings} theme={theme}>
      <AttentionCard lines="strong" theme={theme}>
        {[
          ...choiceRows(props),
          <SettingsSelect
            key="chats"
            label={S.chats.label}
            hint={hintOf(props, "chats", S.chats.hint)}
            value={String(values.chats)}
            options={CHATS}
            disabled={off}
            onValueChange={(chats) => void set({ do: "chats", chats: Number(chats) }, S.saving)}
          />,
          <SettingsSelect
            key="memory"
            label={S.memory.label}
            hint={hintOf(props, "memoryGb", S.memory.hint)}
            value={String(values.memoryGb)}
            options={MEMORY}
            disabled={off}
            onValueChange={(gb) => void set({ do: "memoryGb", memoryGb: Number(gb) }, S.saving)}
          />,
          ...(values.on
            ? [
                <SettingsRow key="off" label={S.off.label} hint={hintOf(props, "on", S.off.hint)}>
                  <Button
                    size="small"
                    label={T.presses.turnOff.label}
                    disabled={off}
                    onPress={() => void set({ do: "on", on: false }, T.presses.turnOff.busy)}
                    theme={theme}
                  />
                </SettingsRow>,
              ]
            : []),
          ...saidRows(props),
        ]}
      </AttentionCard>
    </Section>
  );
}
