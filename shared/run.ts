import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { LocaleSchema } from "./locale";
import { PlanSchema } from "./plan";
import { PerRoleSchema, ProfileSchema, RoleChoiceSchema, RoleProfileSchema, type Profile } from "./settings";
import { VerdictSchema } from "./verdict";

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
  "reviewing",
  "fixing",
  "merging",
  "done",
  "failed",
  "blocked",
  "cancelled",
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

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
});
export type TaskState = z.infer<typeof TaskStateSchema>;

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
  plannerAgentId: z.string().nullable(),
  plan: PlanSchema.nullable(),
  baseRef: z.string(),
  integration: z.object({ workspaceId: z.string(), branch: z.string(), directory: z.string() }).nullable(),
  tasks: z.array(TaskStateSchema),
  error: z.string().nullable(),
  notes: z.array(z.string()),
  /** When "Ranger" archived the run's leftover workspaces. */
  cleanedAt: z.string().nullable().default(null),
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

/** A run that stopped leaves no task in progress, and none waiting on a permission. */
export function stopUnfinishedTasks(run: Run): void {
  for (const task of run.tasks) {
    task.waitingPermission = false;
    if (!TERMINAL_TASK_STATUSES.includes(task.status)) task.status = "cancelled";
  }
}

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

/** Archives the workspaces a finished run left behind; its branches stay. */
export const cleanupRun = defineRpc({
  name: "orchestrator.run.cleanup",
  input: RunRefSchema,
  output: z.object({ runId: z.string(), archived: z.number().int() }),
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
  goal: z.string().nullable(),
  tasks: z.array(
    z.object({ id: z.string(), title: z.string(), status: TaskStatusSchema, round: z.number(), waitingPermission: z.boolean() }),
  ),
  integrationBranch: z.string().nullable(),
  error: z.string().nullable(),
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
    goal: run.plan?.goal.slice(0, 1_000) ?? null,
    tasks: run.tasks.map(({ id, title, status, round, waitingPermission }) => ({ id, title, status, round, waitingPermission })),
    integrationBranch: run.integration?.branch ?? null,
    error: run.error?.slice(0, 2_000) ?? null,
  };
}

/** A role as people read it: the profile, and its reasoning level when one is set. */
export function roleLabel(profile: Profile): string {
  return profile.thinking ? `${profile.label} · ${profile.thinking}` : profile.label;
}
