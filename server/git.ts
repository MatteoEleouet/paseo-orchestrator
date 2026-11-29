import { execCommand } from "@getpaseo/plugin/server";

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
  if (branch === "HEAD") throw new Error("L'orchestrateur a besoin d'une branche : le dépôt est en HEAD détaché.");
  return branch;
}

/** The orchestrator commits each task; checking the identity up front avoids failing after every review round. */
export async function requireIdentity(dir: string): Promise<void> {
  const [name, email] = await Promise.all([
    git(dir, ["config", "user.name"]).catch(() => ""),
    git(dir, ["config", "user.email"]).catch(() => ""),
  ]);
  if (!name || !email) {
    throw new Error("L'orchestrateur commite chaque tâche : configure git user.name et user.email pour ce dépôt.");
  }
}

export async function hasUncommittedChanges(dir: string): Promise<boolean> {
  return (await git(dir, ["status", "--porcelain"])) !== "";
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

/**
 * Commits the index as the reviewer saw it. Files written after the review (test caches, tool output)
 * stay out of the commit.
 */
export async function commitReviewed(dir: string, message: string): Promise<void> {
  await git(dir, ["commit", "-m", message], WRITE_TIMEOUT_MS);
}

/** Merges `branch` into the branch checked out in `dir`, leaving `dir` clean when the merge fails. */
export async function mergeBranch(dir: string, branch: string, message: string): Promise<void> {
  try {
    await git(dir, ["merge", "--no-ff", "-m", message, branch], WRITE_TIMEOUT_MS);
  } catch (error) {
    const conflicts = await git(dir, ["diff", "--name-only", "--diff-filter=U"]).catch(() => "");
    await git(dir, ["merge", "--abort"]).catch(() => undefined);
    throw new Error(
      conflicts
        ? `Conflit de fusion avec ${branch} sur : ${conflicts.split(/\r?\n/).join(", ")}`
        : `La fusion de ${branch} a échoué : ${errorMessage(error)}`,
    );
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
