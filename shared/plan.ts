import { z } from "zod";
import { parseAgentJson, type ParseResult } from "./json";

export const PlanTaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  files: z.array(z.string().min(1)).min(1),
  instructions: z.string().min(1),
  verify: z.string().min(1),
  dependsOn: z.array(z.string()).default([]),
  /** What the reviewer must observe once this task is done; each one it does not see blocks the task. */
  acceptance: z.array(z.string()).default([]),
});
export type PlanTask = z.infer<typeof PlanTaskSchema>;

export const PlanSchema = z.object({
  goal: z.string().min(1),
  decisions: z.array(z.string()).default([]),
  tasks: z.array(PlanTaskSchema).min(1),
  acceptance: z.array(z.string()).default([]),
  outOfScope: z.array(z.string()).default([]),
});
export type Plan = z.infer<typeof PlanSchema>;

/**
 * The criteria a task's reviewer judges. A planner that gave the task none, in a plan of one task, meant the
 * plan's: they are all that task's. Otherwise a task without its own has none, and the plan's stay context.
 */
export function taskAcceptance(plan: Plan, task: PlanTask): string[] {
  if (task.acceptance.length > 0) return task.acceptance;
  return plan.tasks.length === 1 ? plan.acceptance : [];
}

/** Parses the planner's answer and checks that its tasks form a schedulable graph. */
export function parsePlan(text: string): ParseResult<Plan> {
  const parsed = parseAgentJson(PlanSchema, text);
  if (!parsed.ok) return parsed;
  const graphError = findGraphError(parsed.value.tasks);
  return graphError ? { ok: false, error: graphError } : parsed;
}

/** Why a plan's tasks cannot be scheduled (duplicate ids, unknown or circular dependencies), or null. */
export function findGraphError(tasks: PlanTask[]): string | null {
  const ids = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id)) return `task id "${task.id}" appears twice`;
    ids.add(task.id);
  }
  for (const task of tasks) {
    const unknown = task.dependsOn.find((id) => !ids.has(id));
    if (unknown) return `task "${task.id}" depends on "${unknown}", which does not exist`;
    if (task.dependsOn.includes(task.id)) return `task "${task.id}" depends on itself`;
  }
  const cycle = findCycle(tasks);
  return cycle ? `circular dependencies: ${cycle.join(" → ")}` : null;
}

function findCycle(tasks: PlanTask[]): string[] | null {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const state = new Map<string, "visiting" | "done">();
  const path: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === "done") return null;
    if (state.get(id) === "visiting") return [...path.slice(path.indexOf(id)), id];
    state.set(id, "visiting");
    path.push(id);
    for (const dependency of byId.get(id)?.dependsOn ?? []) {
      const cycle = visit(dependency);
      if (cycle) return cycle;
    }
    path.pop();
    state.set(id, "done");
    return null;
  };
  for (const task of tasks) {
    const cycle = visit(task.id);
    if (cycle) return cycle;
  }
  return null;
}
