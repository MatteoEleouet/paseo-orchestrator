import type { PluginTheme } from "@getpaseo/plugin";
import type { RunStatus, TaskStatus } from "../shared/run";

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  planning: "Neon conçoit le plan",
  plan_ready: "Plan prêt, à valider",
  running: "En cours",
  done: "Terminé",
  failed: "Échec",
  cancelled: "Annulé",
  interrupted: "Interrompu",
};

const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  pending: "En attente",
  implementing: "Implémentation",
  reviewing: "Relecture",
  fixing: "Correction",
  merging: "Fusion",
  done: "Fusionnée",
  failed: "Échec",
  blocked: "Bloquée",
  cancelled: "Annulée",
};

export function taskStatusLabel(task: { status: TaskStatus; round: number; waitingPermission: boolean }): string {
  if (task.waitingPermission) return "Attend une permission dans Paseo";
  if (task.status === "fixing") return `Correction, tour ${task.round}`;
  return TASK_STATUS_LABELS[task.status];
}

export function statusColor(theme: PluginTheme, status: RunStatus | TaskStatus, waitingPermission = false): string {
  if (waitingPermission) return theme.colors.statusWarning;
  switch (status) {
    case "done":
      return theme.colors.statusSuccess;
    case "failed":
      return theme.colors.statusDanger;
    case "plan_ready":
      return theme.colors.statusWarning;
    case "pending":
    case "blocked":
    case "cancelled":
    case "interrupted":
      return theme.colors.foregroundMuted;
    default:
      return theme.colors.accent;
  }
}
