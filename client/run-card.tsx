import { type PluginTimelineItemProps, useAgent, useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { Text, View } from "react-native";
import { approveRun, cancelRun, syncComposerTeam, type RunCard } from "../shared/run";
import { COMPOSER_TEAM_KEY } from "../shared/settings";
import { Button, Chip, StatusDot } from "./kit";
import { RUN_STATUS_LABELS, statusColor, taskStatusLabel } from "./presentation";

/** Live run summary that the daemon keeps up to date in the planner's timeline, with the run's actions. */
export function RunCardView({ agentId, item, theme, layout }: PluginTimelineItemProps<RunCard>) {
  const card = item.data;
  const approve = useRpc(approveRun);
  const cancel = useRpc(cancelRun);
  const syncTeam = useRpc(syncComposerTeam);
  const toast = useToast();
  const act = useMutation({
    mutationFn: (action: "approve" | "cancel") => {
      const ref = { runId: card.runId ?? "", workspaceId: card.workspaceId };
      return action === "approve" ? approve(ref) : cancel(ref);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
  });
  // The planner's composer can change the team until the plan runs; the card follows it.
  const team = useAgent(agentId, (agent) => JSON.stringify(agent.metadata[COMPOSER_TEAM_KEY] ?? null));
  const waiting = card.status === "plan_ready";
  useEffect(() => {
    if (waiting && team && team !== "null") void syncTeam({ agentId }).catch(() => undefined);
  }, [waiting, team, agentId, syncTeam]);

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
      row: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6 },
      task: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      taskTitle: { color: theme.colors.foreground, flexShrink: 1 },
      error: { color: theme.colors.statusDanger, fontSize: 13 },
    }),
    [theme, layout.compact, card.status],
  );
  const cancellable = waiting || card.status === "planning" || card.status === "running";

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Icon name="Workflow" size={16} color={theme.colors.accent} />
        <Text style={styles.title}>Orchestrateur</Text>
        <Text style={styles.status}>{RUN_STATUS_LABELS[card.status]}</Text>
      </View>
      <Text style={styles.request} numberOfLines={3}>
        {card.request}
      </Text>
      <View style={styles.row}>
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
      {card.runId && (waiting || cancellable) ? (
        <View style={styles.row}>
          {waiting ? (
            <Button
              theme={theme}
              label={act.isPending && act.variables === "approve" ? "Démarrage…" : "Lancer l'implémentation"}
              disabled={act.isPending}
              onPress={() => act.mutate("approve")}
            />
          ) : null}
          <Button theme={theme} tone="danger" label="Annuler" disabled={act.isPending} onPress={() => act.mutate("cancel")} />
        </View>
      ) : null}
      {waiting && card.origin === "composer" ? (
        <Text style={styles.muted}>Pour changer le plan, réponds au planificateur : son nouveau plan remplacera celui-ci.</Text>
      ) : null}
    </View>
  );
}
