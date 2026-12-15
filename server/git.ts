import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execCommand } from "@getpaseo/plugin/server";
import { errorMessage } from "../shared/format";
import { UserError } from "./text";

const MAX_BUFFER = 64 * 1024 * 1024;
/** Reads answer fast; commits and merges can run hooks. A hung hook or signing prompt must not hang a run. */
const READ_TIMEOUT_MS = 2 * 60_000;
const WRITE_TIMEOUT_MS = 5 * 60_000;
/** A fetch only freshens the base: a slow or unreachable remote must not hold a run for long. */
const FETCH_TIMEOUT_MS = 60_000;

/**
 * Git never waits for someone to type: no credential or terminal prompt, and reads take no optional lock, so
 * they do not compete with the user's own git for the index.
 */
const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_OPTIONAL_LOCKS: "0" };

async function gitRaw(cwd: string, args: string[], timeout = READ_TIMEOUT_MS, env: Record<string, string> = {}): Promise<string> {
  // Paths as they are, not quoted with octal escapes, so a non-ASCII file name reads back as a path.
  const { stdout } = await execCommand("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    maxBuffer: MAX_BUFFER,
    timeout,
    env: { ...process.env, ...GIT_ENV, ...env },
  });
  return stdout;
}

async function git(cwd: string, args: string[], timeout = READ_TIMEOUT_MS, env: Record<string, string> = {}): Promise<string> {
  return (await gitRaw(cwd, args, timeout, env)).trim();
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

/**
 * A plain patch whatever the user's git configuration: no external diff or textconv, no colour, the
 * usual a/ b/ prefixes. `git apply` and the conflict check read it.
 */
// Binary files show as one line naming them, not as raw bytes that would flood a review.
const PLAIN_DIFF = ["--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/"];

/** The commit a task's work starts from: everything after it, committed or not, is the task's. */
export function headOf(dir: string): Promise<string> {
  return git(dir, ["rev-parse", "HEAD"]);
}

/** Matches `MAX_DIFF_CHARS` in prompts.ts without introducing a circular import. */
const DEFAULT_DIFF_BUDGET = 120_000;

const NOISY_LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "go.sum",
  "cargo.lock",
  "poetry.lock",
  "pdm.lock",
  "uv.lock",
  "pipfile.lock",
  "gemfile.lock",
  "composer.lock",
  "flake.lock",
  "mix.lock",
  "pubspec.lock",
  "packages.lock.json",
  "paket.lock",
  "gradle.lockfile",
]);

const NOISY_GENERATED_SUFFIXES = [
  ".min.js",
  ".min.mjs",
  ".min.cjs",
  ".min.css",
  ".map",
  ".snap",
  ".pb.go",
  "_pb.ts",
  "_pb.js",
  ".pb.ts",
  ".pb.js",
  ".generated.ts",
  ".generated.js",
  ".g.dart",
  ".freezed.dart",
];

/** Lockfiles and generated bundles/snapshots whose verbose diffs should not starve real source code reviews. */
export function isNoisyDiffPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").toLowerCase();
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  if (!base) return false;
  if (NOISY_LOCKFILE_NAMES.has(base)) return true;
  return NOISY_GENERATED_SUFFIXES.some((suffix) => base.endsWith(suffix));
}

export interface DiffBudgetOptions {
  maxChars?: number;
  alwaysInclude?: readonly string[];
}

interface NumstatEntry {
  path: string;
  binary: boolean;
  lines: number;
}

function parseNumstatEntries(raw: string): NumstatEntry[] {
  const entries: NumstatEntry[] = [];
  for (const token of raw.split("\0")) {
    if (!token) continue;
    const first = token.indexOf("\t");
    const second = first >= 0 ? token.indexOf("\t", first + 1) : -1;
    if (first < 0 || second < 0) continue;
    const added = token.slice(0, first);
    const deleted = token.slice(first + 1, second);
    const path = token.slice(second + 1);
    if (!path) continue;
    const binary = added === "-" && deleted === "-";
    const lines = binary ? 0 : (Number(added) || 0) + (Number(deleted) || 0);
    entries.push({ path, binary, lines });
  }
  return entries;
}

/**
 * Stages every change, new files included, and returns the stat, prioritized diff, and changed paths since `base`:
 * staged work and any commit an implementer made on its own, so none of it reaches the merge unreviewed.
 */
export async function stagedChanges(
  dir: string,
  base = "HEAD",
  options?: DiffBudgetOptions,
): Promise<{ stat: string; diff: string; files: string[] }> {
  await git(dir, ["add", "-A"]);
  const [stat, diff, rawFiles] = await Promise.all([
    git(dir, ["diff", "--cached", "--stat", ...PLAIN_DIFF, base]),
    readableDiff(dir, ["--cached", base], [], options),
    gitRaw(dir, ["diff", "--cached", "--name-only", "-z", "--no-renames", base]),
  ]);
  const files = rawFiles.split("\0").filter(Boolean);
  return { stat, diff, files };
}

