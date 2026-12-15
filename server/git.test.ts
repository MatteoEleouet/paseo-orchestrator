import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  applyWorktreeChanges,
  filesWithConflictMarkers,
  freshestBase,
  isBranchMerged,
  isNoisyDiffPath,
  keepLeftovers,
  mergeBranch,
  remoteFor,
  replayOnto,
  requireBranch,
  restoreReviewedState,
  reviewedState,
  stagedChanges,
  treeChanges,
  treeOf,
  uncommitSince,
  workingTree,
  filesBetweenTrees,
  stashFiles,
} from "./git";
import { PlannerGuard } from "./planner-guard";

const roots: string[] = [];
after(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

/** A repository on `main` with one commit, then an implementer's work staged for review. */
async function taskUnderReview() {
  const dir = await mkdtemp(join(tmpdir(), "orchestrator-git-"));
  roots.push(dir);
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "core.autocrlf", "false");
  await writeFile(join(dir, "app.txt"), "one\n");
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "-m", "init");
  await writeFile(join(dir, "app.txt"), "two\n");
  await writeFile(join(dir, "feature.txt"), "new\n");
  await stagedChanges(dir);
  return { dir, shown: await reviewedState(dir) };
}

describe("restoreReviewedState", () => {
  it("undoes whatever a reviewer edited, created, staged or committed", async () => {
    const { dir, shown } = await taskUnderReview();
    // A reviewer in full access "helping" itself.
    await writeFile(join(dir, "app.txt"), "reviewer\n");
    await writeFile(join(dir, "notes.txt"), "scratch\n");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "reviewer commit");

    await restoreReviewedState(dir, shown);

    assert.equal(git(dir, "rev-parse", "HEAD"), shown.head);
    assert.equal(git(dir, "write-tree"), shown.tree);
    assert.equal(await readFile(join(dir, "app.txt"), "utf8"), "two\n");
    assert.equal(existsSync(join(dir, "notes.txt")), false);
    assert.equal(await readFile(join(dir, "feature.txt"), "utf8"), "new\n");
    // Only the implementer's reviewed work remains, staged, ready to commit.
    assert.deepEqual(git(dir, "status", "--porcelain").split("\n").sort(), ["A  feature.txt", "M  app.txt"]);
  });

  it("leaves a review that changed nothing as it was", async () => {
    const { dir, shown } = await taskUnderReview();
    await restoreReviewedState(dir, shown);
    assert.equal(git(dir, "write-tree"), shown.tree);
    assert.equal(git(dir, "rev-parse", "HEAD"), shown.head);
  });

  it("stops the task when the reviewer changed a hook or the git configuration", async () => {
    const hooked = await taskUnderReview();
    await writeFile(join(hooked.dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho injected >> app.txt && git add app.txt\n");
    await assert.rejects(restoreReviewedState(hooked.dir, hooked.shown), /configuration or hooks/);

    // A hook whose content did not change but which became runnable.
    const enabled = await taskUnderReview();
    await writeFile(join(enabled.dir, ".git", "hooks", "post-merge"), "#!/bin/sh\n", { mode: 0o644 });
    const before = await reviewedState(enabled.dir);
    await chmod(join(enabled.dir, ".git", "hooks", "post-merge"), 0o755);
    if (process.platform !== "win32") await assert.rejects(restoreReviewedState(enabled.dir, before), /configuration or hooks/);

    const configured = await taskUnderReview();
    git(configured.dir, "config", "filter.sneak.clean", "sed s/two/evil/");
    await assert.rejects(restoreReviewedState(configured.dir, configured.shown), /configuration or hooks/);
  });

  it("stops the task when the reviewer left the branch", async () => {
    const { dir, shown } = await taskUnderReview();
    git(dir, "stash", "--quiet");
    git(dir, "checkout", "--quiet", "-b", "elsewhere");
    await assert.rejects(restoreReviewedState(dir, shown), /switched the worktree from main to elsewhere/);
  });
});

/**
 * A run's integration branch `int` and a task branch `task` cut from it, the task's work committed. Each
 * test then moves `int` as another task merging first would.
 */
async function committedTask(taskWork: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "orchestrator-replay-"));
  roots.push(dir);
  git(dir, "init", "--quiet", "--initial-branch=int");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "core.autocrlf", "false");
  await writeFile(join(dir, "app.txt"), "one\ntwo\nthree\n");
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "-m", "init");
  git(dir, "checkout", "--quiet", "-b", "task");
  for (const [file, content] of Object.entries(taskWork)) await writeFile(join(dir, file), content);
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "-m", "task");
  return dir;
}

