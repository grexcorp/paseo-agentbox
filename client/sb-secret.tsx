import { useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { useCopy } from "./copy";
import { newSecret } from "./sb-messages-edits";
import { MESSAGES_TEXTS } from "./sb-messages-view";
import { SPACE } from "./shapes";
import { Button } from "./visuals";
import { Words } from "./words";

/**
 * The secret's field (`children`) with *Generate* under it, which puts a new secret in its place, shown and copied: the
 * one time a secret is shown (MT4), as it has to go into Infisical too. It is kept in a ref of this component alone and
 * goes with *Clear*, the form or the dialog; `onMade` hands it to the field's own ref.
 */
export function SecretMaker({
  disabled,
  onMade,
  onClear,
  theme,
  children,
}: {
  disabled: boolean;
  onMade(text: string): void;
  onClear(): void;
  theme: PluginTheme;
  children: ReactNode;
}) {
  const T = MESSAGES_TEXTS.token;
  const copy = useCopy();
  const secret = useRef("");
  const [made, setMade] = useState(false);
  const copyIt = () => copy(secret.current, T.copied, T.notCopied);
  const generate = () => {
    secret.current = newSecret();
    setMade(true);
    onMade(secret.current);
    copyIt();
  };
  const clear = () => {
    secret.current = "";
    setMade(false);
    onClear();
  };
  return (
    <View style={{ gap: SPACE.s }}>
      {made ? (
        <Words theme={theme} size="code" line="code" selectable style={{ color: theme.colors.foreground }}>
          {secret.current}
        </Words>
      ) : (
        children
      )}
      <View style={{ flexDirection: "row", gap: SPACE.s }}>
        {/* One button with two words, so the focus stays on it. */}
        <Button
          size="small"
          label={made ? T.copy : T.generate}
          disabled={disabled}
          onPress={made ? copyIt : generate}
          theme={theme}
        />
        {made ? <Button size="small" label={T.clear} disabled={disabled} onPress={clear} theme={theme} /> : null}
      </View>
    </View>
  );
}
