import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { execCommand } from "@getpaseo/plugin/server";
import { errorMessage } from "../shared/format";
import { UserError } from "./text";

const MAX_BUFFER = 64 * 1024 * 1024;
/** Reads answer fast; commits and merges can run hooks. A hung hook or signing prompt must not hang a run. */
const READ_TIMEOUT_MS = 2 * 60_000;
const WRITE_TIMEOUT_MS = 5 * 60_000;

async function git(cwd: string, args: string[], timeout = READ_TIMEOUT_MS): Promise<string> {
  const { stdout } = await execCommand("git", args, { cwd, maxBuffer: MAX_BUFFER, timeout });
  return stdout.trim();
}

export function repoRoot(dir: string): Promise<string> {
  return git(dir, ["rev-parse", "--show-toplevel"]);
}

/** The directory shared by a repository and all its worktrees. */
export function commonDir(dir: string): Promise<string> {
  return git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
}

export async function currentBranch(dir: string): Promise<string> {
  const branch = await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch === "HEAD") throw new UserError((t) => t.detachedHead());
  return branch;
}

/** The orchestrator commits each task; checking the identity up front avoids failing after every review round. */
export async function requireIdentity(dir: string): Promise<void> {
  const [name, email] = await Promise.all([
    git(dir, ["config", "user.name"]).catch(() => ""),
    git(dir, ["config", "user.email"]).catch(() => ""),
  ]);
  if (!name || !email) {
    throw new UserError((t) => t.missingIdentity());
  }
}

export async function hasUncommittedChanges(dir: string): Promise<boolean> {
  return (await git(dir, ["status", "--porcelain"])) !== "";
}

/** Changes to tracked files, which an aborted merge might not give back. */
export async function hasTrackedChanges(dir: string): Promise<boolean> {
  return (await git(dir, ["status", "--porcelain", "--untracked-files=no"])) !== "";
}

/** Stages every change, new files included, and returns the staged stat and diff. */
export async function stagedChanges(dir: string): Promise<{ stat: string; diff: string }> {
  await git(dir, ["add", "-A"]);
  const [stat, diff] = await Promise.all([
    git(dir, ["diff", "--cached", "--stat"]),
    git(dir, ["diff", "--cached"]),
  ]);
  return { stat, diff };
}

/** What a reviewer is shown: the branch, its tip and the staged tree, and the git setup that will commit it. */
export interface ReviewedState {
  branch: string;
  head: string;
  tree: string;
  /** A fingerprint of the effective git configuration and hooks, which run when the task is committed. */
  setup: string;
}

export async function reviewedState(dir: string): Promise<ReviewedState> {
  const [branch, head, tree, setup] = await Promise.all([
    git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(dir, ["rev-parse", "HEAD"]),
    git(dir, ["write-tree"]),
    gitSetup(dir),
  ]);
  return { branch, head, tree, setup };
}

/**
 * The configuration (filters, hooks path…) and the hooks that commit and merge will run. A change to
 * them could slip unreviewed content into the commit, which no worktree restore would undo.
 */
async function gitSetup(dir: string): Promise<string> {
  const [config, hooksDir] = await Promise.all([
    git(dir, ["config", "--list", "--show-origin"]),
    git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"]),
  ]);
  const hash = createHash("sha256").update(config);
  let names: string[];
  try {
    names = (await readdir(hooksDir)).sort();
  } catch (error) {
    // No hooks folder means no hooks; any other failure must not read as "unchanged".
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    names = [];
  }
  // Every entry counts, whatever its kind: a hook can be a link, or a file made executable.
  for (const name of names) {
    const path = join(hooksDir, name);
    const entry = await lstat(path);
    hash.update(`\0${name}\0${entry.mode}\0`);
    if (entry.isSymbolicLink()) hash.update(await readlink(path));
    const target = await stat(path).catch(() => null);
    if (target?.isFile()) hash.update(`\0${target.mode}\0`).update(await readFile(path));
  }
  return hash.digest("hex");
}

