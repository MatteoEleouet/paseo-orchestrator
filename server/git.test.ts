import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { restoreReviewedState, reviewedState, stagedChanges } from "./git";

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
