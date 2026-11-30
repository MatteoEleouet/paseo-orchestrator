import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { formatIssues, stripAccents } from "../shared/format";
import { localeOf } from "../shared/locale";
import { DEFAULT_PROFILES } from "../shared/settings";
import type { Run, TaskState } from "../shared/run";
import { KeyedQueue } from "./queue";
import { RunStore } from "./store";

describe("KeyedQueue", () => {
  it("runs one call at a time per key, and goes on after a failure", async () => {
    const queue = new KeyedQueue();
    const order: string[] = [];
    const step = (name: string, fail = false) => async () => {
      order.push(`${name} start`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(`${name} end`);
      if (fail) throw new Error(name);
      return name;
    };
    const first = queue.run("run", step("a", true));
    const second = queue.run("run", step("b"));
    await assert.rejects(first, /a/);
    assert.equal(await second, "b");
    assert.deepEqual(order, ["a start", "a end", "b start", "b end"]);
  });

  it("lets different keys run side by side", async () => {
    const queue = new KeyedQueue();
    const order: string[] = [];
    const slow = queue.run("one", async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push("one");
    });
    const fast = queue.run("two", async () => {
      order.push("two");
    });
    await Promise.all([slow, fast]);
    assert.deepEqual(order, ["two", "one"]);
  });
});

describe("formatIssues", () => {
  it("names the field, and the root when the whole value is wrong", () => {
    assert.equal(
      formatIssues([
        { path: [], message: "expected object" },
        { path: ["roles", "planner"], message: "required" },
      ]),
      "root: expected object; roles.planner: required",
    );
  });
});

describe("localeOf", () => {
  it("speaks French to a French app and English to any other", () => {
    assert.deepEqual(
      ["fr", "fr-FR", "FR-ca", "en-US", "de", "", undefined, null].map(localeOf),
      ["fr", "fr", "fr", "en", "en", "en", "en", "en"],
    );
  });
});

describe("stripAccents", () => {
  it("keeps the letters and drops their accents", () => {
    assert.equal(stripAccents("Équipe déjà prête"), "Equipe deja prete");
  });
});

describe("RunStore history", () => {
  const roots: string[] = [];
  after(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));

  const gitDirWith = async (files: Record<string, string>) => {
    const gitDir = await mkdtemp(join(tmpdir(), "orchestrator-store-"));
    roots.push(gitDir);
    const dir = join(gitDir, "orchestrator", "runs");
    await mkdir(dir, { recursive: true });
    for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content);
    return gitDir;
  };
  const task = (id: string, status: TaskState["status"]): TaskState => ({
    id,
    title: id,
    files: [],
    dependsOn: [],
    status,
    round: 0,
    waitingPermission: status === "implementing",
    workspaceId: null,
    branch: null,
    implementerAgentId: null,
    reviewerAgentIds: [],
    verdict: null,
    error: null,
    attempt: 1,
    previousAttempt: null,
  });
  const run = (id: string, status: Run["status"], tasks: TaskState[], gitDir = "unused"): Run => ({
    id,
    workspaceId: "wks",
    repoDir: "repo",
    gitDir,
    request: "demande",
    planOnly: false,
    origin: "orchestrator",
    locale: "en",
    status,
    roles: { planner: DEFAULT_PROFILES[0], implementer: DEFAULT_PROFILES[1], reviewer: DEFAULT_PROFILES[1] },
    plannerAgentId: null,
    plan: null,
    baseRef: "main",
    integration: null,
    tasks,
    error: null,
    notes: [],
    cleanedAt: null,
    pullRequestUrl: null,
    mergedAt: null,
    usage: {}, planReview: null, finalReview: null,
    createdAt: `2026-01-0${id.length}T00:00:00.000Z`,
    updatedAt: "2026-01-01T00:00:00.000Z",
  });

  it("marks a run the plugin left running as interrupted, keeps waiting plans, skips unreadable files", async () => {
    const running = run("r1", "running", [task("t1", "done"), task("t2", "implementing")]);
    const waiting = run("r22", "plan_ready", []);
    const gitDir = await gitDirWith({
      "r1.json": JSON.stringify(running),
      "r22.json": JSON.stringify(waiting),
      "broken.json": "{ not json",
    });
    const store = new RunStore();
    await store.load(gitDir);
    const [plan, interrupted] = store.list("unused");
    assert.equal(interrupted.status, "interrupted");
    assert.deepEqual(
      interrupted.tasks.map((entry) => [entry.status, entry.waitingPermission]),
      [
        ["done", false],
        ["cancelled", false],
      ],
    );
    assert.equal(plan.status, "plan_ready");
  });

  it("reads no history as an empty one, and reads an unreadable one again on next use", async () => {
    const store = new RunStore();
    const empty = await mkdtemp(join(tmpdir(), "orchestrator-store-"));
    roots.push(empty);
    await store.load(empty);
    assert.deepEqual(store.all(), []);

    // A file where the runs folder should be: reading the history fails instead of looking empty.
    const blocked = await mkdtemp(join(tmpdir(), "orchestrator-store-"));
    roots.push(blocked);
    await mkdir(join(blocked, "orchestrator"));
    await writeFile(join(blocked, "orchestrator", "runs"), "");
    await assert.rejects(store.load(blocked), /ENOTDIR/);
    await rm(join(blocked, "orchestrator", "runs"));
    await mkdir(join(blocked, "orchestrator", "runs"));
    await writeFile(join(blocked, "orchestrator", "runs", "r1.json"), JSON.stringify(run("r1", "done", [], blocked)));
    await store.load(blocked);
    assert.equal(store.get("r1").status, "done");
  });
});