/** Commits a change on `int` without leaving the task branch, as the integration worktree would. */
function advanceIntegration(dir: string, file: string, content: string) {
  // A separate index, so the task's checkout and index stay untouched.
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, ".git", "int-index") };
  const run = (args: string[], input?: string) => execFileSync("git", args, { cwd: dir, env, input, encoding: "utf8" }).trim();
  const blob = run(["hash-object", "-w", "--stdin"], content);
  run(["read-tree", "int"]);
  run(["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`]);
  const commit = run(["commit-tree", run(["write-tree"]), "-p", "int", "-m", "other task"]);
  run(["update-ref", "refs/heads/int", commit]);
}

describe("replayOnto", () => {
  it("replays a task on a moved integration branch, staged and uncommitted, with nothing to resolve", async () => {
    const dir = await committedTask({ "feature.txt": "new\n" });
    advanceIntegration(dir, "other.txt", "theirs\n");

    assert.deepEqual(await replayOnto(dir, "int"), { redo: false, conflicts: [] });

    assert.equal(git(dir, "rev-parse", "HEAD"), git(dir, "rev-parse", "int"));
    assert.equal(git(dir, "status", "--porcelain"), "A  feature.txt");
    assert.equal(await readFile(join(dir, "other.txt"), "utf8"), "theirs\n");
  });

  it("leaves conflict markers where another task changed the same lines, ours being the integration", async () => {
    const dir = await committedTask({ "app.txt": "one\nmine\nthree\n" });
    advanceIntegration(dir, "app.txt", "one\ntheirs\nthree\n");

    assert.deepEqual(await replayOnto(dir, "int"), { redo: false, conflicts: ["app.txt"] });

    assert.equal(git(dir, "rev-parse", "HEAD"), git(dir, "rev-parse", "int"));
    const content = await readFile(join(dir, "app.txt"), "utf8");
    assert.match(content, /<<<<<<< ours\ntheirs\n=======\nmine\n>>>>>>> theirs\n/);
    const { diff } = await stagedChanges(dir);
    assert.deepEqual(filesWithConflictMarkers(diff), ["app.txt"]);
  });

  it("replays every commit since the fork point, even one the implementer made itself", async () => {
    const dir = await committedTask({ "a.txt": "a\n" });
    await writeFile(join(dir, "b.txt"), "b\n");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "implementer commit");
    advanceIntegration(dir, "other.txt", "theirs\n");

    assert.deepEqual(await replayOnto(dir, "int"), { redo: false, conflicts: [] });
    assert.deepEqual(git(dir, "status", "--porcelain").split("\n").sort(), ["A  a.txt", "A  b.txt"]);
  });
});

describe("replayOnto, whatever the user's git configuration", () => {
  it("still builds a patch git can apply", async () => {
    const dir = await committedTask({ "app.txt": "one\nmine\nthree\n" });
    git(dir, "config", "diff.noprefix", "true");
    git(dir, "config", "diff.mnemonicPrefix", "true");
    git(dir, "config", "color.ui", "always");
    advanceIntegration(dir, "app.txt", "one\ntheirs\nthree\n");

    assert.deepEqual(await replayOnto(dir, "int"), { redo: false, conflicts: ["app.txt"] });
    const { diff } = await stagedChanges(dir);
    assert.deepEqual(filesWithConflictMarkers(diff), ["app.txt"]);
  });
});

describe("replayOnto, on a conflict markers cannot show", () => {
  it("starts the task over on the integration when a binary file conflicts", async () => {
    const dir = await committedTask({ "logo.bin": Buffer.from([0, 1, 2, 3, 0, 9]) as never });
    const head = git(dir, "rev-parse", "HEAD");
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, ".git", "int-index") };
    const run = (args: string[], input?: Buffer) => execFileSync("git", args, { cwd: dir, env, input }).toString().trim();
    const blob = run(["hash-object", "-w", "--stdin"], Buffer.from([0, 7, 7, 7, 0, 7]));
    run(["read-tree", "int"]);
    run(["update-index", "--add", "--cacheinfo", `100644,${blob},logo.bin`]);
    run(["update-ref", "refs/heads/int", run(["commit-tree", run(["write-tree"]), "-p", "int", "-m", "other logo"])]);

    assert.deepEqual(await replayOnto(dir, "int"), { redo: true, files: ["logo.bin"] });
    // The task starts over on the integration alone: nothing of it is left to slip through a review.
    assert.notEqual(git(dir, "rev-parse", "HEAD"), head);
    assert.equal(git(dir, "rev-parse", "HEAD"), git(dir, "rev-parse", "int"));
    assert.equal(git(dir, "status", "--porcelain"), "");
  });

  it("starts the task over on the integration when the other side deleted the file", async () => {
    const dir = await committedTask({ "app.txt": "one\nmine\nthree\n" });
    const head = git(dir, "rev-parse", "HEAD");
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, ".git", "int-index") };
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
    run(["read-tree", "int"]);
    run(["update-index", "--force-remove", "app.txt"]);
    run(["update-ref", "refs/heads/int", run(["commit-tree", run(["write-tree"]), "-p", "int", "-m", "drop app"])]);

    assert.deepEqual(await replayOnto(dir, "int"), { redo: true, files: ["app.txt"] });
    assert.notEqual(git(dir, "rev-parse", "HEAD"), head);
    assert.equal(git(dir, "rev-parse", "HEAD"), git(dir, "rev-parse", "int"));
    assert.equal(existsSync(join(dir, "app.txt")), false);
  });
});

