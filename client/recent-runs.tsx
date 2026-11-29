import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginScreenProps,
  type PluginSidebarItemProps,
  useSubscription,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { isActive, needsAttention, watchRecentRuns, type Run } from "../shared/run";
import { useText } from "./i18n";
import { StatusDot } from "./kit";
import { statusColor } from "./presentation";

export const RECENT_RUNS_SCREEN = "overview";

function useRecentRuns(): Run[] {
  const [runs, setRuns] = useState<Run[]>([]);
  useSubscription(watchRecentRuns, {}, (event) => setRuns(event.runs));
  return runs;
}

/** Sidebar row; its badge counts runs waiting on you, or else the runs in progress. */
export function RunsSidebarItem({ theme, currentScreen, openScreen }: PluginSidebarItemProps) {
  const runs = useRecentRuns();
  const waiting = runs.filter(needsAttention).length;
  const running = runs.filter((run) => isActive(run.status)).length;
  const badge =
    waiting > 0 ? (
      <Badge theme={theme} count={waiting} color={theme.colors.statusWarning} />
    ) : running > 0 ? (
      <Badge theme={theme} count={running} color={theme.colors.accent} />
    ) : undefined;
  return (
    <SidebarRow
      icon="Workflow"
      active={currentScreen?.screenId === RECENT_RUNS_SCREEN}
      onPress={() => openScreen({ screenId: RECENT_RUNS_SCREEN })}
      trailing={badge}
    />
  );
}

/** Every active run and every run of the last day, across repositories. */
export function RecentRunsScreen({ theme, layout, navigation }: PluginScreenProps) {
  const runs = useRecentRuns();
  const { t } = useText();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 12 }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="Workflow" size={20} color={theme.colors.accent} />
        <Text style={{ color: theme.colors.foreground, fontSize: layout.compact ? 20 : 24, fontWeight: "700" }}>{t("app.name")}</Text>
      </View>
      <Text style={{ color: theme.colors.foregroundMuted }}>{t("recent.intro")}</Text>
      {runs.length === 0 ? <Text style={{ color: theme.colors.foregroundMuted }}>{t("recent.empty")}</Text> : null}
      {runs.map((run) => (
        <RunRow
          key={run.id}
          run={run}
          theme={theme}
          onOpen={
            navigation
              ? () =>
                  run.plannerAgentId
                    ? navigation.openAgent({ agentId: run.plannerAgentId })
                    : navigation.openWorkspace({ workspaceId: run.workspaceId })
              : undefined
          }
        />
      ))}
    </ScrollView>
  );
}

function RunRow({ run, theme, onOpen }: { run: Run; theme: PluginTheme; onOpen?: () => void }) {
  const { t } = useText();
  const merged = run.tasks.filter((task) => task.status === "done").length;
  const repository = run.repoDir.split(/[\\/]/).pop() ?? run.repoDir;
  let attention: string | null = null;
  if (run.status === "plan_ready") attention = t("recent.planToApprove");
  else if (run.tasks.some((task) => task.waitingPermission)) attention = t("recent.taskWaitingPermission");
  return (
    <Pressable
      accessibilityRole={onOpen ? "button" : undefined}
      accessibilityLabel={`${repository} : ${run.request}`}
      disabled={!onOpen}
      onPress={onOpen}
      style={{
        gap: 6,
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: attention ? theme.colors.statusWarning : theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <StatusDot color={statusColor(theme, run.status)} />
        <Text style={{ color: statusColor(theme, run.status), fontWeight: "600" }}>{t(`runStatus.${run.status}`)}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, marginLeft: "auto" }}>{repository}</Text>
      </View>
      <Text style={{ color: theme.colors.foreground }} numberOfLines={2}>
        {run.request}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
        {run.tasks.length > 0 ? t("recent.merged", { merged, count: run.tasks.length }) : t("recent.planning")}
      </Text>
      {attention ? <Text style={{ color: theme.colors.statusWarning, fontSize: 13 }}>{attention}</Text> : null}
    </Pressable>
  );
}

function Badge({ theme, count, color }: { theme: PluginTheme; count: number; color: string }) {
  return (
    <View
      accessibilityLabel={`${count}`}
      style={{ minWidth: 20, paddingHorizontal: 6, borderRadius: 10, backgroundColor: color, alignItems: "center" }}
    >
      <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "700" }}>{count}</Text>
    </View>
  );
}
