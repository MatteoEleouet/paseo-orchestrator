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
export function fileKey(path: string): string {
  const plain = normalizeRepoPath(path);
  const wildcard = plain.search(/[*?]/);
  return wildcard === -1 ? plain.replace(/\/+$/, "") : plain.slice(0, plain.lastIndexOf("/", wildcard) + 1);
}

/** Same file, or one inside the other's folder; an empty key (a glob at the root) covers every path. */
export function overlaps(a: string, b: string): boolean {
  if (a === "" || b === "" || a === b) return true;
  const folder = (key: string) => (key.endsWith("/") ? key : `${key}/`);
  return a.startsWith(folder(b)) || b.startsWith(folder(a));
}

export function normalizeRepoPath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(\.?\/)+/, "")
    .replace(/\/{2,}/g, "/")
    .replace(/\/\.\//g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/** Iterative linear glob match (`*` and `?`) within one path segment (`/` excluded). */
function segmentMatches(segment: string, pattern: string): boolean {
  let s = 0;
  let p = 0;
  let star = -1;
  let match = 0;
  while (s < segment.length) {
    if (p < pattern.length && (pattern[p] === "?" || pattern[p] === segment[s])) {
      s += 1;
      p += 1;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p;
      match = s;
      p += 1;
    } else if (star !== -1) {
      p = star + 1;
      match += 1;
      s = match;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p += 1;
  return p === pattern.length;
}

/** Iterative DP over `/` path segments supporting multi-segment `**` without backtracking/ReDoS. */
function segmentsMatch(actualSegs: readonly string[], patSegs: readonly string[]): boolean {
  let dp = new Array<boolean>(actualSegs.length + 1).fill(false);
  dp[0] = true;
  for (const pat of patSegs) {
    const next = new Array<boolean>(actualSegs.length + 1).fill(false);
    if (pat === "**") {
      let seen = false;
      for (let i = 0; i <= actualSegs.length; i += 1) {
        if (dp[i]) seen = true;
        next[i] = seen;
      }
    } else {
      for (let i = 0; i < actualSegs.length; i += 1) {
        if (dp[i] && segmentMatches(actualSegs[i]!, pat)) next[i + 1] = true;
      }
    }
    dp = next;
  }
  return Boolean(dp[actualSegs.length]);
}

const UNIVERSAL_WILDCARDS = new Set(["", "*", "**", "**/*", "**/**"]);

/**
 * Matches an actual changed repo file against a declared task path or glob rule, using the same normalization
 * and literal-bracket semantics as `fileKey`. Natural-language sentences in `outOfScope` naturally return false.
 */
export function pathMatchesPattern(actualPath: string, pattern: string): boolean {
  const actual = normalizeRepoPath(actualPath);
  const pat = normalizeRepoPath(pattern);
  if (!actual || !pat) return false;
  if (!/[*?]/.test(pat)) return actual === pat || actual.startsWith(`${pat}/`);
  return segmentsMatch(actual.split("/"), pat.split("/"));
}

export interface ScopeCheckResult {
  outOfScope: Array<{ file: string; rule: string }>;
  undeclared: string[];
}

/** Checks staged file paths against `plan.outOfScope` and `task.files` before review. */
export function checkScope(
  changedFiles: readonly string[],
  allowedFiles: readonly string[],
  outOfScopeRules: readonly string[],
): ScopeCheckResult {
  const outOfScope: Array<{ file: string; rule: string }> = [];
  const undeclared: string[] = [];
  const concreteRules = outOfScopeRules.filter((rule) => !UNIVERSAL_WILDCARDS.has(normalizeRepoPath(rule)));
  for (const file of changedFiles) {
    const forbidden = concreteRules.find((rule) => pathMatchesPattern(file, rule));
    if (forbidden) {
      outOfScope.push({ file, rule: forbidden });
      continue;
    }
    if (allowedFiles.length > 0 && !allowedFiles.some((allowed) => pathMatchesPattern(file, allowed))) {
      undeclared.push(file);
    }
  }
  return { outOfScope, undeclared };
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
      tokens: 0,
      handoff: null,
      baseSha: null,
      replayedFiles: [],
      questions: 0,
    } satisfies Partial<TaskState>);
  }
  return retried;
}

const isBlockingFinding = (finding: Finding) => finding.severity === "blocking";