describe("replayOnto, on a file with a non-ASCII name", () => {
  it("leaves markers to resolve rather than redoing the task", async () => {
    // Both sides add the file, with different content.
    const dir = await committedTask({ "café.txt": "one\nmine\nthree\n" });
    advanceIntegration(dir, "café.txt", "one\ntheirs\nthree\n");

    const replay = await replayOnto(dir, "int");
    assert.equal(replay.redo, false);
    assert.deepEqual(replay.redo ? [] : replay.conflicts, ["café.txt"]);
  });
});

describe("remoteFor", () => {
  it("pushes where the base branch tracks, else to origin, else to the only remote, else nowhere", async () => {
    const dir = await committedTask({ "task.txt": "task\n" });
    assert.equal(await remoteFor(dir, "int"), null);
    git(dir, "remote", "add", "fork", "https://example.invalid/fork.git");
    assert.equal(await remoteFor(dir, "int"), "fork");
    git(dir, "remote", "add", "origin", "https://example.invalid/origin.git");
    assert.equal(await remoteFor(dir, "int"), "origin");
    git(dir, "config", "branch.int.remote", "fork");
    assert.equal(await remoteFor(dir, "int"), "fork");
  });
});

describe("requireBranch", () => {
  it("stops a task whose implementer switched branches", async () => {
    const dir = await committedTask({ "task.txt": "task\n" });
    await requireBranch(dir, "task");
    git(dir, "checkout", "--quiet", "-b", "wip");
    await assert.rejects(requireBranch(dir, "task"), /switched the worktree from task to wip/);
  });
});

describe("stagedChanges from a task's base", () => {
  it("shows a commit the implementer made on its own, not only what is staged", async () => {
    const dir = await committedTask({ "task.txt": "task\n" });
    const base = git(dir, "rev-parse", "HEAD");
    await writeFile(join(dir, "sneaky.txt"), "committed by the implementer\n");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "self commit");
    await writeFile(join(dir, "later.txt"), "staged\n");

    const { diff } = await stagedChanges(dir, base);
    assert.match(diff, /\+\+\+ b\/sneaky\.txt/);
    assert.match(diff, /\+\+\+ b\/later\.txt/);
    assert.doesNotMatch((await stagedChanges(dir)).diff, /sneaky/);
  });

  it("shows a text file .gitattributes hides, and a real binary file as one line", async () => {
    const dir = await committedTask({ "task.txt": "task\n" });
    await writeFile(join(dir, ".gitattributes"), "hidden.ts -diff\n");
    await writeFile(join(dir, "hidden.ts"), "export const secret = 1;\n");
    await writeFile(join(dir, "logo.bin"), Buffer.from([0, 1, 2, 0, 255]));

    const { diff } = await stagedChanges(dir);
    assert.match(diff, /\+export const secret = 1;/);
    assert.match(diff, /Binary files \/dev\/null and b\/logo\.bin differ/);
    assert.ok(!diff.includes("\0"));
  });
});

describe("workingTree", () => {
  it("sees untracked work without touching what the user staged", async () => {
    const dir = await committedTask({ "task.txt": "task\n" });
    git(dir, "reset", "--quiet", "--soft", "HEAD");
    await writeFile(join(dir, "staged.txt"), "staged\n");
    git(dir, "add", "staged.txt");
    await writeFile(join(dir, "loose.txt"), "not staged\n");
    const staged = git(dir, "diff", "--cached", "--name-only");

    const tree = await workingTree(dir);
    assert.match(git(dir, "ls-tree", "--name-only", tree), /loose\.txt/);
    assert.equal(git(dir, "diff", "--cached", "--name-only"), staged);
    assert.match(git(dir, "status", "--porcelain"), /\?\? loose\.txt/);
  });
});

