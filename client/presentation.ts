import type { PluginTheme } from "@getpaseo/plugin";
import type { RunStatus, TaskStatus } from "../shared/run";

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  planning: "Le planificateur conçoit le plan",
  plan_ready: "Plan prêt, à valider",
  running: "En cours",
  done: "Terminé",
  failed: "Échec",
  cancelled: "Annulé",
  interrupted: "Interrompu",
  superseded: "Remplacé par un plan plus récent",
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

/** What an agent card shows; `null` is an agent the app no longer has, usually archived. */
export function agentBadge(
  theme: PluginTheme,
  agent: { status: string; attention: string | null } | null,
): { symbol: string; color: string; description: string } {
  if (!agent) return { symbol: "–", color: theme.colors.foregroundMuted, description: "archivé" };
  if (agent.attention === "permission") {
    return { symbol: "?", color: theme.colors.statusWarning, description: "attend une permission" };
  }
  if (agent.status === "error" || agent.attention === "error") {
    return { symbol: "!", color: theme.colors.statusDanger, description: "arrêté sur une erreur" };
  }
  if (agent.status === "running" || agent.status === "initializing") {
    return { symbol: "●", color: theme.colors.accent, description: "en cours" };
  }
  if (agent.status === "closed") return { symbol: "–", color: theme.colors.foregroundMuted, description: "fermé" };
  return { symbol: "✓", color: theme.colors.statusSuccess, description: "terminé" };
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
    case "superseded":
      return theme.colors.foregroundMuted;
    default:
      return theme.colors.accent;
  }
}
