import { useState } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, ExternalLink, SettingsRow, useToast } from "@getpaseo/plugin/client/ui";
import type { SetupResult } from "../shared/rpc";
import { BOX_TEXTS } from "./boxes-texts";
import type { Known } from "./known";
import { setupView, type SetupRowView } from "./setup-view";
import { AttentionCard, Button, FoldingSection, StatusPill } from "./visuals";

/*
 * The setup checklist in the Boxes tab (S5, "Setup checklist"): what it shows comes from `setupView`. It only reads;
 * its one request that changes something is the image build, sent by the tab's build dialog (`onBuild` opens it).
 */

export function SetupSection({
  answer,
  building,
  theme,
  onBuild,
}: {
  answer: Known<SetupResult>;
  building: boolean;
  theme: PluginTheme;
  onBuild(): void;
}) {
  const toast = useToast();
  const view = setupView(answer, building);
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
          <SetupRow key={row.key} row={row} theme={theme} onBuild={onBuild} />
        ))}
      </AttentionCard>
    </FoldingSection>
  );
}

function SetupRow({ row, theme, onBuild }: { row: SetupRowView; theme: PluginTheme; onBuild(): void }) {
  return (
    <SettingsRow label={row.title} hint={row.sentence}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <StatusPill tone={row.pill.tone} label={row.pill.label} theme={theme} />
        {row.build !== null ? (
          <Button kind="plain" label={row.build.label} disabled={row.build.disabled} onPress={onBuild} theme={theme} />
        ) : null}
        <ExternalLink href={row.link} accessibilityLabel={`${BOX_TEXTS.setup.learnMore}: ${row.title}`}>
          {BOX_TEXTS.setup.learnMore}
        </ExternalLink>
      </View>
    </SettingsRow>
  );
}