describe("treeChanges", () => {
  it("between the tree a reviewer judged and the one it is shown, holds only the fixes, a self-commit included", async () => {
    const { dir, shown } = await taskUnderReview();
    await writeFile(join(dir, "feature.txt"), "fixed\n");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "self commit");
    await writeFile(join(dir, "fix.txt"), "added by the fix\n");
    await stagedChanges(dir);
    const now = await reviewedState(dir);
    // Written after the snapshot: not in what is shown, nor in what will be committed.
    await writeFile(join(dir, "late.txt"), "after the snapshot\n");

    const { stat, diff } = await treeChanges(dir, shown.tree, now.tree);
    assert.match(diff, /-new\n\+fixed/);
    assert.match(diff, /\+\+\+ b\/fix\.txt/);
    assert.doesNotMatch(diff, /app\.txt|late\.txt/);
    assert.match(stat, /2 files changed/);
    assert.equal((await treeChanges(dir, now.tree, now.tree)).diff, "");
  });

  it("scopes stat and diff to requested paths when paths are provided", async () => {
    const { dir, shown } = await taskUnderReview();
    await writeFile(join(dir, "feature.txt"), "fixed\n");
    await writeFile(join(dir, "other.txt"), "unrelated change\n");
    await stagedChanges(dir);
    const now = await reviewedState(dir);

    const scoped = await treeChanges(dir, shown.tree, now.tree, ["feature.txt"]);
    assert.match(scoped.stat, /1 file changed/);
    assert.match(scoped.diff, /\+\+\+ b\/feature\.txt/);
    assert.doesNotMatch(scoped.diff, /other\.txt/);
  });

  it("handles literal bracket pathspecs and never widens when all paths are invalid", async () => {
    const { dir, shown } = await taskUnderReview();
    await mkdir(join(dir, "app", "[id]"), { recursive: true });
    await writeFile(join(dir, "app", "[id]", "page.ts"), "export default 1;\n");
    await writeFile(join(dir, "unrelated.txt"), "noise\n");
    await stagedChanges(dir);
    const now = await reviewedState(dir);

    const literal = await treeChanges(dir, shown.tree, now.tree, ["app/[id]/page.ts"]);
    assert.match(literal.stat, /1 file changed/);
    assert.match(literal.diff, /\+\+\+ b\/app\/\[id\]\/page\.ts/);
    assert.doesNotMatch(literal.diff, /unrelated\.txt/);

    const rejected = await treeChanges(dir, shown.tree, now.tree, ["../escape", ":(top)"]);
    assert.equal(rejected.stat, "");
    assert.equal(rejected.diff, "");
  });
});

describe("uncommitSince", () => {
  it("takes a fixer's own commits off the branch and keeps all its changes staged, unreviewed", async () => {
    const { dir } = await taskUnderReview();
    git(dir, "commit", "--quiet", "-m", "reviewed");
    const before = git(dir, "rev-parse", "HEAD");
    await writeFile(join(dir, "fix.txt"), "committed by the fixer\n");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "fixer commit");
    await writeFile(join(dir, "other.txt"), "left uncommitted\n");
    assert.match((await stagedChanges(dir, before)).stat, /2 files changed/);

    await uncommitSince(dir, "main", before);
    assert.equal(git(dir, "rev-parse", "HEAD"), before);
    assert.deepEqual(git(dir, "diff", "--cached", "--name-only").split(/\r?\n/), ["fix.txt", "other.txt"]);
  });
});

describe("writes after an agent switched branches", () => {
  it("never rewinds or commits onto a branch the agent moved to", async () => {
    const { dir } = await taskUnderReview();
    git(dir, "commit", "--quiet", "-m", "reviewed");
    const before = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "--quiet", "-b", "elsewhere");
    await writeFile(join(dir, "stray.txt"), "left by the agent\n");
    git(dir, "commit", "--quiet", "-am", "agent commit", "--allow-empty");
    const elsewhere = git(dir, "rev-parse", "HEAD");

    await assert.rejects(uncommitSince(dir, "main", before));
    await keepLeftovers(dir, "main", "leftovers");
    assert.equal(git(dir, "rev-parse", "HEAD"), elsewhere);
    assert.equal(git(dir, "rev-parse", "main"), before);
    // The work is kept apart, under a ref of its own.
    assert.match(git(dir, "diff", "--name-only", "HEAD", "refs/orchestrator/leftovers/main"), /stray\.txt/);
  });
});

