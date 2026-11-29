import { type PluginWorkspacePanelProps, useSubscription } from "@getpaseo/plugin/client";
import { Icon, ScrollView, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { watchRuns, type Run } from "../shared/run";
import { useText } from "./i18n";
import { NewRunForm } from "./new-run-form";
import { RunView } from "./run-view";

/** Workspace tab: start a run and follow every run of this repository live. */
export function RunsPanel({ theme, layout, workspaceId, navigation }: PluginWorkspacePanelProps) {
  const [runs, setRuns] = useState<Run[]>([]);
  const subscription = useSubscription(watchRuns, { workspaceId }, (event) => setRuns(event.runs));
  const padding = layout.compact ? 16 : 24;
  const { t } = useText();

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding, gap: layout.compact ? 16 : 24 }}
    >
      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="Workflow" size={20} color={theme.colors.accent} />
          <Text style={{ color: theme.colors.foreground, fontSize: layout.compact ? 20 : 24, fontWeight: "700" }}>{t("app.name")}</Text>
        </View>
        <Text style={{ color: theme.colors.foregroundMuted }}>{t("panel.intro")}</Text>
      </View>
      <NewRunForm theme={theme} workspaceId={workspaceId} compact={layout.compact} />
      <SettingsSection title={t("panel.runs")}>
        <View style={{ gap: 12 }}>
          {subscription.status === "error" ? (
            <Text style={{ color: theme.colors.statusDanger }}>{subscription.error.message}</Text>
          ) : null}
          {subscription.status === "closed" ? (
            <Text style={{ color: theme.colors.statusWarning }}>{t("panel.liveStopped")}</Text>
          ) : null}
          {subscription.status === "live" && runs.length === 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted }}>{t("panel.empty")}</Text>
          ) : null}
          {runs.map((run) => (
            <RunView key={run.id} run={run} theme={theme} compact={layout.compact} navigation={navigation} />
          ))}
        </View>
      </SettingsSection>
    </ScrollView>
  );
}
