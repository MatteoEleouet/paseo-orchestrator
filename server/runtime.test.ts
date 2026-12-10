import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { PluginSettings } from "@getpaseo/plugin/server";
import { formatIssues, stripAccents } from "../shared/format";
import { localeOf } from "../shared/locale";
import { LEGACY_PROFILES, orchestratorSettings } from "../shared/settings";
import type { Run, TaskState } from "../shared/run";
import type { PaseoApi } from "./agents";
import { Engine } from "./engine";
import { commonDir } from "./git";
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
    roles: { planner: LEGACY_PROFILES[0], implementer: LEGACY_PROFILES[1], reviewer: LEGACY_PROFILES[1] },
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

describe("Engine agentic back-and-forth", () => {
  const dirs: string[] = [];
  after(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

  const gitExec = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();

  async function initRepo(initialFiles: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "orchestrator-engine-"));
    dirs.push(dir);
    gitExec(dir, "init", "--initial-branch=main");
    gitExec(dir, "config", "user.name", "Test");
    gitExec(dir, "config", "user.email", "test@example.com");
    for (const [name, content] of Object.entries(initialFiles)) await writeFile(join(dir, name), content);
    gitExec(dir, "add", "-A");
    gitExec(dir, "commit", "-m", "initial");
    return dir;
  }

  function makeHarness(
    repoDir: string,
    behavior: (slot: string | undefined, seq: number) => Promise<{ ok: boolean; text: string }>,
    opts?: { companionReview?: boolean },
  ) {
    const store = new RunStore();
    const settings = {
      read: async () => ({
        status: "ready" as const,
        values: orchestratorSettings.schema.parse({
          roles: {
            planner: "antigravity/gemini-4-neon",
            implementer: "mistral-vibe/deepseek-v4-1-flash-1017",
            reviewer: "mistral-vibe/deepseek-v4-1-flash-1017",
          },
        }),
      }),
    } as unknown as PluginSettings<typeof orchestratorSettings.schema>;

    const leadSent: string[] = [];
    const onLeadSend: Array<() => void> = [];
    const onWorkerCreated: Array<() => void> = [];
    const archivedIds: string[] = [];
    const archivedWorkspaceIds: string[] = [];
    const createdRoles: string[] = [];
    let leadMetadata: Record<string, unknown> = {
      "orchestrator.team": {
        locale: "en",
        workflow: { pattern: "lead", parallel: 3, companionReview: opts?.companionReview ?? false },
      },
    };
    const leadState = {
      id: "lead-1",
      workspaceId: "ws-1",
      cwd: repoDir,
      provider: "antigravity",
      model: "gemini-4-neon",
      archivedAt: null as string | null,
      get metadata() {
        return leadMetadata;
      },
    };

    let workerCounter = 0;
    const agents = new Map<string, ReturnType<typeof makeAgentHandle>>();

    function makeAgentHandle(id: string, isLead: boolean, finishPromise?: Promise<{ status: "idle"; lastMessage: string }>) {
      const state = isLead
        ? leadState
        : {
            id,
            workspaceId: "ws-1",
            cwd: repoDir,
            provider: "mistral-vibe",
            model: "deepseek-v4-1-flash-1017",
            archivedAt: null as string | null,
            metadata: {},
          };
      return {
        id,
        lastUsage: null,
        pendingPermissions: [],
        refresh: async () => undefined,
        current: () => state,
        waitForFinish: () => finishPromise ?? Promise.resolve({ status: "idle" as const, lastMessage: "OK" }),
        run: async () => ({ status: "idle" as const, lastMessage: "OK" }),
        send: async (text: string) => {
          if (isLead) {
            leadSent.push(text);
            while (onLeadSend.length > 0) onLeadSend.shift()?.();
          }
        },
        setMetadata: async (patch: Record<string, unknown>) => {
          if (isLead) leadMetadata = { ...leadMetadata, ...patch };
        },
        archive: async () => {
          state.archivedAt = new Date().toISOString();
          archivedIds.push(id);
        },
        timeline: {
          refetch: async () => ({ entries: [] }),
          append: async () => undefined,
        },
      };
    }

    agents.set("lead-1", makeAgentHandle("lead-1", true));

    const paseo = {
      providers: {
        listAvailable: async () => ({
          providers: [
            { provider: "antigravity", available: true, reason: null },
            { provider: "mistral-vibe", available: true, reason: null },
          ],
        }),
        listModels: async (provider: string) => ({
          models:
            provider === "mistral-vibe"
              ? [{ id: "deepseek-v4-1-flash-1017", label: "DeepSeek V4.1" }]
              : [{ id: "gemini-4-neon", label: "Gemini 4 Neon" }],
        }),
        listModes: async () => ({ modes: [{ id: "auto-approve", label: "Auto Approve" }] }),
      },
      workspaces: {
        archive: async (wsId: string) => {
          archivedWorkspaceIds.push(wsId);
          return { error: null };
        },
        ref: (wsId: string) => ({
          id: wsId,
          refresh: async () => ({ id: wsId, workspaceDirectory: repoDir }),
          agents: {
            create: async (req: { labels?: Record<string, string> }) => {
              workerCounter += 1;
              const id = `worker-${workerCounter}`;
              const roleLabel = req.labels?.["orchestrator.role"];
              if (roleLabel) createdRoles.push(roleLabel);
              const slot = req.labels?.["orchestrator.slot"];
              const turnPromise = behavior(slot, workerCounter).then((res) => ({
                status: "idle" as const,
                lastMessage: res.text,
              }));
              const handle = makeAgentHandle(id, false, turnPromise);
              agents.set(id, handle);
              while (onWorkerCreated.length > 0) onWorkerCreated.shift()?.();
              return handle;
            },
          },
        }),
      },
      agents: {
        ref: (id: string) => agents.get(id) ?? makeAgentHandle(id, false),
      },
    } as unknown as PaseoApi;

    return {
      engine: new Engine(settings, store),
      store,
      paseo,
      leadSent,
      archivedIds,
      archivedWorkspaceIds,
      createdRoles,
      waitForWorkerCreated: () =>
        workerCounter > 0
          ? Promise.resolve()
          : new Promise<void>((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error("Timed out waiting for worker creation")), 5000);
              onWorkerCreated.push(() => {
                clearTimeout(timer);
                resolve();
              });
            }),
      waitForSend: () =>
        leadSent.length > 0
          ? Promise.resolve()
          : new Promise<void>((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error("Timed out waiting for lead.send")), 5000);
              onLeadSend.push(() => {
                clearTimeout(timer);
                resolve();
              });
            }),
    };
  }

  it("delegate with wait: true returns enriched report + inline git diff directly without duplicate lead.send", async () => {
    const repoDir = await initRepo({ "a.txt": "before\n" });
    const { engine, paseo, leadSent } = makeHarness(repoDir, async () => {
      await writeFile(join(repoDir, "a.txt"), "after\n");
      return { ok: true, text: "Updated a.txt" };
    });

    const result = await engine.delegate("lead-1", "Update a.txt", paseo, { wait: true });
    assert.ok(result.includes("Updated a.txt"));
    assert.ok(result.includes("+after"));
    assert.ok(result.includes("Review the diff above before going on."));
    assert.equal(leadSent.length, 0);
  });

  it("waitDelegates consolidates parallel slot results with scoped diffs in one return and zero lead.send", async () => {
    const repoDir = await initRepo({ "a.txt": "a0\n", "b.txt": "b0\n" });
    const { engine, paseo, leadSent } = makeHarness(repoDir, async (slot) => {
      await new Promise((resolve) => setTimeout(resolve, slot === "slot-a" ? 30 : 10));
      if (slot === "slot-a") await writeFile(join(repoDir, "a.txt"), "a1\n");
      if (slot === "slot-b") await writeFile(join(repoDir, "b.txt"), "b1\n");
      return { ok: true, text: `Finished ${slot}` };
    });

    const launchA = await engine.delegate("lead-1", "Edit a", paseo, { slot: "slot-a", wait: false, files: ["a.txt"] });
    const launchB = await engine.delegate("lead-1", "Edit b", paseo, { slot: "slot-b", wait: false, files: ["b.txt"] });
    assert.ok(launchA.includes("slot-a") && launchB.includes("slot-b"));

    const consolidated = await engine.waitDelegates("lead-1", paseo);
    assert.ok(consolidated.includes("Consolidated report for 2 sidekick tasks:"));
    assert.ok(consolidated.includes("Checkout changes (scoped to: a.txt):"));
    assert.ok(consolidated.includes("Checkout changes (scoped to: b.txt):"));
    assert.ok(consolidated.includes("+a1") && consolidated.includes("+b1"));
    assert.equal(leadSent.length, 0);
  });

  it("coalesces parallel async sidekick finishes into one single lead.send wake-up", async () => {
    const repoDir = await initRepo({ "a.txt": "a0\n", "b.txt": "b0\n" });
    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((r) => {
      releaseA = r;
    });
    const gateB = new Promise<void>((r) => {
      releaseB = r;
    });
    const { engine, paseo, leadSent, waitForSend } = makeHarness(repoDir, async (slot) => {
      if (slot === "slot-a") {
        await gateA;
        await writeFile(join(repoDir, "a.txt"), "a2\n");
      } else {
        await gateB;
        await writeFile(join(repoDir, "b.txt"), "b2\n");
      }
      return { ok: true, text: `Done ${slot}` };
    });

    await engine.delegate("lead-1", "Task A", paseo, { slot: "slot-a" });
    await engine.delegate("lead-1", "Task B", paseo, { slot: "slot-b" });

    releaseA();
    await new Promise((resolve) => setTimeout(resolve, 600));
    // Slot B is still running, so slot A stays buffered without waking the lead yet.
    assert.equal(leadSent.length, 0);

    releaseB();
    await waitForSend();
    assert.equal(leadSent.length, 1);
    assert.ok(leadSent[0].includes("Consolidated report for 2 sidekick tasks:"));
    assert.ok(leadSent[0].includes("Done slot-a") && leadSent[0].includes("Done slot-b"));
  });

  it("cancelDelegates aborts active slot, archives agent, and suppresses completion messages", async () => {
    const repoDir = await initRepo({ "a.txt": "a0\n" });
    let release!: () => void;
    const stuck = new Promise<void>((r) => {
      release = r;
    });
    const { engine, paseo, leadSent, archivedIds, waitForWorkerCreated } = makeHarness(repoDir, async () => {
      await stuck;
      return { ok: true, text: "Late answer" };
    });

    await engine.delegate("lead-1", "Slow task", paseo, { slot: "slow" });
    await waitForWorkerCreated();
    const cancelledMsg = await engine.cancelDelegates("lead-1", paseo, "slow");
    assert.ok(cancelledMsg.includes("slow"));
    assert.equal(archivedIds.length, 1);

    release();
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(leadSent.length, 0);
  });

  it("flushes buffered slot reports when filtered waitDelegates or cancelDelegates consumes the last async slot", async () => {
    const repoDir = await initRepo({ "a.txt": "a0\n", "b.txt": "b0\n" });
    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((r) => {
      releaseA = r;
    });
    const gateB = new Promise<void>((r) => {
      releaseB = r;
    });
    const { engine, paseo, leadSent, waitForSend } = makeHarness(repoDir, async (slot) => {
      if (slot === "slot-a") await gateA;
      else await gateB;
      return { ok: true, text: `Done ${slot}` };
    });

    await engine.delegate("lead-1", "Task A", paseo, { slot: "slot-a", wait: false });
    await engine.delegate("lead-1", "Task B", paseo, { slot: "slot-b", wait: false });

    releaseA();
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(leadSent.length, 0);

    // Filtered wait only consumes slot-b; slot-a's buffered report must flush instead of staying stranded.
    const waitB = engine.waitDelegates("lead-1", paseo, { slots: ["slot-b"] });
    await waitForSend();
    assert.equal(leadSent.length, 1);
    assert.ok(leadSent[0].includes("Done slot-a"));

    releaseB();
    const resB = await waitB;
    assert.ok(resB.includes("Done slot-b"));
    assert.equal(leadSent.length, 1);
  });

  it("flushes buffered slot reports when filtered cancelDelegates stops the last active slot", async () => {
    const repoDir = await initRepo({ "a.txt": "a0\n", "b.txt": "b0\n" });
    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((r) => {
      releaseA = r;
    });
    const gateB = new Promise<void>((r) => {
      releaseB = r;
    });
    const { engine, paseo, leadSent, waitForSend } = makeHarness(repoDir, async (slot) => {
      if (slot === "slot-a") await gateA;
      else await gateB;
      return { ok: true, text: `Done ${slot}` };
    });

    await engine.delegate("lead-1", "Task A", paseo, { slot: "slot-a", wait: false });
    await engine.delegate("lead-1", "Task B", paseo, { slot: "slot-b", wait: false });

    releaseA();
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert.equal(leadSent.length, 0);

    await engine.cancelDelegates("lead-1", paseo, "slot-b");
    await waitForSend();
    assert.equal(leadSent.length, 1);
    assert.ok(leadSent[0].includes("Done slot-a"));
    releaseB();
  });

  it("returns cancelled status when an in-flight wait: true delegate is cancelled", async () => {
    const repoDir = await initRepo({ "a.txt": "a0\n" });
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { engine, paseo, waitForWorkerCreated } = makeHarness(repoDir, async () => {
      await gate;
      return { ok: true, text: "Unreachable" };
    });

    const waiting = engine.delegate("lead-1", "Wait task", paseo, { slot: "w1", wait: true });
    await waitForWorkerCreated();
    await engine.cancelDelegates("lead-1", paseo, "w1");
    const reply = await waiting;
    assert.match(reply, /Cancelled|w1/);
    release();
  });

  it("scopes plannerRunStatus and managePlannerRun strictly to runs owned by the planner", async () => {
    const repoDir = await initRepo({ "a.txt": "a0\n" });
    const { engine, store, paseo } = makeHarness(repoDir, async () => ({ ok: true, text: "OK" }));
    const gitDir = await commonDir(repoDir);
    const makeRun = (id: string, plannerAgentId: string, status: Run["status"]): Run => ({
      id,
      workspaceId: "ws-1",
      repoDir,
      gitDir,
      request: `Request ${id}`,
      planOnly: true,
      origin: "composer",
      locale: "en",
      status,
      roles: { planner: LEGACY_PROFILES[0], implementer: LEGACY_PROFILES[1], reviewer: LEGACY_PROFILES[1] },
      plannerAgentId,
      plan: null,
      baseRef: "main",
      integration: null,
      tasks: [],
      error: null,
      notes: [],
      cleanedAt: null,
      pullRequestUrl: null,
      mergedAt: null,
      planReview: null,
      finalReview: null,
      usage: {},
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:00:00.000Z",
    });
    await store.save(makeRun("run-mine-1111", "planner-A", "plan_ready"));
    await store.save(makeRun("run-mine-2222", "planner-A", "plan_ready"));
    await store.save(makeRun("run-other-2222", "planner-B", "plan_ready"));

    const ownStatus = await engine.plannerRunStatus("planner-A", "ws-1", paseo);
    assert.ok(ownStatus.includes("run-mine-1111"));
    assert.ok(!ownStatus.includes("run-other-2222"));

    await assert.rejects(engine.plannerRunStatus("planner-A", "ws-1", paseo, "run-other-2222"), /not found/i);
    await assert.rejects(engine.plannerRunStatus("planner-A", "ws-1", paseo, "run-m"), /not found/i);
    await assert.rejects(engine.plannerRunStatus("planner-A", "ws-1", paseo, "run-mine-"), /not found/i);

    const cancelled = await engine.managePlannerRun("planner-A", "ws-1", "cancel", paseo, "run-mine-1111");
    assert.ok(cancelled.includes("run-mine"));
    assert.equal(store.get("run-mine-1111").status, "cancelled");
    assert.equal(store.get("run-mine-2222").status, "plan_ready");
    assert.equal(store.get("run-other-2222").status, "plan_ready");
  });

  it("waitDelegates({ block: false }) snapshots active and buffered slots without draining or blocking", async () => {
    const repoDir = await initRepo({ "a.txt": "a0\n", "b.txt": "b0\n" });
    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((r) => {
      releaseA = r;
    });
    const gateB = new Promise<void>((r) => {
      releaseB = r;
    });
    const { engine, paseo, leadSent } = makeHarness(repoDir, async (slot) => {
      if (slot === "slot-a") await gateA;
      else await gateB;
      return { ok: true, text: `Done ${slot}` };
    });

    await engine.delegate("lead-1", "Task A", paseo, { slot: "slot-a", wait: false });
    await engine.delegate("lead-1", "Task B", paseo, { slot: "slot-b", wait: false });
    releaseA();

    let snap = "";
    for (let i = 0; i < 30; i += 1) {
      snap = await engine.waitDelegates("lead-1", paseo, { block: false });
      if (snap.includes("Buffered [slot-a]: finished report waiting")) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(snap.includes("Active [slot-b]"));
    assert.ok(snap.includes("Buffered [slot-a]: finished report waiting"));
    assert.equal(leadSent.length, 0);

    releaseB();
    const drained = await engine.waitDelegates("lead-1", paseo);
    assert.ok(drained.includes("Done slot-a") && drained.includes("Done slot-b"));
  });

  it("skips companionReview when a sidekick stops with BLOCKED:", async () => {
    const repoDir = await initRepo({ "a.txt": "a0\n" });
    const { engine, paseo, createdRoles } = makeHarness(
      repoDir,
      async () => {
        await writeFile(join(repoDir, "a.txt"), "partial\n");
        return { ok: true, text: "BLOCKED: Need API contract decision" };
      },
      { companionReview: true },
    );

    const report = await engine.delegate("lead-1", "Implement API", paseo, { slot: "api", wait: true });
    assert.ok(report.includes("is BLOCKED and needs your decision:"));
    assert.deepEqual(createdRoles, ["sidekick"]);
  });

  it("managePlannerRun(action='cleanup') archives uncleaned terminal run workspaces owned by planner", async () => {
    const repoDir = await initRepo({ "a.txt": "a0\n" });
    const { engine, store, paseo, archivedWorkspaceIds } = makeHarness(repoDir, async () => ({ ok: true, text: "OK" }));
    const gitDir = await commonDir(repoDir);
    await store.save({
      id: "run-done-9999",
      workspaceId: "ws-1",
      repoDir,
      gitDir,
      request: "Done run",
      planOnly: false,
      origin: "composer",
      locale: "en",
      status: "done",
      roles: { planner: LEGACY_PROFILES[0], implementer: LEGACY_PROFILES[1], reviewer: LEGACY_PROFILES[1] },
      plannerAgentId: "planner-A",
      plan: null,
      baseRef: "main",
      integration: { workspaceId: "ws-int-99", branch: "orchestrator/done", directory: repoDir },
      tasks: [],
      error: null,
      notes: [],
      cleanedAt: null,
      pullRequestUrl: null,
      mergedAt: null,
      planReview: null,
      finalReview: null,
      usage: {},
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:05:00.000Z",
    });

    const msg = await engine.managePlannerRun("planner-A", "ws-1", "cleanup", paseo);
    assert.ok(msg.includes("Cleaned up 1"));
    assert.deepEqual(archivedWorkspaceIds, ["ws-int-99"]);
    assert.ok(store.get("run-done-9999").cleanedAt !== null);
  });
});