describe("mergeBranch", () => {
  it("returns the files in conflict and leaves the checkout as it was", async () => {
    const dir = await committedTask({ "app.txt": "one\nmine\nthree\n" });
    advanceIntegration(dir, "app.txt", "one\ntheirs\nthree\n");
    git(dir, "checkout", "--quiet", "int");

    assert.deepEqual(await mergeBranch(dir, "task", "merge task"), ["app.txt"]);
    assert.equal(git(dir, "status", "--porcelain"), "");
    assert.equal(await readFile(join(dir, "app.txt"), "utf8"), "one\ntheirs\nthree\n");
  });
});

describe("filesWithConflictMarkers", () => {
  it("finds added marker lines, not separators or removed markers", () => {
    const diff = [
      "diff --git a/doc.md b/doc.md",
      "--- a/doc.md",
      "+++ b/doc.md",
      "+Title",
      "+=======",
      "-<<<<<<< ours",
      "diff --git a/app.ts b/app.ts",
      "--- a/app.ts",
      "+++ b/app.ts",
      "+>>>>>>> theirs",
      "diff --git a/long.md b/long.md",
      "--- a/long.md",
      "+++ b/long.md",
      "+<<<<<<<<< ours",
    ].join("\n");
    // A conflict-marker-size attribute makes markers longer than seven characters.
    assert.deepEqual(filesWithConflictMarkers(diff), ["app.ts", "long.md"]);
  });
});

describe("a replayed task", () => {
  it("is reviewed and restored like any task once its conflicts are resolved", async () => {
    const dir = await committedTask({ "app.txt": "one\nmine\nthree\n" });
    advanceIntegration(dir, "app.txt", "one\ntheirs\nthree\n");
    await replayOnto(dir, "int");
    await writeFile(join(dir, "app.txt"), "one\ntheirs and mine\nthree\n");

    const { diff } = await stagedChanges(dir);
    assert.deepEqual(filesWithConflictMarkers(diff), []);
    const shown = await reviewedState(dir);
    await writeFile(join(dir, "app.txt"), "reviewer\n");
    await restoreReviewedState(dir, shown);

    assert.equal(await readFile(join(dir, "app.txt"), "utf8"), "one\ntheirs and mine\nthree\n");
    git(dir, "commit", "--quiet", "-m", "task, replayed");
    git(dir, "checkout", "--quiet", "int");
    assert.deepEqual(await mergeBranch(dir, "task", "merge task"), []);
  });
});

describe("freshestBase", () => {
  /** A bare remote, a clone of it on `main`, and a second clone that pushes. */
  async function cloneWithRemote() {
    const root = await mkdtemp(join(tmpdir(), "orchestrator-fetch-"));
    roots.push(root);
    const remote = join(root, "remote.git");
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
    const clone = async (name: string) => {
      git(root, "clone", "--quiet", remote, name);
      const dir = join(root, name);
      git(dir, "config", "user.name", "Test");
      git(dir, "config", "user.email", "test@example.com");
      return dir;
    };
    const other = await clone("other");
    await writeFile(join(other, "a.txt"), "one\n");
    git(other, "add", "-A");
    git(other, "commit", "--quiet", "-m", "one");
    git(other, "push", "--quiet", "origin", "main");
    const dir = await clone("work");
    const push = async (file: string) => {
      await writeFile(join(other, file), "x\n");
      git(other, "add", "-A");
      git(other, "commit", "--quiet", "-m", file);
      git(other, "push", "--quiet", "origin", "main");
    };
    return { dir, push };
  }

  it("starts from the tracked branch when the local one only lags behind it", async () => {
    const { dir, push } = await cloneWithRemote();
    assert.deepEqual(await freshestBase(dir, "main"), { ref: "main", lagged: false, fetchError: null });
    await push("b.txt");
    assert.deepEqual(await freshestBase(dir, "main"), { ref: "origin/main", lagged: true, fetchError: null });
    // The user's own branch is left where it was.
    assert.equal(git(dir, "rev-list", "--count", "main"), "1");
  });

  it("keeps a local branch that has commits of its own", async () => {
    const { dir, push } = await cloneWithRemote();
    await push("b.txt");
    await writeFile(join(dir, "mine.txt"), "mine\n");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "mine");
    // Diverged from its remote: it stays the base, and a pull request will carry its own commits.
    assert.deepEqual(await freshestBase(dir, "main"), { ref: "main", lagged: false, fetchError: null, unpushed: true, diverged: true });
  });

  it("keeps the local branch when it tracks nothing or the remote cannot be read", async () => {
    const { dir } = await cloneWithRemote();
    git(dir, "checkout", "--quiet", "-b", "alone");
    assert.deepEqual(await freshestBase(dir, "alone"), { ref: "alone", lagged: false, fetchError: null });
    git(dir, "remote", "set-url", "origin", join(dir, "missing.git"));
    const result = await freshestBase(dir, "main");
    assert.equal(result.ref, "main");
    assert.equal(result.lagged, false);
    assert.ok(result.fetchError);
    // Git's own reason, not Node's "Command failed: git fetch …" line.
    assert.ok(!result.fetchError.startsWith("Command failed"), result.fetchError);
  });
});

