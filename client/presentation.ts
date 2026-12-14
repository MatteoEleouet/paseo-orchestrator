import type { PluginTheme } from "@getpaseo/plugin";
import type { Locale } from "../shared/locale";
import { needsAttention, TERMINAL_RUN_STATUSES, type Run, type RunStatus, type TaskStatus } from "../shared/run";
import { AUTO_PARALLEL, type Delivery, type Workflow } from "../shared/settings";
import { compactCount } from "../shared/usage";
import type { Translate } from "./i18n";

/** A token count to read at a glance, with the language's decimal mark: "1.2 M", « 1,2 M ». */
export function localCount(count: number, locale: Locale): string {
  const text = compactCount(count);
  return locale === "fr" ? text.replace(".", ",") : text;
}

/** Where a run goes in a list: the ones waiting on you, then the ones at work, then the finished ones. */
export function runRank(run: Run): number {
  if (needsAttention(run)) return 0;
  return TERMINAL_RUN_STATUSES.includes(run.status) ? 2 : 1;
}

/** "3/4 tasks merged" once a run has tasks; "Planning" while it plans; nothing for a run stopped before a plan. */
export function runProgress(t: Translate, run: Run): string | null {
  if (run.tasks.length > 0) {
    const merged = run.tasks.filter((task) => task.status === "done").length;
    return t("recent.merged", { merged, count: run.tasks.length });
  }
  return run.status === "planning" ? t("recent.planning") : null;
}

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

/** A built-in workflow's name and what it does, in the app's language; undefined for one the user saved. */
export function builtInWorkflowText(t: Translate, id: string): { name: string; hint: string } | undefined {
  switch (id) {
    case "plan-and-delegate":
      return { name: t("workflow.defaultName"), hint: t("workflow.defaultHint") };
    case "lead":
      return { name: t("workflow.leadName"), hint: t("workflow.leadPatternHint") };
    case "advisor":
      return { name: t("workflow.advisorName"), hint: t("workflow.advisorPatternHint") };
    default:
      return undefined;
  }
}

const DELIVERY_TEXT = {
  manual: { label: "workflow.deliveryManual", hint: "workflow.deliveryManualHint", chip: "workflow.chipDeliveryManual" },
  draft_pull_request: {
    label: "workflow.deliveryDraftPullRequest",
    hint: "workflow.deliveryDraftPullRequestHint",
    chip: "workflow.chipDeliveryDraftPullRequest",
  },
  pull_request: {
    label: "workflow.deliveryPullRequest",
    hint: "workflow.deliveryPullRequestHint",
    chip: "workflow.chipDeliveryPullRequest",
  },
  merge: { label: "workflow.deliveryMerge", hint: "workflow.deliveryMergeHint", chip: "workflow.chipDeliveryMerge" },
} as const satisfies Record<Delivery, Record<string, string>>;

export function deliveryLabel(t: Translate, delivery: Delivery): string {
  return t(DELIVERY_TEXT[delivery].label);
}

export function deliveryHint(t: Translate, delivery: Delivery): string {
  return t(DELIVERY_TEXT[delivery].hint);
}

/** The workflow at a glance, as the composer's button reads: "Plan → Code → Review → PR". */
export function workflowSteps(t: Translate, workflow: Workflow): string {
  // The other ways of working read as their name, with their review when it is on.
  const reviewed = workflow.companionReview ? ` + ${t("workflow.withReview")}` : "";
  if (workflow.pattern === "advisor") return t("workflow.stepAdvisor") + reviewed;
  if (workflow.pattern === "lead") return t("workflow.stepLead") + reviewed;
  const steps = [
    t(workflow.autoStart ? "workflow.stepPlanDirect" : "workflow.stepPlan"),
    ...(workflow.planReview ? [t("workflow.stepPlanReview")] : []),
    t("workflow.stepCode"),
    ...(workflow.review ? [t(workflow.freshReviewer ? "workflow.stepFreshReview" : "workflow.stepReview")] : []),
    ...(workflow.finalReview ? [t("workflow.stepFinalReview")] : []),
  ];
  if (workflow.delivery === "pull_request") steps.push(t("workflow.stepPullRequest"));
  if (workflow.delivery === "draft_pull_request") steps.push(t("workflow.stepDraftPullRequest"));
  if (workflow.delivery === "merge") steps.push(t("workflow.stepMerge"));
  return steps.join(" → ");
}

/** What each step of a run does, beside the model of its role, as the run card shows it. */
export function workflowChips(
  t: Translate,
  workflow: Workflow,
  parallelism?: { count: number },
): Record<"planner" | "implementer" | "reviewer" | "delivery", string> {
  const fixes = workflow.fixRounds === 0 ? t("workflow.chipNoFix") : t("workflow.chipFixRounds", { count: workflow.fixRounds });
  return {
    planner: [t(workflow.autoStart ? "workflow.chipPlanDirect" : "workflow.chipPlanApproval"), ...(workflow.planReview ? [t("workflow.chipPlanReviewed")] : [])].join(" · "),
    implementer: [
      parallelism
        ? t("workflow.chipParallel", { count: parallelism.count })
        : workflow.parallel === AUTO_PARALLEL
          ? t("workflow.chipParallelAuto")
          : t("workflow.chipParallel", { count: workflow.parallel }),
      ...(workflow.runVerifyCommand ? [t("workflow.chipVerify")] : []),
      ...(workflow.escalate ? [t("workflow.chipEscalate")] : []),
    ].join(" · "),
    reviewer: !workflow.review
      ? t("workflow.chipNoReview")
      : workflow.reviewBy === "planner"
        ? `${t("workflow.chipPlannerReviews")} · ${fixes}`
        : `${t(workflow.freshReviewer ? "workflow.chipFreshReviewer" : "workflow.chipSameReviewer")} · ${fixes}`,
    delivery: [...(workflow.finalReview ? [t("workflow.chipFinalReview")] : []), t(DELIVERY_TEXT[workflow.delivery].chip)].join(" · "),
  };
}
