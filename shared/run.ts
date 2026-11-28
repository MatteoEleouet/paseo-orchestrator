import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { PlanSchema } from "./plan";
import { ProfileSchema } from "./settings";
import { VerdictSchema } from "./verdict";

export const RunStatusSchema = z.enum([
  "planning",
  "plan_ready",
  "running",
  "done",
  "failed",
  "cancelled",
  "interrupted",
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
  /** The task's live worktree workspace: null before it exists and once Neon archived it. */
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
  status: RunStatusSchema,
  /** Profiles frozen when the run started, so a plan approved later runs with the same roles. */
  roles: z.object({ planner: ProfileSchema, implementer: ProfileSchema, reviewer: ProfileSchema }),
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

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ["done", "failed", "cancelled", "interrupted"];

/** A run waits on the user when a task waits on a permission or the plan waits for approval. */
export function needsAttention(run: Run): boolean {
  return run.status === "plan_ready" || run.tasks.some((task) => task.waitingPermission);
}

export const startRun = defineRpc({
  name: "neon.run.start",
  input: z.object({
    workspaceId: z.string(),
    request: z.string().trim().min(1),
    planOnly: z.boolean().default(false),
    /** Profile ids that replace the configured roles for this run only. */
    roles: z.object({ planner: z.string(), implementer: z.string(), reviewer: z.string() }).partial().default({}),
  }),
  output: z.object({ runId: z.string() }),
});

export const approveRun = defineRpc({
  name: "neon.run.approve",
  input: z.object({ runId: z.string() }),
  output: z.object({ runId: z.string() }),
});

export const cancelRun = defineRpc({
  name: "neon.run.cancel",
  input: z.object({ runId: z.string() }),
  output: z.object({ runId: z.string() }),
});

/** Archives the workspaces a finished run left behind; its branches stay. */
export const cleanupRun = defineRpc({
  name: "neon.run.cleanup",
  input: z.object({ runId: z.string() }),
  output: z.object({ runId: z.string(), archived: z.number().int() }),
});

/** The team a run in this workspace would get: host settings plus the repository's team file. */
export const getTeam = defineRpc({
  name: "neon.team.get",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({
    profiles: z.array(ProfileSchema),
    roles: z.object({ planner: z.string(), implementer: z.string(), reviewer: z.string() }),
    repoConfigPath: z.string().nullable(),
  }),
});

/** Streams every run of the repository that owns the workspace, newest first. */
export const watchRuns = defineSubscription({
  name: "neon.runs.watch",
  input: z.object({ workspaceId: z.string() }),
  event: z.object({ runs: z.array(RunSchema) }),
});

/** Streams active runs and the ones finished in the last day, across the repositories the daemon has seen. */
export const watchRecentRuns = defineSubscription({
  name: "neon.runs.recent",
  input: z.object({}),
  event: z.object({ runs: z.array(RunSchema) }),
});

/** Compact run summary shown as a live card in the planner's timeline (kept well under 64 KiB). */
export const RunCardSchema = z.object({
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
export const RUN_CARD_KIND = "neon-run";
export const RUN_CARD_VERSION = 1;

export function toRunCard(run: Run): RunCard {
  return {
    request: run.request.slice(0, 500),
    status: run.status,
    roles: { planner: run.roles.planner.label, implementer: run.roles.implementer.label, reviewer: run.roles.reviewer.label },
    goal: run.plan?.goal.slice(0, 1_000) ?? null,
    tasks: run.tasks.map(({ id, title, status, round, waitingPermission }) => ({ id, title, status, round, waitingPermission })),
    integrationBranch: run.integration?.branch ?? null,
    error: run.error?.slice(0, 2_000) ?? null,
  };
}