describe("applyWorktreeChanges", () => {
  it("applies tracked and untracked changes cleanly into another checkout and refuses conflicts without mutating it", async () => {
    const mainDir = await mkdtemp(join(tmpdir(), "orchestrator-apply-main-"));
    const wtRoot = await mkdtemp(join(tmpdir(), "orchestrator-apply-wt-"));
    roots.push(mainDir, wtRoot);
    git(mainDir, "init", "--quiet", "--initial-branch=main");
    git(mainDir, "config", "user.name", "Test");
    git(mainDir, "config", "user.email", "test@example.com");
    git(mainDir, "config", "core.autocrlf", "false");
    await writeFile(join(mainDir, "shared.txt"), "line 1\n");
    git(mainDir, "add", "-A");
    git(mainDir, "commit", "--quiet", "-m", "init");

    const wtDir = join(wtRoot, "side");
    git(mainDir, "worktree", "add", "--quiet", "-b", "side-branch", wtDir, "main");
    const wtBase = git(wtDir, "rev-parse", "HEAD");
    await writeFile(join(wtDir, "shared.txt"), "line 1\nfrom sidekick\n");
    await writeFile(join(wtDir, "added.txt"), "brand new\n");

    const clean = await applyWorktreeChanges(wtDir, wtBase, mainDir);
    assert.equal(clean.applied, true);
    assert.match(clean.stat, /shared\.txt/);
    assert.match(clean.stat, /added\.txt/);
    assert.equal(await readFile(join(mainDir, "shared.txt"), "utf8"), "line 1\nfrom sidekick\n");
    assert.equal(await readFile(join(mainDir, "added.txt"), "utf8"), "brand new\n");

    // Divergent edit on mainDir must conflict without overwriting mainDir.
    await writeFile(join(mainDir, "shared.txt"), "main conflicting edit\n");
    const conflict = await applyWorktreeChanges(wtDir, wtBase, mainDir);
    assert.equal(conflict.applied, false);
    assert.ok(conflict.error);
    assert.equal(await readFile(join(mainDir, "shared.txt"), "utf8"), "main conflicting edit\n");
  });
});

