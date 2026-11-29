import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginScreenProps,
  type PluginSidebarItemProps,
  useSubscription,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { needsAttention, watchRecentRuns, type Run } from "../shared/run";
import { StatusDot } from "./kit";
import { RUN_STATUS_LABELS, statusColor } from "./presentation";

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
  const running = runs.filter((run) => run.status === "planning" || run.status === "running").length;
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
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 12 }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="Workflow" size={20} color={theme.colors.accent} />
        <Text style={{ color: theme.colors.foreground, fontSize: layout.compact ? 20 : 24, fontWeight: "700" }}>Orchestrateur</Text>
      </View>
      <Text style={{ color: theme.colors.foregroundMuted }}>
        Exécutions en cours et de la dernière journée, tous dépôts confondus. L'historique complet d'un dépôt est dans son
        panneau Orchestrateur.
      </Text>
      {runs.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted }}>
          Aucune exécution récente. Lance /orchestrer dans un espace de travail.
        </Text>
      ) : null}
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
  const merged = run.tasks.filter((task) => task.status === "done").length;
  const repository = run.repoDir.split(/[\\/]/).pop() ?? run.repoDir;
  const attention =
    run.status === "plan_ready"
      ? "Plan à valider"
      : run.tasks.some((task) => task.waitingPermission)
        ? "Une tâche attend une permission"
        : null;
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
        <Text style={{ color: statusColor(theme, run.status), fontWeight: "600" }}>{RUN_STATUS_LABELS[run.status]}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, marginLeft: "auto" }}>{repository}</Text>
      </View>
      <Text style={{ color: theme.colors.foreground }} numberOfLines={2}>
        {run.request}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
        {run.tasks.length > 0 ? `${merged}/${run.tasks.length} tâche(s) fusionnée(s)` : "Plan en cours"}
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