/**
 * The stat and diff between two trees already written, such as the one a reviewer judged and the one it is
 * shown now. Nothing is staged: the second tree is exactly what will be committed.
 */
function safeLiteralPath(raw: string): string | null {
  const normalized = raw.trim().replace(/\\/g, "/");
  if (!normalized || normalized.includes("\0") || normalized.startsWith(":") || /^[\\/]|^[a-zA-Z]:/.test(normalized)) return null;
  if (normalized.split("/").includes("..")) return null;
  return `:(literal)${normalized}`;
}

export async function treeChanges(
  dir: string,
  from: string,
  to: string,
  paths?: readonly string[],
  options?: DiffBudgetOptions,
): Promise<{ stat: string; diff: string }> {
  let literalPaths: string[] = [];
  if (paths && paths.length > 0) {
    literalPaths = paths.map(safeLiteralPath).filter((p): p is string => p !== null);
    if (literalPaths.length === 0) return { stat: "", diff: "" };
  }
  const pathArgs = literalPaths.length > 0 ? ["--", ...literalPaths] : [];
  const [stat, diff] = await Promise.all([
    git(dir, ["diff", "--stat", ...PLAIN_DIFF, from, to, ...pathArgs]),
    readableDiff(dir, [from, to], literalPaths, options),
  ]);
  return { stat, diff };
}

/** Returns true if either revision's full blob for `entry.path` contains a NUL byte (real binary, not `-diff` text). */
async function isBlobBinary(dir: string, range: readonly string[], path: string): Promise<boolean> {
  const specs = range[0] === "--cached" ? [`:0:${path}`, `${range[1] ?? "HEAD"}:${path}`] : [`${range[0]}:${path}`, `${range[1]}:${path}`];
  for (const spec of specs) {
    const content = await gitRaw(dir, ["cat-file", "-p", spec]).catch(() => null);
    if (content !== null && content.includes("\0")) return true;
  }
  return false;
}

async function renderDiffEntries(
  dir: string,
  range: string[],
  paths: readonly string[],
  entries: readonly NumstatEntry[],
  excluded: readonly string[],
): Promise<string> {
  if (entries.length === 0) return "";
  if (paths.length === 0 && excluded.length > entries.length && entries.length <= 40) {
    return renderExplicitEntries(dir, range, entries);
  }
  const shownTextBinary: string[] = [];
  for (const entry of entries) {
    if (!entry.binary) continue;
    if (await isBlobBinary(dir, range, entry.path)) continue;
    const text = await git(dir, ["diff", "--text", "--no-renames", ...PLAIN_DIFF, ...range, "--", `:(top,literal)${entry.path}`]).catch(
      () => "\0",
    );
    if (!text.includes("\0")) shownTextBinary.push(entry.path);
  }
  const allExcluded = [...excluded, ...shownTextBinary].map((path) => `:(top,exclude,literal)${path}`);
  const rest =
    allExcluded.length > 0
      ? await git(dir, ["diff", ...PLAIN_DIFF, ...range, "--", ...(paths.length > 0 ? paths : [":(top)"]), ...allExcluded])
      : await git(dir, ["diff", ...PLAIN_DIFF, ...range, ...(paths.length > 0 ? ["--", ...paths] : [])]);
  const texts =
    shownTextBinary.length > 0
      ? await git(dir, ["diff", "--text", "--no-renames", ...PLAIN_DIFF, ...range, "--", ...shownTextBinary.map((path) => `:(top,literal)${path}`)])
      : "";
  return [rest, texts].filter(Boolean).join("\n");
}

async function renderExplicitEntries(dir: string, range: string[], entries: readonly NumstatEntry[]): Promise<string> {
  if (entries.length === 0) return "";
  const regular: string[] = [];
  const shownTextBinary: string[] = [];
  for (const entry of entries) {
    if (!entry.binary) {
      regular.push(entry.path);
      continue;
    }
    if (!(await isBlobBinary(dir, range, entry.path))) {
      const text = await git(dir, ["diff", "--text", "--no-renames", ...PLAIN_DIFF, ...range, "--", `:(top,literal)${entry.path}`]).catch(
        () => "\0",
      );
      if (!text.includes("\0")) {
        shownTextBinary.push(entry.path);
        continue;
      }
    }
    regular.push(entry.path);
  }
  const rest =
    regular.length > 0
      ? await git(dir, ["diff", ...PLAIN_DIFF, ...range, "--", ...regular.map((path) => `:(top,literal)${path}`)])
      : "";
  const texts =
    shownTextBinary.length > 0
      ? await git(dir, ["diff", "--text", "--no-renames", ...PLAIN_DIFF, ...range, "--", ...shownTextBinary.map((path) => `:(top,literal)${path}`)])
      : "";
  return [rest, texts].filter(Boolean).join("\n");
}

