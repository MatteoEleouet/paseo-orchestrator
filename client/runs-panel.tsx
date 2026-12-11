import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginWorkspacePanelProps, useSubscription } from "@getpaseo/plugin/client";
import { Icon, ScrollView, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { watchRuns, type Run } from "../shared/run";
import type { Navigation } from "./agent-pill";
import { useText } from "./i18n";
import { StatusDot } from "./kit";
import { NewRunForm } from "./new-run-form";
import { runProgress, runRank, statusColor } from "./presentation";
import { RunView } from "./run-view";

/**
 * Workspace tab: start a run and follow every run of this repository live. The runs waiting on you or at work come
 * first, in full; a finished one reads on one line until opened.
 */
export function RunsPanel({ theme, layout, workspaceId, navigation }: PluginWorkspacePanelProps) {
  const [received, setRuns] = useState<Run[]>([]);
  const subscription = useSubscription(watchRuns, { workspaceId }, (event) => setRuns(event.runs));
  const padding = layout.compact ? 16 : 24;
  const { t } = useText();
  const runs = [...received].sort((a, b) => runRank(a) - runRank(b));
  // The form starts open while no run is at work, decided once the runs are known, then stays as the user leaves
  // it: a run starting elsewhere must not fold it under the user's fingers.
  const [formOpen, setFormOpen] = useState<boolean | null>(null);
  const atWork = runs.some((run) => runRank(run) < 2);
  const showForm = formOpen ?? !atWork;
  useEffect(() => {
    if (formOpen === null && subscription.status === "live") setFormOpen(!atWork);
  }, [subscription.status]);
  // A run seen at work here stays unfolded once it finishes, its outcome and actions in sight.
  const seenAtWork = useRef(new Set<string>());
  for (const run of runs) if (runRank(run) < 2) seenAtWork.current.add(run.id);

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
      <NewRunForm theme={theme} workspaceId={workspaceId} compact={layout.compact} open={showForm} onToggle={() => setFormOpen(!showForm)} />
      <SettingsSection title={t("panel.runs")}>
        <View style={{ gap: 12 }}>
          {subscription.status === "connecting" ? <Text style={{ color: theme.colors.foregroundMuted }}>{t("panel.loading")}</Text> : null}
          {subscription.status === "error" ? (
            <Text style={{ color: theme.colors.statusDanger }}>{subscription.error.message}</Text>
          ) : null}
          {subscription.status === "closed" ? (
            <Text style={{ color: theme.colors.statusWarning }}>{t("panel.liveStopped")}</Text>
          ) : null}
          {subscription.status === "live" && runs.length === 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted }}>{t("panel.empty")}</Text>
          ) : null}
          {runs.map((run) =>
            runRank(run) < 2 ? (
              <RunView key={run.id} run={run} theme={theme} compact={layout.compact} navigation={navigation} />
            ) : (
              <FinishedRun
                key={run.id}
                run={run}
                theme={theme}
                compact={layout.compact}
                navigation={navigation}
                initiallyOpen={seenAtWork.current.has(run.id)}
              />
            ),
          )}
        </View>
      </SettingsSection>
    </ScrollView>
  );
}

/** A finished run on one line, "Done · request · 3/4 tasks merged"; pressed, the whole run under it. */
function FinishedRun({
  run,
  theme,
  compact,
  navigation,
  initiallyOpen,
}: {
  run: Run;
  theme: PluginTheme;
  compact: boolean;
  navigation: Navigation;
  initiallyOpen: boolean;
}) {
  const { t } = useText();
  const [open, setOpen] = useState(initiallyOpen);
  const progress = runProgress(t, run);
  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t(`runStatus.${run.status}`)}, ${run.request}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((was) => !was)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingVertical: 8,
          paddingHorizontal: 12,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
        })}
      >
        <StatusDot color={statusColor(theme, run.status)} />
        <Text style={{ color: statusColor(theme, run.status), fontSize: 13, fontWeight: "600" }}>{t(`runStatus.${run.status}`)}</Text>
        <Text style={{ flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: 13 }} numberOfLines={1}>
          {run.request}
        </Text>
        {progress ? (
          <Text style={{ flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
            {progress}
          </Text>
        ) : null}
        <Icon name={open ? "ChevronUp" : "ChevronDown"} size={16} color={theme.colors.foregroundMuted} />
      </Pressable>
      {open ? <RunView run={run} theme={theme} compact={compact} navigation={navigation} /> : null}
    </View>
  );
}
