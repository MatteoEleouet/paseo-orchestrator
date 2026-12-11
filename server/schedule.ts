import type { TaskState } from "../shared/run";
import { isBlocking, type Finding } from "../shared/verdict";

const UNREACHABLE = new Set<TaskState["status"]>(["failed", "blocked", "cancelled"]);

const IN_PROGRESS = new Set<TaskState["status"]>(["implementing", "verifying", "reviewing", "fixing", "resolving", "merging"]);

/**
 * Pending tasks whose dependencies have all merged, in plan order, leaving out any that shares a file with a
 * task in progress or with one listed before it. The planner is told never to let two parallel tasks touch the
 * same files; when it does, they run one after the other instead of conflicting at the merge.
 */
export function readyTasks(tasks: TaskState[]): TaskState[] {
  const done = new Set(tasks.filter((task) => task.status === "done").map((task) => task.id));
  const taken = tasks.filter((task) => IN_PROGRESS.has(task.status)).flatMap((task) => task.files.map(fileKey));
  const ready: TaskState[] = [];
  for (const task of tasks) {
    if (task.status !== "pending" || !task.dependsOn.every((id) => done.has(id))) continue;
    const files = task.files.map(fileKey);
    if (files.some((file) => taken.some((other) => overlaps(file, other)))) continue;
    ready.push(task);
    taken.push(...files);
  }
  return ready;
}

/**
 * A path as the plan wrote it, compared without case, a leading `./` or `/`, or backslashes. A glob keeps only
 * the folder before its first wildcard, which then covers everything under it. Only `*` and `?` are wildcards:
 * brackets name real folders, such as the Next.js route `app/[locale]/page.tsx`.
 */
function fileKey(path: string): string {
  const plain = path.replace(/\\/g, "/").replace(/^(\.?\/)+/, "").toLowerCase();
  const wildcard = plain.search(/[*?]/);
  return wildcard === -1 ? plain.replace(/\/+$/, "") : plain.slice(0, plain.lastIndexOf("/", wildcard) + 1);
}

/** Same file, or one inside the other's folder; an empty key (a glob at the root) covers every path. */
function overlaps(a: string, b: string): boolean {
  if (a === "" || b === "" || a === b) return true;
  const folder = (key: string) => (key.endsWith("/") ? key : `${key}/`);
  return a.startsWith(folder(b)) || b.startsWith(folder(a));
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