/**
 * The diff a reviewer reads. Primary source files are always rendered before lockfiles and generated files so
 * oversized lockfiles never starve the review budget. Real binary files show as one line; `.gitattributes` text
 * files marked binary show their lines so nothing merges unseen.
 */
async function readableDiff(
  dir: string,
  range: string[],
  paths: readonly string[] = [],
  options?: DiffBudgetOptions,
): Promise<string> {
  const pathArgs = paths.length > 0 ? ["--", ...paths] : [];
  const rawNumstat = await gitRaw(dir, ["diff", "--numstat", "-z", "--no-renames", ...PLAIN_DIFF, ...range, ...pathArgs]);
  const entries = parseNumstatEntries(rawNumstat);
  if (entries.length === 0) return "";

  const maxChars = options?.maxChars ?? DEFAULT_DIFF_BUDGET;
  const alwaysSet = new Set((options?.alwaysInclude ?? []).map((p) => p.replace(/\\/g, "/")));
  const primary = entries.filter((e) => !isNoisyDiffPath(e.path) || alwaysSet.has(e.path.replace(/\\/g, "/")));
  const noisy = entries.filter((e) => isNoisyDiffPath(e.path) && !alwaysSet.has(e.path.replace(/\\/g, "/")));

  const primaryDiff =
    noisy.length === 0
      ? await renderDiffEntries(dir, range, paths, primary, [])
      : await renderDiffEntries(
          dir,
          range,
          paths,
          primary,
          noisy.map((e) => e.path),
        );
  if (noisy.length === 0) return primaryDiff;

  const noisyLineSum = noisy.reduce((acc, e) => acc + e.lines, 0);
  const likelyTooBig = primaryDiff.length >= maxChars || noisyLineSum > Math.ceil(maxChars / 20);
  if (!likelyTooBig) {
    const noisyDiff = await renderExplicitEntries(dir, range, noisy);
    const combined = [primaryDiff, noisyDiff].filter(Boolean).join("\n");
    if (combined.length <= maxChars) return combined;
  }

  const note = `[Omitted generated/lockfile diffs to preserve review budget (still listed in stat): ${noisy.map((e) => e.path).join(", ")}]`;
  return primaryDiff ? `${primaryDiff}\n\n${note}` : note;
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
/**
 * The configuration keys that change what git runs or writes. Others change all the time for good reasons (an
 * upstream set by a push, an editor's bookkeeping) and must not read as a reviewer tampering with git.
 */
const EXECUTION_KEYS =
  /^(filter|diff|merge|include|includeif|commit|gpg|alias|remote|url|credential|http|rerere|trailer)\.|^core\.(hookspath|attributesfile|fsmonitor|sshcommand|askpass|worktree)=/i;
/** Written by tools on their own (the GitHub CLI's resolved remote): not a change to what git runs. */
const BOOKKEEPING_KEYS = /^remote\.[^=]+\.gh-resolved=/i;

async function gitSetup(dir: string): Promise<string> {
  const [config, hooksDir] = await Promise.all([
    git(dir, ["config", "--list", "--show-origin"]),
    git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"]),
  ]);
  const watched = config
    .split(/\r?\n/)
    .map((line) => line.slice(line.indexOf("\t") + 1))
    .filter((entry) => EXECUTION_KEYS.test(entry) && !BOOKKEEPING_KEYS.test(entry))
    .sort()
    .join("\n");
  const hash = createHash("sha256").update(watched);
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
export async function restoreReviewedState(
  dir: string,
  state: ReviewedState,
  actor: "reviewer" | "verification" = "reviewer",
): Promise<void> {
  const branch = await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== state.branch) {
    throw new UserError((t) =>
      actor === "verification" ? t.verificationLeftBranch(state.branch, branch) : t.reviewerLeftBranch(state.branch, branch),
    );
  }
  if ((await gitSetup(dir)) !== state.setup) {
    throw new UserError((t) => (actor === "verification" ? t.verificationChangedGitSetup() : t.reviewerChangedGitSetup()));
  }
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
  // An implementer that committed its work itself leaves nothing staged: the reviewed work is already in.
  const staged = await git(dir, ["diff", "--cached", "--quiet"]).then(
    () => false,
    () => true,
  );
  if (!staged) return;
  try {
    await git(dir, ["commit", "-m", message], WRITE_TIMEOUT_MS);
  } catch (error) {
    // Usually a commit hook of the repository (lint, tests, message rules) refusing the reviewed work.
    throw new UserError((t) => t.commitRefused(errorMessage(error).slice(0, 1_500)));
  }
}

/** The tree a revision holds, to check that what was committed is what was reviewed. */
export function treeOf(dir: string, revision = "HEAD"): Promise<string> {
  return git(dir, ["rev-parse", `${revision}^{tree}`]);
}

/**
 * Keeps what an attempt left uncommitted on its own branch before its worktree goes away, so a failed or
 * cancelled task's work can still be read. No hook runs: this is a record, not a delivery.
 */
export async function keepLeftovers(dir: string, branch: string, message: string): Promise<void> {
  await git(dir, ["add", "-A"]);
  const staged = await git(dir, ["diff", "--cached", "--quiet"]).then(
    () => false,
    () => true,
  );
  if (!staged) return;
  if (await onBranch(dir, branch)) {
    await git(dir, ["commit", "--no-verify", "-m", message], WRITE_TIMEOUT_MS);
    return;
  }
  // An agent that switched elsewhere must not get its work committed there: it is kept under a ref of its own,
  // `refs/orchestrator/leftovers/<branch>`, and no branch moves.
  const kept = await git(dir, ["stash", "create", message]);
  if (kept) await git(dir, ["update-ref", `refs/orchestrator/leftovers/${branch}`, kept]);
}

/**
 * Merges `branch` into the branch checked out in `dir`. Returns the files in conflict, none when it merged.
 * A merge that does not go through leaves `dir` as it was.
 */
export async function mergeBranch(dir: string, branch: string, message: string): Promise<string[]> {
  const before = await headOf(dir);
  try {
    await git(dir, ["merge", "--no-ff", "-m", message, branch], WRITE_TIMEOUT_MS);
    return [];
  } catch (error) {
    const merging = await git(dir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).then(
      () => true,
      () => false,
    );
    // A merge that went through before a slow post-merge hook timed out did merge: it is not done twice.
    if (!merging && (await headOf(dir).catch(() => before)) !== before) return [];
    const conflicts = await unmergedFiles(dir).catch(() => []);
    // Only this merge is aborted, never one someone else has in progress.
    if (merging) await git(dir, ["merge", "--abort"]).catch(() => undefined);
    if (conflicts.length > 0) return conflicts;
    throw new UserError((t) => t.mergeFailed(branch, errorMessage(error)));
  }
}

/**
 * What replaying a task left to do: conflict markers to resolve in `conflicts` (none when it applied
 * cleanly), or, when markers cannot show a conflict, the task to `redo` on the new base.
 */
export type Replay = { redo: false; conflicts: string[] } | { redo: true; files: string[] };

/** Discards any uncommitted or untracked leftovers in `dir` before retrying from its last commit. */
export async function discardUncommitted(dir: string): Promise<void> {
  await git(dir, ["reset", "--hard", "HEAD"], WRITE_TIMEOUT_MS);
  await git(dir, ["clean", "-fd", "--quiet"], WRITE_TIMEOUT_MS);
}

/**
 * Extracts every uncommitted/staged change made in `fromDir` since `fromBase` as a binary-safe patch and applies it
 * into `toDir` only if `git apply --check` succeeds cleanly. Never mutates `toDir` on conflict.
 */
export async function applyWorktreeChanges(
  fromDir: string,
  fromBase: string,
  toDir: string,
): Promise<{ applied: boolean; stat: string; diff: string; error?: string }> {
  const [baseTree, after] = await Promise.all([treeOf(fromDir, fromBase), workingTree(fromDir)]);
  if (after === baseTree) return { applied: true, stat: "", diff: "" };
  const [{ stat, diff }, folder] = await Promise.all([
    treeChanges(fromDir, baseTree, after),
    mkdtemp(join(tmpdir(), "orchestrator-apply-")),
  ]);
  const patch = join(folder, "changes.patch");
  try {
    await git(fromDir, ["diff", "--binary", ...PLAIN_DIFF, `--output=${patch}`, baseTree, after], WRITE_TIMEOUT_MS);
    try {
      await git(toDir, ["apply", "--check", patch], WRITE_TIMEOUT_MS);
    } catch (error) {
      return { applied: false, stat, diff, error: gitReason(error) };
    }
    await git(toDir, ["apply", patch], WRITE_TIMEOUT_MS);
    return { applied: true, stat, diff };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Replays a task's committed work on top of `onto`, which other tasks moved since the task branched off.
 * The task's branch then points at `onto`, with the task's changes staged and uncommitted, as before its
 * review. A conflict markers cannot show (a binary file, a file one side deleted) cannot be resolved in
 * place: the worktree is then left on `onto` alone, for the task to be redone on it. On any other
 * failure the branch is put back as it was.
 */
export async function replayOnto(dir: string, onto: string): Promise<Replay> {
  const [head, forkPoint, patch] = await Promise.all([
    git(dir, ["rev-parse", "HEAD"]),
    git(dir, ["merge-base", "HEAD", onto]),
    git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "orchestrator-replay.patch"]),
  ]);
  try {
    // Everything since the fork point, in case the implementer committed on its own.
    await git(dir, ["diff", "--binary", ...PLAIN_DIFF, `--output=${patch}`, forkPoint, head]);
    await git(dir, ["reset", "--hard", onto], WRITE_TIMEOUT_MS);
    let conflicts: string[] = [];
    try {
      await git(dir, ["apply", "--3way", patch], WRITE_TIMEOUT_MS);
    } catch {
      conflicts = await unmergedFiles(dir);
      // Nothing was merged at all: a file the task changed is gone on the other side.
      const unmarked = conflicts.length === 0 ? await changedFiles(dir, forkPoint, head) : await filesWithoutMarkers(dir, conflicts);
      if (unmarked.length > 0) {
        await git(dir, ["reset", "--hard", onto], WRITE_TIMEOUT_MS);
        return { redo: true, files: unmarked };
      }
    }
    return { redo: false, conflicts };
  } catch (error) {
    await git(dir, ["reset", "--hard", head]).catch(() => undefined);
    throw error;
  } finally {
    await rm(patch, { force: true });
  }
}

export function changedFiles(dir: string, from: string, to: string): Promise<string[]> {
  return git(dir, ["diff", "--name-only", "--no-renames", from, to]).then((files) => (files ? files.split(/\r?\n/) : []));
}

/** Conflicted files with no marker to resolve: binary, or deleted on one side. */
async function filesWithoutMarkers(dir: string, files: string[]): Promise<string[]> {
  const marked = await Promise.all(
    files.map((file) => readFile(join(dir, file), "utf8").then((content) => /^<{7,}(\s|$)/m.test(content), () => false)),
  );
  return files.filter((_, index) => !marked[index]);
}

async function unmergedFiles(dir: string): Promise<string[]> {
  const files = await git(dir, ["diff", "--name-only", "--diff-filter=U"]);
  return files ? files.split(/\r?\n/) : [];
}

/**
 * Files whose changes add a conflict marker line: a conflict left unresolved. Markers are seven characters
 * or more, as a `conflict-marker-size` attribute may make them.
 */
export function filesWithConflictMarkers(diff: string): string[] {
  const files = new Set<string>();
  let file = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) file = line.slice(4).replace(/^b\//, "").trimEnd();
    else if (/^\+(<{7,}|>{7,})(\s|$)/.test(line)) files.add(file);
  }
  return [...files];
}

