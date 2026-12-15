import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { LocaleSchema } from "./locale";
import { PlanSchema, type Plan } from "./plan";
import {
  AUTO_PARALLEL,
  effectiveParallel,
  MAX_TOKEN_BUDGET,
  PatternSchema,
  PerRoleSchema,
  ProfileSchema,
  RoleChoiceSchema,
  RoleFallbacksSchema,
  RoleProfileSchema,
  ScopeEnforcementSchema,
  WorkflowSchema,
  type Profile,
  type Workflow,
} from "./settings";
import { RunUsageSchema } from "./usage";
import { FindingSchema, VerdictSchema } from "./verdict";

export const RunStatusSchema = z.enum([
  "planning",
  "plan_ready",
  "running",
  "done",
  "failed",
  "cancelled",
  "interrupted",
  /** A plan the planner replaced with a newer one before anyone launched it. */
  "superseded",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const TaskStatusSchema = z.enum([
  "pending",
  "implementing",
  "verifying",
  "reviewing",
  "fixing",
  /** Other tasks merged first and changed the same lines: the implementer reconciles its work with theirs. */
  "resolving",
  "merging",
  "done",
  "failed",
  "blocked",
  "cancelled",
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

/** Structured summary left by a completed task for downstream `dependsOn` tasks. */
export const TaskHandoffSchema = z.object({
  files: z.array(z.string()).max(40),
  summary: z.string().max(1_000),
});
export type TaskHandoff = z.infer<typeof TaskHandoffSchema>;

export const TaskStateSchema = z.object({
  id: z.string(),
  title: z.string(),
  files: z.array(z.string()),
  dependsOn: z.array(z.string()),
  status: TaskStatusSchema,
  /** Correction rounds already sent to the implementer. */
  round: z.number().int(),
  waitingPermission: z.boolean(),
  /** The task's live worktree workspace: null before it exists and once the orchestrator archived it. */
  workspaceId: z.string().nullable(),
  branch: z.string().nullable(),
  implementerAgentId: z.string().nullable(),
  /** One fresh reviewer per review round, oldest first. */
  reviewerAgentIds: z.array(z.string()).default([]),
  verdict: VerdictSchema.nullable(),
  error: z.string().nullable(),
  /** 1 for the first try; a retry starts a new attempt on a new branch. */
  attempt: z.number().int().default(1),
  /** Why the last attempt did not succeed, told to the next implementer. */
  previousAttempt: z.object({ error: z.string().nullable(), findings: z.array(FindingSchema) }).nullable().default(null),
  /** Cumulative prompt + output tokens counted for this task across turns. */
  tokens: z.number().int().nonnegative().default(0),
  /** Completed task shift-change ledger (modified files + summary) passed to downstream `dependsOn` tasks. */
  handoff: TaskHandoffSchema.nullable().default(null),
  /** Commit SHA this task branched from on `integration.branch`, used to verify real post-branch commits on reload. */
  baseSha: z.string().nullable().default(null),
  /** Files that held conflict markers during `replayOnto`, persisted across reload so markers cannot slip into merge. */
  replayedFiles: z.array(z.string()).default([]),
  /** Questions this attempt's implementer asked the planner, with `ask_planner` or a `BLOCKED:` line. */
  questions: z.number().int().nonnegative().default(0),
});
export type TaskState = z.infer<typeof TaskStateSchema>;

/** A review of the whole run: the plan before any code, or the whole change at the end. */
export const CheckSchema = z.object({
  status: z.enum(["running", "passed", "revised", "fixed", "remaining", "failed"]),
  findings: z.array(FindingSchema).default([]),
});
export type Check = z.infer<typeof CheckSchema>;

/** A run's workflow as stored: runs saved before an option existed read it as off. */
const StoredWorkflowSchema = WorkflowSchema.extend({
  pattern: WorkflowSchema.shape.pattern.default("delegate"),
  escalate: z.boolean().default(false),
  reviewBy: z.enum(["reviewer", "planner"]).default("reviewer"),
  instructions: WorkflowSchema.shape.instructions.default({}),
  fallbacks: RoleFallbacksSchema.prefault({}),
  review: z.boolean().default(true),
  planReview: z.boolean().default(false),
  finalReview: z.boolean().default(false),
  companionReview: z.boolean().default(false),
  backgroundWorkers: z.boolean().default(false),
  runVerifyCommand: z.boolean().default(false),
  integrationVerifyCommand: z.string().max(1_000).default(""),
  scopeEnforcement: ScopeEnforcementSchema.default("off"),
  maxTaskTokens: z.number().int().min(0).max(MAX_TOKEN_BUDGET).default(0),
  maxRunTokens: z.number().int().min(0).max(MAX_TOKEN_BUDGET).default(0),
});

export const RunSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  /** Checkout the run branches from. */
  repoDir: z.string(),
  /** Git directory shared by the repository and its worktrees; keys the run history. */
  gitDir: z.string(),
  request: z.string(),
  planOnly: z.boolean(),
  /**
   * `orchestrator`: the plugin created the planner (slash command, panel). `composer`: the planner is an agent the
   * user started from the composer with orchestration turned on; its plans become runs, it is never archived.
   */
  origin: z.enum(["orchestrator", "composer"]).default("orchestrator"),
  /** The language of whoever started the run: its errors, notes and agent titles use it. */
  locale: LocaleSchema.default("en"),
  status: RunStatusSchema,
  /** Profiles frozen when the run started, so a plan approved later runs with the same roles. */
  roles: z.object({ planner: RoleProfileSchema, implementer: RoleProfileSchema, reviewer: RoleProfileSchema }),
  /** The step options, frozen with the roles; absent on runs started before the workflow had them. */
  workflow: StoredWorkflowSchema.optional(),
  plannerAgentId: z.string().nullable(),
  plan: PlanSchema.nullable(),
  baseRef: z.string(),
  integration: z
    .object({
      workspaceId: z.string(),
      branch: z.string(),
      directory: z.string(),
      /** The commit the branch started from: the final review judges everything after it. */
      base: z.string().optional(),
      /** The commit the run finished on, every task and the final review included: what delivery may ship. */
      reviewedTip: z.string().optional(),
    })
    .nullable(),
  /** The plan's review before any code, when the workflow asks for it. */
  planReview: CheckSchema.nullable().default(null),
  /** A commit hook rewrote reviewed work: only a final review that read the whole change lets it ship on its own. */
  hookRewrote: z.boolean().optional(),
  /** The whole change's review once every task merged, when the workflow asks for it. */
  finalReview: CheckSchema.nullable().default(null),
  /** Post-merge deterministic verification command result on the integration branch, when configured. */
  integrationVerify: CheckSchema.nullable().default(null),
  tasks: z.array(TaskStateSchema),
  error: z.string().nullable(),
  notes: z.array(z.string()),
  /** When "Ranger" archived the run's leftover workspaces. */
  cleanedAt: z.string().nullable().default(null),
  /** The pull request opened for the integration branch. */
  pullRequestUrl: z.string().nullable().default(null),
  /** When the integration branch was merged into the branch the run started from. */
  mergedAt: z.string().nullable().default(null),
  /** Where a pull request would push the integration branch, found when the run finished; null when there is no remote. */
  remote: z.string().nullable().optional(),
  /** Tokens each role's turns sent and how many the provider served from its cache, for providers whose counting is known. */
  usage: RunUsageSchema.default({}),
  /** Pauses dispatching new pending tasks while letting in-flight tasks finish and merge. */
  dispatchPaused: z.boolean().default(false),
  /** True when the plugin stopped mid-run so the next startup reconciles live workers/branches even from "interrupted". */
  needsReconciliation: z.boolean().default(false),
  /** Live steering constraints injected mid-run for all subsequently dispatched/retried/fixed tasks. */
  steering: z.array(z.string().max(1_000)).max(20).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Run = z.infer<typeof RunSchema>;

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ["done", "failed", "cancelled", "interrupted", "superseded"];

/** A run whose agents are at work: it can be cancelled, and the sidebar counts it. */
export function isActive(status: RunStatus): boolean {
  return status === "planning" || status === "running";
}

export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ["done", "failed", "blocked", "cancelled"];

/** Whether a run's team is worth showing: it works, or waits for the user to approve its plan. */
export function showsActivity(status: RunStatus): boolean {
  return isActive(status) || status === "plan_ready";
}

/**
 * The reviews a run holds to: the settings' own, and those its plan asks for (a review of the plan, or of the whole
 * change) while reviews are on.
 */
export function runReviews(
  workflow: Pick<Workflow, "review" | "planReview" | "finalReview"> | null | undefined,
  plan: Pick<Plan, "reviewPlan" | "finalReview"> | null | undefined,
): { planReview: boolean; finalReview: boolean } {
  const review = workflow?.review === true;
  return {
    planReview: workflow?.planReview === true || (review && plan?.reviewPlan === true),
    finalReview: workflow?.finalReview === true || (review && plan?.finalReview === true),
  };
}

/** A run that stopped leaves no task in progress, and none waiting on a permission. */
export function stopUnfinishedTasks(run: Run): void {
  for (const task of run.tasks) {
    task.waitingPermission = false;
    if (!TERMINAL_TASK_STATUSES.includes(task.status)) task.status = "cancelled";
  }
}

/**
 * A stopped run whose implementation began can try its unfinished tasks again. A plan cancelled before
 * it started has nothing to retry: it is approved, not retried.
 */
export function canRetry(
  run: Pick<RunCard, "status" | "tasks" | "integrationBranch" | "checks"> & { workflow?: RunCard["workflow"] },
): boolean {
  if (run.tasks.length === 0) return false;
  // Every task merged, but the integration verification or final review stopped before it cleared the change: it can run again.
  if (run.tasks.every((task) => task.status === "done")) {
    const final = run.checks?.final;
    const integration = run.checks?.integration;
    const stopped = run.status === "failed" || run.status === "cancelled" || run.status === "interrupted";
    const finalBlocked =
      (final !== undefined && final !== "passed" && final !== "fixed") ||
      (Boolean(run.workflow?.finalReview) && final !== "passed" && final !== "fixed");
    const integrationBlocked =
      (integration !== undefined && integration !== "passed" && integration !== "fixed") ||
      (Boolean(run.workflow?.integrationVerifyCommand?.trim()) && integration !== "passed" && integration !== "fixed");
    return stopped && run.integrationBranch !== null && (finalBlocked || integrationBlocked);
  }
  // A cancelled run whose agents are still stopping has tasks in progress: it is not stopped yet.
  if (run.tasks.some((task) => IN_PROGRESS.includes(task.status))) return false;
  if (run.status === "failed" || run.status === "interrupted") return true;
  return run.status === "cancelled" && run.integrationBranch !== null;
}

/** A run whose tasks all merged can ship: a pull request, or a merge into the branch it started from. */
export function canShip(run: Pick<RunCard, "status" | "integrationBranch">): boolean {
  return run.status === "done" && run.integrationBranch !== null;
}

const IN_PROGRESS: readonly TaskStatus[] = ["implementing", "verifying", "reviewing", "fixing", "resolving", "merging"];

/** A run waits on the user when a task waits on a permission or the plan waits for approval. */
export function needsAttention(run: Run): boolean {
  return run.status === "plan_ready" || run.tasks.some((task) => task.waitingPermission);
}

export const startRun = defineRpc({
  name: "orchestrator.run.start",
  input: z.object({
    workspaceId: z.string(),
    request: z.string().trim().min(1),
    planOnly: z.boolean().default(false),
    /** Profiles and reasoning levels that replace the configured roles for this run only. */
    roles: z
      .object({ planner: RoleChoiceSchema, implementer: RoleChoiceSchema, reviewer: RoleChoiceSchema })
      .partial()
      .default({}),
    locale: LocaleSchema.default("en"),
  }),
  output: z.object({ runId: z.string() }),
});

/** Names a run; its workspace lets the daemon load the repository's history after a restart. */
const RunRefSchema = z.object({ runId: z.string(), workspaceId: z.string().optional(), locale: LocaleSchema.default("en") });

export const approveRun = defineRpc({
  name: "orchestrator.run.approve",
  input: RunRefSchema,
  output: z.object({ runId: z.string() }),
});

export const cancelRun = defineRpc({
  name: "orchestrator.run.cancel",
  input: RunRefSchema,
  output: z.object({ runId: z.string() }),
});

/** Starts the unfinished tasks of a stopped run again, each on a new branch from the integration branch. */
export const retryRun = defineRpc({
  name: "orchestrator.run.retry",
  input: RunRefSchema,
  output: z.object({ runId: z.string() }),
});

/** Pushes the integration branch and opens a pull request into the branch the run started from. */
export const openPullRequest = defineRpc({
  name: "orchestrator.run.pull_request",
  input: RunRefSchema,
  output: z.object({ runId: z.string(), url: z.string() }),
});

/** Merges the integration branch into the branch the run started from, in the run's checkout. */
export const mergeRun = defineRpc({
  name: "orchestrator.run.merge",
  input: RunRefSchema,
  output: z.object({ runId: z.string() }),
});

/** Archives the workspaces a finished run left behind; its branches stay. */
export const cleanupRun = defineRpc({
  name: "orchestrator.run.cleanup",
  input: RunRefSchema,
  output: z.object({ runId: z.string(), archived: z.number().int() }),
});

/** Pauses dispatching new pending tasks on an active run without stopping in-flight tasks. */
export const pauseRunDispatch = defineRpc({
  name: "orchestrator.run.pause",
  input: RunRefSchema,
  output: z.object({ runId: z.string() }),
});

/** Resumes dispatching pending tasks on a paused run. */
export const resumeRunDispatch = defineRpc({
  name: "orchestrator.run.resume",
  input: RunRefSchema,
  output: z.object({ runId: z.string() }),
});

/** Injects a live steering instruction for upcoming/retried tasks (or updates a single pending task). */
export const steerRun = defineRpc({
  name: "orchestrator.run.steer",
  input: RunRefSchema.extend({
    instruction: z.string().trim().min(1).max(1_000),
    taskId: z.string().trim().min(1).optional(),
  }),
  output: z.object({ runId: z.string() }),
});

/** The team a run in this workspace would get: host settings plus the repository's team file. */
export const getTeam = defineRpc({
  name: "orchestrator.team.get",
  input: z.object({ workspaceId: z.string(), locale: LocaleSchema.default("en") }),
  output: z.object({
    profiles: z.array(ProfileSchema),
    roles: z.object({ planner: z.string(), implementer: z.string(), reviewer: z.string() }),
    thinking: PerRoleSchema,
    modes: PerRoleSchema,
    repoConfigPath: z.string().nullable(),
  }),
});

/**
 * Applies the team the composer's controls now hold on a planner agent to its plan waiting for
 * approval, so the card shows the team that will run.
 */
export const syncComposerTeam = defineRpc({
  name: "orchestrator.team.sync",
  input: z.object({ agentId: z.string(), locale: LocaleSchema.default("en") }),
  output: z.object({ runId: z.string().nullable() }),
});

/**
 * Switches a started conversation to another way of working. The composer knows no agent id: it marks its agent
 * with `nonce` in metadata first, and the daemon finds it by that mark, then reloads it with the new pattern's
 * instructions and tools.
 */
export const switchPattern = defineRpc({
  name: "orchestrator.pattern.switch",
  input: z.object({ nonce: z.string().min(8), pattern: PatternSchema, locale: LocaleSchema.default("en") }),
  output: z.object({ agentId: z.string() }),
});

/**
 * Opens a new conversation beside a started one, with a model of another provider and the same workflow: Paseo keeps
 * a started conversation on its provider. Found by the same mark as a switch.
 */
export const forkConversation = defineRpc({
  name: "orchestrator.conversation.fork",
  input: z.object({
    nonce: z.string().min(8),
    provider: z.string().min(1),
    model: z.string().min(1),
    thinking: z.string().nullable(),
    locale: LocaleSchema.default("en"),
  }),
  output: z.object({ agentId: z.string(), title: z.string() }),
});

/** Streams every run of the repository that owns the workspace, newest first. */
export const watchRuns = defineSubscription({
  name: "orchestrator.runs.watch",
  input: z.object({ workspaceId: z.string() }),
  event: z.object({ runs: z.array(RunSchema) }),
});

/** Streams active runs and the ones finished in the last day, across the repositories the daemon has seen. */
export const watchRecentRuns = defineSubscription({
  name: "orchestrator.runs.recent",
  input: z.object({}),
  event: z.object({ runs: z.array(RunSchema) }),
});

/** Compact run summary shown as a live card in the planner's timeline (kept well under 64 KiB). */
export const RunCardSchema = z.object({
  /** Absent on cards written before the card had actions. */
  runId: z.string().optional(),
  workspaceId: z.string().optional(),
  origin: z.enum(["orchestrator", "composer"]).optional(),
  request: z.string(),
  status: RunStatusSchema,
  roles: z.object({ planner: z.string(), implementer: z.string(), reviewer: z.string() }),
  /** Absent on cards written before runs had a workflow. */
  workflow: StoredWorkflowSchema.optional(),
  goal: z.string().nullable(),
  tasks: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: TaskStatusSchema,
      round: z.number(),
      waitingPermission: z.boolean(),
      error: z.string().nullable().optional(),
      tokens: z.number().int().nonnegative().optional(),
    }),
  ),
  integrationBranch: z.string().nullable(),
  /** Absent on cards written before runs could ship. */
  baseRef: z.string().optional(),
  pullRequestUrl: z.string().nullable().optional(),
  mergedAt: z.string().nullable().optional(),
  /** Null when the repository has no remote to open a pull request from; absent when unknown. */
  remote: z.string().nullable().optional(),
  error: z.string().nullable(),
  /** What the run tells its user, such as a plan held back or a delivery that failed; absent on older cards. */
  notes: z.array(z.string()).optional(),
  /** Where the plan's review, post-merge integration verification, and the final review stand; absent when none ran. */
  checks: z
    .object({
      plan: CheckSchema.shape.status.optional(),
      integration: CheckSchema.shape.status.optional(),
      final: CheckSchema.shape.status.optional(),
    })
    .optional(),
  /** Per-role token and cache counters when known. */
  usage: RunUsageSchema.optional(),
  /** True while task dispatching is paused for this run. */
  dispatchPaused: z.boolean().optional(),
  /** Count of live steering instructions active on this run. */
  steeringCount: z.number().int().nonnegative().optional(),
  /** How many tasks run at once, as the plan asked under the user's ceiling, and the planner's reason. */
  parallelism: z.object({ count: z.number().int().positive(), reason: z.string().optional() }).optional(),
});
export type RunCard = z.infer<typeof RunCardSchema>;
export const RUN_CARD_KIND = "orchestrator-run";
export const RUN_CARD_VERSION = 1;

export function toRunCard(run: Run): RunCard {
  return {
    runId: run.id,
    workspaceId: run.workspaceId,
    origin: run.origin,
    request: run.request.slice(0, 500),
    status: run.status,
    roles: {
      planner: roleLabel(run.roles.planner),
      implementer: roleLabel(run.roles.implementer),
      reviewer: roleLabel(run.roles.reviewer),
    },
    workflow: run.workflow,
    goal: run.plan?.goal.slice(0, 1_000) ?? null,
    tasks: run.tasks.map(({ id, title, status, round, waitingPermission, error, tokens }) => ({
      id,
      title,
      status,
      round,
      waitingPermission,
      error: error ? error.slice(0, 300) : null,
      ...(tokens > 0 ? { tokens } : {}),
    })),
    integrationBranch: run.integration?.branch ?? null,
    baseRef: run.baseRef,
    pullRequestUrl: run.pullRequestUrl,
    mergedAt: run.mergedAt,
    remote: run.remote,
    error: run.error?.slice(0, 2_000) ?? null,
    notes: run.notes.slice(-5).map((note) => note.slice(0, 500)),
    checks: { plan: run.planReview?.status, integration: run.integrationVerify?.status, final: run.finalReview?.status },
    usage: Object.keys(run.usage).length > 0 ? run.usage : undefined,
    ...(run.status === "running" && run.dispatchPaused ? { dispatchPaused: true } : {}),
    ...(run.steering.length > 0 ? { steeringCount: run.steering.length } : {}),
    ...(run.plan ? { parallelism: runParallelism(run) } : {}),
  };
}

/** How many tasks of a planned run go at once, and why, for the run's card and view. */
export function runParallelism(run: Run): { count: number; reason?: string } | undefined {
  if (!run.plan) return undefined;
  const count = effectiveParallel(run.workflow?.parallel ?? AUTO_PARALLEL, run.plan.parallelism);
  const reason = run.plan.parallelismReason?.trim().slice(0, 300);
  return reason ? { count, reason } : { count };
}

/**
 * Metadata key on a planner agent: what its latest run is doing right now, so its composer shows the team at work
 * without opening the panel, and without a subscription of its own.
 */
export const LIVE_RUN_KEY = "orchestrator.liveRun";

export const LiveRunSchema = z.object({
  runId: z.string(),
  workspaceId: z.string(),
  plannerAgentId: z.string().optional(),
  status: RunStatusSchema,
  /** Tasks whose implementer is coding, fixing or resolving a conflict. */
  working: z.number().int().nonnegative(),
  reviewing: z.number().int().nonnegative(),
  merging: z.number().int().nonnegative(),
  /** Workers stopped on a permission request someone has to answer in Paseo. */
  waiting: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type LiveRun = z.infer<typeof LiveRunSchema>;

export function liveRunOf(run: Run): LiveRun {
  const count = (statuses: readonly TaskStatus[]) => run.tasks.filter((task) => statuses.includes(task.status)).length;
  return {
    runId: run.id,
    workspaceId: run.workspaceId,
    ...(run.plannerAgentId ? { plannerAgentId: run.plannerAgentId } : {}),
    status: run.status,
    working: count(["implementing", "verifying", "fixing", "resolving"]),
    reviewing: count(["reviewing"]),
    merging: count(["merging"]),
    waiting: run.tasks.filter((task) => task.waitingPermission).length,
    done: count(["done"]),
    total: run.tasks.length,
  };
}

/** A role as people read it: the profile, and its reasoning level when one is set. */
export function roleLabel(profile: Profile): string {
  return profile.thinking ? `${profile.label} · ${profile.thinking}` : profile.label;
}
