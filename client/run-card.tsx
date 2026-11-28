import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Text, View } from "react-native";
import type { RunCard } from "../shared/run";
import { Chip, StatusDot } from "./kit";
import { RUN_STATUS_LABELS, statusColor, taskStatusLabel } from "./presentation";

/** Live run summary that the daemon keeps up to date in the planner's timeline. */
export function RunCardView({ item, theme, layout }: PluginTimelineItemProps<RunCard>) {
  const card = item.data;
  const styles = useMemo(
    () => ({
      card: {
        gap: 10,
        padding: layout.compact ? 12 : 16,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      header: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      title: { color: theme.colors.foreground, fontWeight: "700" as const, fontSize: 15 },
      status: { color: statusColor(theme, card.status), marginLeft: "auto" as const, fontSize: 13 },
      request: { color: theme.colors.foreground },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
      chips: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6 },
      task: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      taskTitle: { color: theme.colors.foreground, flexShrink: 1 },
      error: { color: theme.colors.statusDanger, fontSize: 13 },
    }),
    [theme, layout.compact, card.status],
  );

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Icon name="Workflow" size={16} color={theme.colors.accent} />
        <Text style={styles.title}>Neon</Text>
        <Text style={styles.status}>{RUN_STATUS_LABELS[card.status]}</Text>
      </View>
      <Text style={styles.request} numberOfLines={3}>
        {card.request}
      </Text>
      <View style={styles.chips}>
        <Chip theme={theme} label="Plan" value={card.roles.planner} />
        <Chip theme={theme} label="Code" value={card.roles.implementer} />
        <Chip theme={theme} label="Relecture" value={card.roles.reviewer} />
      </View>
      {card.goal ? <Text style={styles.muted}>{card.goal}</Text> : null}
      {card.tasks.map((task) => (
        <View key={task.id} style={styles.task}>
          <StatusDot color={statusColor(theme, task.status, task.waitingPermission)} />
          <Text style={styles.taskTitle} numberOfLines={1}>
            {task.title}
          </Text>
          <Text style={styles.muted}>{taskStatusLabel(task)}</Text>
        </View>
      ))}
      {card.integrationBranch ? <Text style={styles.muted}>Branche : {card.integrationBranch}</Text> : null}
      {card.error ? <Text style={styles.error}>{card.error}</Text> : null}
    </View>
  );
}
