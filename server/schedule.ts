import type { TaskState } from "../shared/run";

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