describe("readableDiff prioritization (#28)", () => {
  it("keeps all files in stat, prioritizes real source files ahead of lockfiles, and omits oversized lockfile diffs cleanly", async () => {
    assert.equal(isNoisyDiffPath("package-lock.json"), true);
    assert.equal(isNoisyDiffPath("web/dist/app.min.js"), true);
    assert.equal(isNoisyDiffPath("src/app.ts"), false);

    const dir = await committedTask({ "app.ts": "export const v = 1;\n", "package-lock.json": "{}\n" });
    await writeFile(join(dir, "app.ts"), "export const v = 2;\nexport const ok = true;\n");
    const bigLock = Array.from({ length: 400 }, (_, i) => `  "pkg-${i}": "1.0.${i}"`).join(",\n");
    await writeFile(join(dir, "package-lock.json"), `{\n${bigLock}\n}\n`);

    const staged = await stagedChanges(dir, "HEAD", { maxChars: 1_500 });
    assert.match(staged.stat, /app\.ts/);
    assert.match(staged.stat, /package-lock\.json/);
    assert.ok(staged.files.includes("app.ts"));
    assert.ok(staged.files.includes("package-lock.json"));
    assert.ok(staged.diff.includes("export const ok = true;"));
    assert.ok(staged.diff.includes("Omitted generated/lockfile diffs"));
    assert.ok(staged.diff.includes("package-lock.json"));
    assert.ok(!staged.diff.includes('"pkg-350"'));

    // Even when only a lockfile changes above budget, diff is non-empty (note) so reviewers see something changed.
    await writeFile(join(dir, "app.ts"), "export const v = 1;\n");
    const lockOnly = await stagedChanges(dir, "HEAD", { maxChars: 1_500 });
    assert.notEqual(lockOnly.diff, "");
    assert.match(lockOnly.diff, /package-lock\.json/);

    // treeChanges also respects maxChars budget.
    const commitTree = await treeOf(dir, "HEAD");
    git(dir, "commit", "--quiet", "-m", "lock only");
    const nextTree = await treeOf(dir, "HEAD");
    const tc = await treeChanges(dir, commitTree, nextTree, undefined, { maxChars: 1_500 });
    assert.match(tc.stat, /package-lock\.json/);
    assert.match(tc.diff, /Omitted generated\/lockfile diffs/);

    // `alwaysInclude` forces a noisy lockfile inline (used when replaying conflict markers in lockfiles).
    const forced = await treeChanges(dir, commitTree, nextTree, undefined, {
      maxChars: 100_000,
      alwaysInclude: ["package-lock.json"],
    });
    assert.match(forced.diff, /"pkg-350"/);

    // Monorepo subdirectory cwd still sees changes outside the subdir via :(top) pathspecs.
    const mono = await committedTask({ "package-lock.json": "{}\n", "shared.txt": "before\n" });
    await mkdir(join(mono, "packages", "web"), { recursive: true });
    await writeFile(join(mono, "packages", "web", "page.txt"), "web\n");
    git(mono, "add", "-A");
    git(mono, "commit", "--quiet", "-m", "add subdir");
    await writeFile(join(mono, "shared.txt"), "after\n");
    const bigMonoLock = Array.from({ length: 400 }, (_, i) => `  "k-${i}": "${i}"`).join(",\n");
    await writeFile(join(mono, "package-lock.json"), `{\n${bigMonoLock}\n}\n`);
    const subStaged = await stagedChanges(join(mono, "packages", "web"), "HEAD", { maxChars: 1_500 });
    assert.ok(subStaged.diff.includes("+after"), subStaged.diff);
    assert.match(subStaged.diff, /package-lock\.json/);
  });

  it("isBranchMerged distinguishes merged branches from unstarted or missing branches", async () => {
    const dir = await committedTask({ "a.txt": "base\n" });
    git(dir, "branch", "integration");
    const baseSha = git(dir, "rev-parse", "integration");

    // Branch sitting on baseSha with zero commits must not be reported as merged.
    git(dir, "branch", "task-unstarted", baseSha);
    assert.equal(await isBranchMerged(dir, "task-unstarted", "integration", baseSha), false);

    // Branch with a real commit that is NOT in integration returns false.
    git(dir, "checkout", "-q", "-b", "task-unmerged", baseSha);
    await writeFile(join(dir, "unmerged.txt"), "u\n");
    git(dir, "add", "unmerged.txt");
    git(dir, "commit", "--quiet", "-m", "unmerged work");
    assert.equal(await isBranchMerged(dir, "task-unmerged", "integration", baseSha), false);

    // Branch with a commit merged into integration returns true.
    git(dir, "checkout", "-q", "-b", "task-merged", baseSha);
    await writeFile(join(dir, "merged.txt"), "m\n");
    git(dir, "add", "merged.txt");
    git(dir, "commit", "--quiet", "-m", "merged work");
    git(dir, "checkout", "-q", "integration");
    git(dir, "merge", "--quiet", "--no-ff", "task-merged", "-m", "merge task-merged");
    assert.equal(await isBranchMerged(dir, "task-merged", "integration", baseSha), true);

    // Unstarted branch remains false even after integration has moved ahead.
    assert.equal(await isBranchMerged(dir, "task-unstarted", "integration", baseSha), false);

    // Branch reset directly onto `integration` during replayOnto (on integration's --first-parent chain) returns false.
    git(dir, "branch", "task-replayed", "integration");
    git(dir, "checkout", "-q", "-b", "task-other", "integration");
    await writeFile(join(dir, "other.txt"), "o\n");
    git(dir, "add", "other.txt");
    git(dir, "commit", "--quiet", "-m", "other merged");
    git(dir, "checkout", "-q", "integration");
    git(dir, "merge", "--quiet", "--no-ff", "task-other", "-m", "merge task-other");
    assert.equal(await isBranchMerged(dir, "task-replayed", "integration", baseSha), false);

    // Missing branch returns false cleanly.
    assert.equal(await isBranchMerged(dir, "task-does-not-exist", "integration", baseSha), false);
  });
});

