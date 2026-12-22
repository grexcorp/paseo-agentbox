import { useState } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { copyText, SettingsRow, useToast } from "@getpaseo/plugin/client/ui";
import type { BoxesResult, SetupResult } from "../shared/rpc";
import { BOX_TEXTS } from "./boxes-texts";
import { imageLine } from "./boxes-view";
import type { Known } from "./known";
import { setupView, type SetupRowView } from "./setup-view";
import { quietTextColor } from "./colors";
import { AttentionCard, Button, FoldingSection, LearnMore, StatusPill, usePhone } from "./visuals";
import { grow, Words } from "./words";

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
  const view = setupView(answer, list, building, settingUp, imageLine(list, building));
  /** Folded or opened by hand; until then folded while no line says Not ready. */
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
      pill={view.pill}
      collapsed={collapsed}
      label={`${words.title}, ${view.summary}`}
      onToggle={() => setOpen(collapsed)}
      theme={theme}
    >
      <AttentionCard theme={theme} lines="strong">
        <SettingsRow label={view.summary}>
          {report !== null ? <Button label={words.copyReport} onPress={copy} theme={theme} /> : null}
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

/**
 * One line of the checklist (L5): its title and sentence, then its pill, its button and the link out. On a phone the
 * text takes the width and the pill stands at the left of its own line under it, the rest at the right; every line
 * breaks the same way, the image line too.
 */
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
  const phone = usePhone();
  const scale = grow(theme);
  // Wide, the action stands before the pill, so the pills of every line end at one edge, before Learn More; on a
  // phone the pill comes first, at the left under the text (L5), and the action after it.
  const actions = (
    <>
      {row.build !== null ? (
        <Button label={row.build.label} disabled={row.build.disabled} onPress={onBuild} theme={theme} />
      ) : null}
      {row.setUpBoxMode !== null ? (
        <Button
          label={row.setUpBoxMode.label}
          disabled={row.setUpBoxMode.disabled}
          onPress={onSetUpBoxMode}
          theme={theme}
        />
      ) : null}
    </>
  );
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 12,
        rowGap: 10,
        paddingHorizontal: 16,
        paddingVertical: 12,
        minHeight: 56,
      }}
    >
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: phone ? "100%" : scale.px(200), gap: 3 }}>
        <Words theme={theme} size="base" line="base" style={{ color: theme.colors.foreground }}>
          {row.title}
        </Words>
        <Words theme={theme} size="small" line="small" style={{ color: quietTextColor(theme.colors) }}>
          {row.sentence}
        </Words>
      </View>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
          ...(phone ? { width: "100%" } : { marginLeft: "auto" }),
        }}
      >
        {phone ? null : actions}
        <View style={phone ? { marginRight: "auto" } : {}}>
          <StatusPill tone={row.pill.tone} label={row.pill.label} theme={theme} />
        </View>
        {phone ? actions : null}
        <LearnMore href={row.link} about={row.title} theme={theme} />
      </View>
    </View>
  );
}
