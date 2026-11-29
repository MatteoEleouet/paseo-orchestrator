import type { TaskState } from "../shared/run";
import { isBlocking, type Finding } from "../shared/verdict";

const UNREACHABLE = new Set<TaskState["status"]>(["failed", "blocked", "cancelled"]);

/** Pending tasks whose dependencies have all merged. */
export function readyTasks(tasks: TaskState[]): TaskState[] {
  const done = new Set(tasks.filter((task) => task.status === "done").map((task) => task.id));
  return tasks.filter((task) => task.status === "pending" && task.dependsOn.every((id) => done.has(id)));
}

/** Pending tasks that can never start because a dependency failed, was blocked or was cancelled. */
export function blockedTasks(tasks: TaskState[]): TaskState[] {
  const unreachable = new Set(tasks.filter((task) => UNREACHABLE.has(task.status)).map((task) => task.id));
  return tasks.filter((task) => task.status === "pending" && task.dependsOn.some((id) => unreachable.has(id)));
}

/**
 * Puts the unfinished tasks of a stopped run back to pending for a new attempt, and returns them. A task
 * that ran keeps why it did not succeed, for the next implementer; one that never started has nothing to tell.
 * Each attempt gets a new number, so its branch never reuses one a failed attempt may have left behind.
 * Its old workspace id stays, for the engine to archive.
 */
export function retryTasks(tasks: TaskState[]): TaskState[] {
  const retried = tasks.filter((task) => task.status !== "done");
  for (const task of retried) {
    if (task.implementerAgentId !== null) {
      const findings = task.verdict && isBlocking(task.verdict) ? task.verdict.findings.filter(isBlockingFinding) : [];
      task.previousAttempt = { error: task.error, findings };
    }
    task.attempt += 1;
    Object.assign(task, {
      status: "pending",
      round: 0,
      waitingPermission: false,
      branch: null,
      implementerAgentId: null,
      reviewerAgentIds: [],
      verdict: null,
      error: null,
    } satisfies Partial<TaskState>);
  }
  return retried;
}

const isBlockingFinding = (finding: Finding) => finding.severity === "blocking";
