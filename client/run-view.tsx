import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Markdown, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useMemo } from "react";
import { Text, View } from "react-native";
import { approveRun, cancelRun, type Run, type TaskState } from "../shared/run";
import { Button, Chip, StatusDot } from "./kit";
import { RUN_STATUS_LABELS, statusColor, taskStatusLabel } from "./presentation";

export function RunView({ run, theme, compact }: { run: Run; theme: PluginTheme; compact: boolean }) {
  const approve = useRpc(approveRun);
  const cancel = useRpc(cancelRun);
  const toast = useToast();
  const act = useMutation({
    mutationFn: (action: "approve" | "cancel") => (action === "approve" ? approve : cancel)({ runId: run.id }),
    onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
  });
  const styles = useMemo(
    () => ({
      card: {
        gap: 10,
        padding: compact ? 12 : 16,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      wrap: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6 },
      status: { color: statusColor(theme, run.status), fontWeight: "600" as const },
      text: { color: theme.colors.foreground },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
      danger: { color: theme.colors.statusDanger, fontSize: 13 },
    }),
    [theme, compact, run.status],
  );
  const active = run.status === "planning" || run.status === "running";

  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <StatusDot color={statusColor(theme, run.status)} />
        <Text style={styles.status}>{RUN_STATUS_LABELS[run.status]}</Text>
        <Text style={[styles.muted, { marginLeft: "auto" }]}>{new Date(run.createdAt).toLocaleString("fr-FR")}</Text>
      </View>
      <Text style={styles.text} selectable>
        {run.request}
      </Text>
      <View style={styles.wrap}>
        <Chip theme={theme} label="Plan" value={run.roles.planner.label} />
        <Chip theme={theme} label="Code" value={run.roles.implementer.label} />
        <Chip theme={theme} label="Relecture" value={run.roles.reviewer.label} />
      </View>
      {run.notes.map((note) => (
        <Text key={note} style={styles.muted}>
          {note}
        </Text>
      ))}
      {run.plan ? <Markdown>{planMarkdown(run)}</Markdown> : null}
      {run.tasks.map((task) => (
        <TaskRow key={task.id} task={task} theme={theme} />
      ))}
      {run.integration ? (
        <Text style={styles.muted} selectable>
          Branche d'intégration : {run.integration.branch}. Ouvre l'espace « Neon · … » pour voir le diff.
        </Text>
      ) : null}
      {run.error ? <Text style={styles.danger}>{run.error}</Text> : null}
      {run.status === "plan_ready" || active ? (
        <View style={styles.wrap}>
          {run.status === "plan_ready" ? (
            <Button
              theme={theme}
              label="Lancer l'implémentation"
              disabled={act.isPending}
              onPress={() => act.mutate("approve")}
            />
          ) : null}
          <Button theme={theme} tone="danger" label="Annuler" disabled={act.isPending} onPress={() => act.mutate("cancel")} />
        </View>
      ) : null}
    </View>
  );
}

function TaskRow({ task, theme }: { task: TaskState; theme: PluginTheme }) {
  const findings = task.verdict?.verdict === "A_CORRIGER" ? task.verdict.findings : [];
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <StatusDot color={statusColor(theme, task.status, task.waitingPermission)} />
        <Text style={{ color: theme.colors.foreground, flexShrink: 1 }}>{task.title}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, marginLeft: "auto" }}>{taskStatusLabel(task)}</Text>
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginLeft: 16 }}>{task.files.join(", ")}</Text>
      {findings.map((finding, index) => (
        <Text key={index} style={{ color: theme.colors.statusWarning, fontSize: 12, marginLeft: 16 }}>
          [{finding.severity}] {finding.location} {finding.problem}
        </Text>
      ))}
      {task.error ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 12, marginLeft: 16 }}>{task.error}</Text>
      ) : null}
    </View>
  );
}

function planMarkdown(run: Run): string {
  const plan = run.plan;
  if (!plan) return "";
  const decisions = plan.decisions.map((decision) => `- ${decision}`).join("\n");
  return `**Objectif.** ${plan.goal}${decisions ? `\n\n**Décisions**\n\n${decisions}` : ""}`;
}