/**
 * Stops a task whose implementer moved its worktree to another branch: what it reviewed would not be what
 * merges, since the orchestrator commits on the checked-out branch and merges the task's own.
 */
export async function requireBranch(dir: string, branch: string): Promise<void> {
  const current = await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (current !== branch) throw new UserError((t) => t.implementerLeftBranch(branch, current));
}

/**
 * Where a run should branch from: `base` itself, or the branch it tracks once fetched when the local branch
 * only lags behind it, so a run does not work on old code and end in a conflicting pull request. A local
 * branch with commits of its own stays the base. `lagged` says the remote one was taken; `fetchError`, why the
 * remote could not be read (the run then starts from the local branch).
 */
export async function freshestBase(
  dir: string,
  base: string,
): Promise<{ ref: string; lagged: boolean; fetchError: string | null; unpushed?: boolean; diverged?: boolean }> {
  const local = { ref: base, lagged: false, fetchError: null };
  const remote = await git(dir, ["config", `branch.${base}.remote`]).catch(() => "");
  const merge = await git(dir, ["config", `branch.${base}.merge`]).catch(() => "");
  // "." tracks a local branch; a branch tracking nothing has nothing to catch up with.
  if (!remote || remote === "." || !merge.startsWith("refs/heads/")) return local;
  // The ref git keeps for it, whatever the remote's fetch refspec: the fetch below writes it explicitly.
  const tracking = await git(dir, ["rev-parse", "--symbolic-full-name", `${base}@{upstream}`]).catch(() => "");
  if (!tracking.startsWith("refs/remotes/")) return local;
  const fetch = () =>
    // Never prompt: a fetch that needs credentials fails at once instead of waiting for someone to type them.
    execCommand("git", ["fetch", "--quiet", "--no-tags", remote, `+${merge}:${tracking}`], {
      cwd: dir,
      timeout: FETCH_TIMEOUT_MS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    });
  try {
    // Once more after a failure: Paseo's own background fetch may hold the ref's lock for a moment.
    await fetch().catch(fetch);
  } catch (error) {
    return { ...local, fetchError: gitReason(error) };
  }
  const [baseCommit, upstreamCommit] = await Promise.all([
    git(dir, ["rev-parse", "--verify", `${base}^{commit}`]),
    git(dir, ["rev-parse", "--verify", `${tracking}^{commit}`]).catch(() => ""),
  ]);
  const upstream = tracking.slice("refs/remotes/".length);
  if (!upstreamCommit || upstreamCommit === baseCommit) return local;
  const behind = await git(dir, ["merge-base", "--is-ancestor", baseCommit, upstreamCommit]).then(
    () => true,
    () => false,
  );
  if (behind) return { ref: upstream, lagged: true, fetchError: null };
  // The local base has commits of its own: they stay the base, and will be part of a pull request.
  const ahead = await git(dir, ["merge-base", "--is-ancestor", upstreamCommit, baseCommit]).then(
    () => false,
    () => true,
  );
  return { ...local, unpushed: true, diverged: ahead };
}