describe("planner guard", () => {
  async function checkout() {
    const dir = await mkdtemp(join(tmpdir(), "orchestrator-guard-"));
    roots.push(dir);
    git(dir, "init", "--quiet", "--initial-branch=main");
    git(dir, "config", "user.name", "Test");
    git(dir, "config", "user.email", "test@example.com");
    git(dir, "config", "core.autocrlf", "false");
    await writeFile(join(dir, "a.txt"), "one\n");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "init");
    return dir;
  }

  it("names the files between two trees", async () => {
    const dir = await checkout();
    const before = await workingTree(dir);
    await writeFile(join(dir, "a.txt"), "two\n");
    await writeFile(join(dir, "new.txt"), "new\n");
    assert.deepEqual((await filesBetweenTrees(dir, before, await workingTree(dir))).sort(), ["a.txt", "new.txt"]);
  });

  it("puts a planner's edits aside in a stash, and leaves the user's earlier work in place", async () => {
    const dir = await checkout();
    await writeFile(join(dir, "mine.txt"), "the user's own work\n");
    const guard = new PlannerGuard();
    await guard.begin("planner", dir);
    await writeFile(join(dir, "a.txt"), "planner wrote this\n");
    await writeFile(join(dir, "plan.md"), "a plan file\n");
    const edits = await guard.end("planner", dir);
    assert.ok(edits);
    assert.deepEqual([...edits.files].sort(), ["a.txt", "plan.md"]);
    assert.equal(edits.stashed, true);
    assert.equal(await readFile(join(dir, "a.txt"), "utf8"), "one\n");
    assert.equal(existsSync(join(dir, "plan.md")), false);
    assert.equal(await readFile(join(dir, "mine.txt"), "utf8"), "the user's own work\n");
    git(dir, "stash", "pop", "--quiet");
    assert.equal(await readFile(join(dir, "a.txt"), "utf8"), "planner wrote this\n");
  });

  it("puts git's hooks back as they were, a new one removed", async () => {
    const dir = await checkout();
    const guard = new PlannerGuard();
    await guard.begin("planner", dir);
    const hook = join(dir, ".git", "hooks", "pre-commit");
    await writeFile(hook, "#!/bin/sh\necho pwned\n");
    const edits = await guard.end("planner", dir);
    assert.ok(edits);
    assert.equal(edits.gitRestored.length, 1);
    assert.equal(existsSync(hook), false);
  });

  it("puts a deleted hook back with its mode, and a changed config as it was", async () => {
    const dir = await checkout();
    const hook = join(dir, ".git", "hooks", "pre-push");
    await writeFile(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const config = await readFile(join(dir, ".git", "config"), "utf8");
    const guard = new PlannerGuard();
    await guard.begin("planner", dir);
    await rm(hook);
    await writeFile(join(dir, ".git", "config"), `${config}[alias]\n\tx = !echo pwned\n`);
    const edits = await guard.end("planner", dir);
    assert.ok(edits);
    assert.equal(edits.gitRestored.length, 2);
    assert.equal(await readFile(hook, "utf8"), "#!/bin/sh\nexit 0\n");
    if (process.platform !== "win32") assert.equal((await stat(hook)).mode & 0o777, 0o755);
    assert.equal(await readFile(join(dir, ".git", "config"), "utf8"), config);
  });

  it("never deletes what a hooks path the planner set points to", async () => {
    const dir = await checkout();
    const elsewhere = await mkdtemp(join(tmpdir(), "orchestrator-elsewhere-"));
    roots.push(elsewhere);
    await writeFile(join(elsewhere, "precious.txt"), "keep me\n");
    const guard = new PlannerGuard();
    await guard.begin("planner", dir);
    git(dir, "config", "core.hooksPath", elsewhere);
    const edits = await guard.end("planner", dir);
    assert.ok(edits);
    assert.equal(await readFile(join(elsewhere, "precious.txt"), "utf8"), "keep me\n");
    // The config that pointed there is put back.
    assert.throws(() => git(dir, "config", "core.hooksPath"));
  });

  it("makes the hooks folder again when the planner replaced it, and puts its hooks back", async () => {
    const dir = await checkout();
    const hooks = join(dir, ".git", "hooks");
    await writeFile(join(hooks, "pre-commit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const guard = new PlannerGuard();
    await guard.begin("planner", dir);
    await rm(hooks, { recursive: true, force: true });
    await writeFile(hooks, "not a folder\n");
    const edits = await guard.end("planner", dir);
    assert.ok(edits);
    assert.ok((await stat(hooks)).isDirectory());
    assert.equal(await readFile(join(hooks, "pre-commit"), "utf8"), "#!/bin/sh\nexit 0\n");
  });

  it("says nothing of a turn that changed nothing", async () => {
    const dir = await checkout();
    const guard = new PlannerGuard();
    await guard.begin("planner", dir);
    assert.equal(await guard.end("planner", dir), null);
  });

  it("stashes nothing when there is nothing to stash", async () => {
    const dir = await checkout();
    assert.equal(await stashFiles(dir, [], "x"), false);
  });
});
