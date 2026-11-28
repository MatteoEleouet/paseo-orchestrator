import { execCommand } from "@getpaseo/plugin/server";

const MAX_BUFFER = 64 * 1024 * 1024;

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execCommand("git", args, { cwd, maxBuffer: MAX_BUFFER });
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
  if (branch === "HEAD") throw new Error("Neon a besoin d'une branche : le dépôt est en HEAD détaché.");
  return branch;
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

export async function commitAll(dir: string, message: string): Promise<void> {
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "-m", message]);
}

export class MergeConflictError extends Error {}

/** Merges `branch` into the branch checked out in `dir`, aborting cleanly on conflict. */
export async function mergeBranch(dir: string, branch: string, message: string): Promise<void> {
  try {
    await git(dir, ["merge", "--no-ff", "-m", message, branch]);
  } catch (error) {
    await git(dir, ["merge", "--abort"]).catch(() => undefined);
    throw new MergeConflictError(`Conflit de fusion avec ${branch} : ${errorMessage(error)}`);
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