/** What git said went wrong: its first line on stderr, not the "Command failed" line of the error. */
function gitReason(error: unknown): string {
  const stderr = (error as { stderr?: unknown }).stderr;
  const lines = `${typeof stderr === "string" ? stderr : ""}\n${errorMessage(error)}`.split(/\r?\n/);
  const line = lines.map((entry) => entry.trim()).find((entry) => entry !== "" && !entry.startsWith("Command failed"));
  return (line ?? errorMessage(error)).slice(0, 200);
}

/** Moves the checked-out branch back to `commit`, keeping every change made since staged in the worktree. */
export async function uncommitSince(dir: string, branch: string, commit: string): Promise<void> {
  // Only the expected branch moves back: an agent that checked out another one must not see it rewound.
  if (!(await onBranch(dir, branch))) throw new UserError((t) => t.implementerLeftBranch(branch, "?"));
  await git(dir, ["reset", "--soft", commit], WRITE_TIMEOUT_MS);
}

/** Whether `dir` has `branch` checked out. */
async function onBranch(dir: string, branch: string): Promise<boolean> {
  return (await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")) === branch;
}

/**
 * The tree of what `dir` holds now, untracked files included and ignored ones left out, written through an index
 * of its own: the user's index, and so what they staged, is never touched.
 */
export async function workingTree(dir: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "orchestrator-index-"));
  const env = { GIT_INDEX_FILE: join(folder, "index") };
  try {
    // A repository without a commit yet starts from an empty index.
    await git(dir, ["read-tree", "HEAD"], READ_TIMEOUT_MS, env).catch(() => undefined);
    await git(dir, ["add", "-A"], WRITE_TIMEOUT_MS, env);
    return await git(dir, ["write-tree"], READ_TIMEOUT_MS, env);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Points `branch` at a commit holding what `dir` holds now (uncommitted and untracked work included, ignored files
 * left out) on top of HEAD, so a worktree branched off it starts from the checkout's real state. HEAD itself when
 * nothing is uncommitted. Neither the checkout, its index nor its branch moves.
 */
export async function snapshotBranch(dir: string, branch: string): Promise<string> {
  const [head, tree] = await Promise.all([headOf(dir), workingTree(dir)]);
  const commit =
    tree === (await treeOf(dir, head))
      ? head
      : await git(dir, ["commit-tree", tree, "-p", head, "-m", "orchestrator: checkout snapshot for a sidekick"], WRITE_TIMEOUT_MS);
  await git(dir, ["branch", "-f", branch, commit], WRITE_TIMEOUT_MS);
  return commit;
}

/** Deletes a local branch the plugin made for itself; one already gone is fine. */
export async function deleteBranch(dir: string, branch: string): Promise<void> {
  await git(dir, ["branch", "-D", branch], WRITE_TIMEOUT_MS).catch(() => undefined);
}

/** The commit a branch points to now. */
export function tipOf(dir: string, branch: string): Promise<string> {
  return git(dir, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
}

/** Where a remote points to. */
export function remoteUrl(dir: string, remote: string): Promise<string> {
  return git(dir, ["remote", "get-url", remote]);
}

/** Pushes `branch` to `remote` and makes it track it. */
export async function pushBranch(dir: string, branch: string, remote: string): Promise<void> {
  await git(dir, ["push", "--set-upstream", remote, branch], WRITE_TIMEOUT_MS);
}

/**
 * The remote a run's branch is pushed to: the one `base` tracks, otherwise origin, otherwise the only
 * remote. Null when the repository has none to push to.
 */
export async function remoteFor(dir: string, base: string): Promise<string | null> {
  const tracked = await git(dir, ["config", `branch.${base}.remote`]).catch(() => "");
  // "." tracks a local branch: nothing to push to.
  if (tracked && tracked !== ".") return tracked;
  const remotes = (await git(dir, ["remote"])).split(/\r?\n/).filter(Boolean);
  if (remotes.includes("origin")) return "origin";
  return remotes.length === 1 ? remotes[0] : null;
}

/**
 * True only when `branch` exists, holds at least one commit beyond `baseSha`, is an ancestor of `onto`,
 * AND is NOT itself on `onto`'s `--first-parent` chain (which guarantees it merged via a `--no-ff` side
 * branch rather than having been `git reset --hard onto` during conflict replay).
 */
export async function isBranchMerged(dir: string, branch: string, onto: string, baseSha: string): Promise<boolean> {
  if (!branch || !onto || !baseSha) return false;
  const branchRef = `refs/heads/${branch}`;
  const ontoRef = `refs/heads/${onto}`;
  const tip = await git(dir, ["rev-parse", "--verify", `${branchRef}^{commit}`]).catch(() => "");
  if (!tip) return false;
  const aheadCount = Number(await git(dir, ["rev-list", "--count", `${baseSha}..${branchRef}`]).catch(() => "0"));
  if (!Number.isFinite(aheadCount) || aheadCount <= 0) return false;
  const isAncestor = await git(dir, ["merge-base", "--is-ancestor", branchRef, ontoRef]).then(
    () => true,
    () => false,
  );
  if (!isAncestor) return false;
  const firstParents = await git(dir, ["rev-list", "--first-parent", `${baseSha}..${ontoRef}`]).catch(() => "");
  const firstParentSet = new Set(firstParents ? firstParents.split(/\r?\n/) : []);
  return !firstParentSet.has(tip);
}

/** The files that differ between two trees: added, changed or deleted, renames read as both paths. */
export async function filesBetweenTrees(dir: string, from: string, to: string): Promise<string[]> {
  if (from === to) return [];
  const out = await git(dir, ["diff-tree", "-r", "--name-only", "--no-renames", "-z", from, to]);
  return out.split("\0").filter(Boolean);
}

/**
 * Puts what `files` hold now aside in a stash, tracked or new, so the checkout goes back to what it held before;
 * nothing is lost: `git stash pop` brings it all back. The user's index is left as it is. False when git had
 * nothing to stash.
 */
export async function stashFiles(dir: string, files: readonly string[], message: string): Promise<boolean> {
  if (files.length === 0) return false;
  // The stash's tip before and after: it moved only when git stashed something.
  const tip = () => git(dir, ["rev-parse", "-q", "--verify", "refs/stash"]).catch(() => "");
  const before = await tip();
  await git(dir, ["stash", "push", "--include-untracked", "--message", message, "--", ...files.map((file) => `:(literal)${file}`)], WRITE_TIMEOUT_MS);
  return (await tip()) !== before;
}

/** One entry of git's config or hooks as found on disk, compared by what it is, never through a link. */
export type ExecutionEntry =
  | { kind: "file"; content: Buffer; mode: number }
  /**
   * A link, by its own target and by a digest of what that target holds: read only when it resolves to a regular
   * file of at most a megabyte, else a marker of what it is, so a link to a pipe or a huge file never hangs a read.
   */
  | { kind: "link"; target: string; resolved: string }
  | { kind: "other" };

/** Where git's config files and hooks are, resolved once, before anyone could change the config that names them. */
export interface ExecutionPaths {
  files: string[];
  hooks: string;
}

export async function gitExecutionPaths(dir: string): Promise<ExecutionPaths> {
  // One git process for the four paths, printed one per line in the order asked.
  const names = ["config", "config.worktree", "info/attributes", "hooks"];
  const out = await git(dir, ["rev-parse", "--path-format=absolute", ...names.flatMap((name) => ["--git-path", name])]);
  const [config, worktreeConfig, attributes, hooks] = out.split(/\r?\n/);
  if (!config || !worktreeConfig || !attributes || !hooks) throw new Error(`git rev-parse --git-path gave: ${out}`);
  return { files: [config, worktreeConfig, attributes], hooks };
}

/**
 * What git's config files and hooks folder hold, at the paths resolved before the turn: what a change could make
 * git run later, at the user's next commit. A link is recorded by its target and by what the target holds, never
 * listed into. Not covered: the user's global config, and files a config `include.path` names; a `core.hooksPath`
 * added to the config is undone with the config itself.
 */
export async function gitExecutionFiles(paths: ExecutionPaths): Promise<Map<string, ExecutionEntry>> {
  const entries = new Map<string, ExecutionEntry>();
  const record = async (path: string) => {
    const info = await lstat(path).catch(() => null);
    if (!info) return;
    if (info.isSymbolicLink()) {
      entries.set(path, { kind: "link", target: await readlink(path), resolved: await linkDigest(path) });
    } else if (info.isFile()) {
      entries.set(path, { kind: "file", content: await readFile(path), mode: info.mode & 0o7777 });
    } else {
      entries.set(path, { kind: "other" });
    }
  };
  await Promise.all([...paths.files, paths.hooks].map(record));
  // The hooks folder is listed only while it is a real folder: never through a link it was replaced by.
  if (entries.get(paths.hooks)?.kind === "other") {
    const names = await readdir(paths.hooks).catch(() => []);
    await Promise.all(names.map((name) => record(join(paths.hooks, name))));
  }
  return entries;
}

const MAX_LINKED_HOOK_BYTES = 1_000_000;
const UNVERIFIABLE = "unverifiable";

/** What a link's target holds, as a digest, or what kind of thing it is when that is not a small regular file. */
async function linkDigest(path: string): Promise<string> {
  const info = await stat(path).catch(() => null);
  if (!info) return "missing";
  if (!info.isFile()) return "not-a-file";
  // Too large to read: it cannot be verified, so it never reads as unchanged and the user is told to check it.
  if (info.size > MAX_LINKED_HOOK_BYTES) return UNVERIFIABLE;
  const content = await readFile(path).catch(() => null);
  return content ? `sha256:${createHash("sha256").update(content).digest("hex")}:${info.mode & 0o7777}` : "unreadable";
}

function sameEntry(a: ExecutionEntry | undefined, b: ExecutionEntry | undefined): boolean {
  if (!a || !b || a.kind !== b.kind) return a === b;
  if (a.kind === "file" && b.kind === "file") return a.mode === b.mode && a.content.equals(b.content);
  if (a.kind === "link" && b.kind === "link") {
    return a.target === b.target && a.resolved === b.resolved && a.resolved !== UNVERIFIABLE;
  }
  return true;
}

/**
 * Puts git's config and hooks back as `before` held them, at the paths resolved before the turn. The hooks folder
 * comes first: replaced by a link or a file, or removed, that one is removed without being followed and the folder
 * made again, so its hooks go back into a real folder. Otherwise only a file or a link is ever removed, never
 * through a link; a folder, or a link whose target alone changed, is left as it is and named in `failed`, for the
 * user to check. One failure does not stop the others.
 */
export async function restoreExecutionFiles(
  before: Map<string, ExecutionEntry>,
  now: Map<string, ExecutionEntry>,
  hooks: string,
): Promise<{ restored: string[]; failed: string[] }> {
  const restored: string[] = [];
  const failed: string[] = [];
  const hooksBefore = before.get(hooks);
  const hooksNow = now.get(hooks);
  const inHooks = (path: string) => path !== hooks && path.startsWith(hooks);
  // The hooks folder as it stands once handled: each hook is written only into that very folder.
  let folder: { dev: number; ino: number } | null = null;
  let hooksBroken = false;
  if (hooksBefore?.kind === "other" && hooksNow?.kind !== "other") {
    try {
      if (hooksNow) await rm(hooks, { force: true });
      await mkdir(hooks);
      restored.push(hooks);
    } catch {
      // The folder could not be made again: none of its hooks is written, through whatever stands there.
      failed.push(hooks);
      hooksBroken = true;
    }
  }
  if (!hooksBroken) {
    const info = await lstat(hooks).catch(() => null);
    folder = info?.isDirectory() ? { dev: info.dev, ino: info.ino } : null;
  }
  const stillOurFolder = async () => {
    if (!folder) return false;
    const info = await lstat(hooks).catch(() => null);
    return Boolean(info?.isDirectory() && info.dev === folder.dev && info.ino === folder.ino);
  };
  for (const path of new Set([...before.keys(), ...now.keys()])) {
    if (path === hooks && (restored.includes(hooks) || hooksBroken)) continue;
    // Config files are put back whatever happened to the hooks; a hook only into the folder checked just now.
    if (inHooks(path) && (hooksBroken || !(await stillOurFolder()))) {
      if (!sameEntry(before.get(path), now.get(path)) || hooksBroken) failed.push(path);
      continue;
    }
    const old = before.get(path);
    const current = now.get(path);
    if (sameEntry(old, current)) continue;
    const sameLink = old?.kind === "link" && current?.kind === "link" && old.target === current.target;
    if (old?.kind === "other" || current?.kind === "other" || sameLink) {
      failed.push(path);
      continue;
    }
    try {
      if (current) await rm(path, { force: true });
      if (old?.kind === "file") await writeFile(path, old.content, { mode: old.mode, flag: "wx" });
      else if (old?.kind === "link") await symlink(old.target, path);
      restored.push(path);
    } catch {
      failed.push(path);
    }
  }
  return { restored, failed };
}
