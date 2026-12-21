import { useState } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, ExternalLink, SettingsRow, useToast } from "@getpaseo/plugin/client/ui";
import type { BoxesResult, SetupResult } from "../shared/rpc";
import { BOX_TEXTS } from "./boxes-texts";
import type { Known } from "./known";
import { setupView, type SetupRowView } from "./setup-view";
import { AttentionCard, Button, FoldingSection, StatusPill } from "./visuals";

/*
 * The setup checklist in the Boxes tab (S5, "Setup checklist"): what it shows comes from `setupView`. It only reads;
 * its requests that change something are the image build, sent by the tab's build dialog (`onBuild` opens it), and
 * box mode's setup, sent by the tab's box mode dialog (`onSetUpBoxMode` opens it).
 */

export function SetupSection({
  answer,
  list,
  building,
  settingUp,
  theme,
  onBuild,
  onSetUpBoxMode,
}: {
  answer: Known<SetupResult>;
  /** The box list as the box card reads it: while it has no overview, the Podman and image lines say so too. */
  list: Known<BoxesResult>;
  building: boolean;
  /** Whether box mode's setup call is under way. */
  settingUp: boolean;
  theme: PluginTheme;
  onBuild(): void;
  /** Opens the box mode dialog with the service the setup stops (`boxModeUnit`). */
  onSetUpBoxMode(unit: string | null): void;
}) {
  const toast = useToast();
  const view = setupView(answer, list, building, settingUp);
  /** Folded or opened by hand; until then folded only while every line is green. */
  const [open, setOpen] = useState<boolean | null>(null);
  const collapsed = open === null ? view.folded : !open;
  const words = BOX_TEXTS.setup;
  const report = view.report;
  const copy = () => {
    if (report === null) return;
    copyText(report).then(
      () => toast.show(words.copied),
      () => toast.error(words.notCopied),
    );
  };
  return (
    <FoldingSection
      title={words.title}
      count={view.rows.length}
      collapsed={collapsed}
      label={`${words.title}, ${view.summary}`}
      onToggle={() => setOpen(collapsed)}
      theme={theme}
    >
      <AttentionCard theme={theme} lines="strong" tone={view.tone}>
        <SettingsRow label={view.summary}>
          {report !== null ? <Button kind="plain" label={words.copyReport} onPress={copy} theme={theme} /> : null}
        </SettingsRow>
        {view.rows.map((row) => (
          <SetupRow
            key={row.key}
            row={row}
            theme={theme}
            onBuild={onBuild}
            onSetUpBoxMode={() => onSetUpBoxMode(view.boxModeUnit)}
          />
        ))}
      </AttentionCard>
    </FoldingSection>
  );
}

function SetupRow({
  row,
  theme,
  onBuild,
  onSetUpBoxMode,
}: {
  row: SetupRowView;
  theme: PluginTheme;
  onBuild(): void;
  onSetUpBoxMode(): void;
}) {
  return (
    <SettingsRow label={row.title} hint={row.sentence}>
      {/* Wraps on a phone's width, so the pill, a button and the link never run off the row. */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <StatusPill tone={row.pill.tone} label={row.pill.label} theme={theme} />
        {row.build !== null ? (
          <Button kind="plain" label={row.build.label} disabled={row.build.disabled} onPress={onBuild} theme={theme} />
        ) : null}
        {row.setUpBoxMode !== null ? (
          <Button
            kind="plain"
            label={row.setUpBoxMode.label}
            disabled={row.setUpBoxMode.disabled}
            onPress={onSetUpBoxMode}
            theme={theme}
          />
        ) : null}
        <ExternalLink href={row.link} accessibilityLabel={`${BOX_TEXTS.setup.learnMore}: ${row.title}`}>
          {BOX_TEXTS.setup.learnMore}
        </ExternalLink>
      </View>
    </SettingsRow>
  );
}
