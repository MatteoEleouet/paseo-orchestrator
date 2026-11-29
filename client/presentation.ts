import type { PluginTheme } from "@getpaseo/plugin";
import type { RunStatus, TaskStatus } from "../shared/run";
import type { Translate } from "./i18n";

export function taskStatusLabel(t: Translate, task: { status: TaskStatus; round: number; waitingPermission: boolean }): string {
  if (task.waitingPermission) return t("taskStatus.waitingPermission");
  if (task.status === "fixing") return t("taskStatus.fixingRound", { round: task.round });
  return t(`taskStatus.${task.status}`);
}

/** What an agent card shows; `null` is an agent the app no longer has, usually archived. */
export function agentBadge(
  theme: PluginTheme,
  t: Translate,
  agent: { status: string; attention: string | null } | null,
): { symbol: string; color: string; description: string } {
  if (!agent) return { symbol: "–", color: theme.colors.foregroundMuted, description: t("agent.archived") };
  if (agent.attention === "permission") {
    return { symbol: "?", color: theme.colors.statusWarning, description: t("agent.waitingPermission") };
  }
  if (agent.status === "error" || agent.attention === "error") {
    return { symbol: "!", color: theme.colors.statusDanger, description: t("agent.error") };
  }
  if (agent.status === "running" || agent.status === "initializing") {
    return { symbol: "●", color: theme.colors.accent, description: t("agent.running") };
  }
  if (agent.status === "closed") return { symbol: "–", color: theme.colors.foregroundMuted, description: t("agent.closed") };
  return { symbol: "✓", color: theme.colors.statusSuccess, description: t("agent.done") };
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
