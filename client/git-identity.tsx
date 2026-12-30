import { useState } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import type { ChosenGit } from "../shared/git-identity";
import { BOX_TEXTS } from "./boxes-texts";
import { mutedTextColor } from "./colors";
import { useDialogWrite } from "./dialog-write";
import { GIT_KEYS, gitEntry } from "./git-identity-view";
import { Dialog, DialogButtons, DialogFacts, DialogText, Labelled } from "./visuals";
import { Field } from "./words";

/** Takes the Git name and e-mail of commits in the boxes; what is wrong is said from the first press on *Save* on. */
export function GitIdentityModal({
  saved,
  write,
  close,
  theme,
}: {
  saved: ChosenGit;
  write(chosen: ChosenGit): Promise<boolean>;
  close(): void;
  theme: PluginTheme;
}) {
  const [typed, setTyped] = useState(saved);
  const [pressed, setPressed] = useState(false);
  const { busy, send } = useDialogWrite(close);
  const T = BOX_TEXTS.git;
  const chosen = saved.name !== "" || saved.email !== "";
  const entry = gitEntry(typed, chosen);
  const save = () => {
    setPressed(true);
    if ("save" in entry) send(() => write(entry.save));
  };
  return (
    <Dialog title={T.title} close={close}>
      <DialogText text={T.text} theme={theme} />
      {GIT_KEYS.map((key) => {
        const wrong = pressed && "wrong" in entry ? entry.wrong[key] : null;
        return (
          <Labelled key={key} label={T.fields[key].label} theme={theme}>
            <Field
              theme={theme}
              value={typed[key]}
              onChangeText={(text) => setTyped((all) => ({ ...all, [key]: text }))}
              onSubmitEditing={save}
              accessibilityLabel={T.fields[key].label}
              placeholder={T.fields[key].example}
              placeholderTextColor={mutedTextColor(theme.colors)}
              autoCapitalize={key === "name" ? "words" : "none"}
              autoCorrect={false}
              autoFocus={key === "name"}
              editable={!busy}
              error={wrong !== null}
            />
            {wrong === null ? null : <DialogText text={wrong} tone="wrong" theme={theme} />}
          </Labelled>
        );
      })}
      {chosen ? <DialogText text={T.clear} tone="quiet" theme={theme} /> : null}
      <DialogFacts facts={T.facts} theme={theme} />
      <DialogButtons
        confirm={T.confirm}
        work={{ word: T.working, now: busy }}
        onConfirm={save}
        close={close}
        theme={theme}
      />
    </Dialog>
  );
}