/**
 * Puts the worktree back exactly as the reviewer was shown it. A reviewer allowed to run commands may
 * edit, stage or even commit, and none of that may reach the merge unreviewed. What cannot be undone
 * safely fails the task instead: a reviewer that left the branch, or changed git's configuration or hooks.
 */
export async function restoreReviewedState(dir: string, state: ReviewedState): Promise<void> {
  const branch = await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== state.branch) throw new UserError((t) => t.reviewerLeftBranch(state.branch, branch));
  if ((await gitSetup(dir)) !== state.setup) throw new UserError((t) => t.reviewerChangedGitSetup());
  await git(dir, ["reset", "--soft", state.head]);
  await git(dir, ["read-tree", state.tree]);
  await git(dir, ["checkout-index", "--all", "--force"]);
  // Everything the implementer made is staged, so an untracked file now can only come from the reviewer.
  await git(dir, ["clean", "-d", "--force", "--quiet"]);
}

/**
 * Commits the index as the reviewer saw it. Files written after the review (test caches, tool output)
 * stay out of the commit.
 */
export async function commitReviewed(dir: string, message: string): Promise<void> {
  await git(dir, ["commit", "-m", message], WRITE_TIMEOUT_MS);
}

/**
 * Merges `branch` into the branch checked out in `dir`. Returns the files in conflict, none when it merged.
 * A merge that does not go through leaves `dir` as it was.
 */
export async function mergeBranch(dir: string, branch: string, message: string): Promise<string[]> {
  try {
    await git(dir, ["merge", "--no-ff", "-m", message, branch], WRITE_TIMEOUT_MS);
    return [];
  } catch (error) {
    const conflicts = await unmergedFiles(dir).catch(() => []);
    await git(dir, ["merge", "--abort"]).catch(() => undefined);
    if (conflicts.length > 0) return conflicts;
    throw new UserError((t) => t.mergeFailed(branch, errorMessage(error)));
  }
}

/**
 * Replays a task's committed work on top of `onto`, which other tasks moved since the task branched off.
 * The task's branch then points at `onto`, with the task's changes staged and uncommitted, as before its
 * review. Returns the files left with conflict markers. On any other failure the branch is put back.
 */
export async function replayOnto(dir: string, onto: string): Promise<string[]> {
  const [head, forkPoint, patch] = await Promise.all([
    git(dir, ["rev-parse", "HEAD"]),
    git(dir, ["merge-base", "HEAD", onto]),
    git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "orchestrator-replay.patch"]),
  ]);
  try {
    // Everything since the fork point, in case the implementer committed on its own.
    await git(dir, ["diff", "--binary", `--output=${patch}`, forkPoint, head]);
    await git(dir, ["reset", "--hard", onto], WRITE_TIMEOUT_MS);
    try {
      await git(dir, ["apply", "--3way", patch], WRITE_TIMEOUT_MS);
      return [];
    } catch (error) {
      const conflicts = await unmergedFiles(dir);
      if (conflicts.length === 0) throw error;
      return conflicts;
    }
  } catch (error) {
    await git(dir, ["reset", "--hard", head]).catch(() => undefined);
    throw error;
  } finally {
    await rm(patch, { force: true });
  }
}

async function unmergedFiles(dir: string): Promise<string[]> {
  const files = await git(dir, ["diff", "--name-only", "--diff-filter=U"]);
  return files ? files.split(/\r?\n/) : [];
}

/** Files whose changes add a conflict marker line: a conflict left unresolved. */
export function filesWithConflictMarkers(diff: string): string[] {
  const files = new Set<string>();
  let file = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) file = line.slice(4).replace(/^b\//, "").trimEnd();
    else if (/^\+(<{7}|>{7})(\s|$)/.test(line)) files.add(file);
  }
  return [...files];
}

/** Pushes `branch` to the remote that `base` tracks, origin when it tracks none. */
export async function pushBranch(dir: string, branch: string, base: string): Promise<void> {
  const remote = (await git(dir, ["config", `branch.${base}.remote`]).catch(() => "")) || "origin";
  await git(dir, ["push", "--set-upstream", remote, branch], WRITE_TIMEOUT_MS);
}
