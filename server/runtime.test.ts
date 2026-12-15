import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { PluginSettings } from "@getpaseo/plugin/server";
import { formatIssues, stripAccents } from "../shared/format";
import { localeOf } from "../shared/locale";
import { LEGACY_PROFILES, orchestratorSettings, parseModelRef, workflowOf, type ScopeEnforcement } from "../shared/settings";
import { canRetry, toRunCard, type Run, type TaskState } from "../shared/run";
import type { UsageSnapshot } from "../shared/usage";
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
    tokens: 0,
    handoff: null,
    baseSha: null,
    replayedFiles: [],
    questions: 0,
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
    usage: {}, planReview: null, integrationVerify: null, finalReview: null,
    dispatchPaused: false,
    needsReconciliation: false,
    steering: [],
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
  after(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))));

  const gitExec = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();

  async function initRepo(initialFiles: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "orchestrator-engine-"));
    dirs.push(dir);
    gitExec(dir, "init", "--initial-branch=main");
    gitExec(dir, "config", "user.name", "Test");
    gitExec(dir, "config", "user.email", "test@example.com");
    gitExec(dir, "config", "core.autocrlf", "false");
    for (const [name, content] of Object.entries(initialFiles)) await writeFile(join(dir, name), content);
    gitExec(dir, "add", "-A");
    gitExec(dir, "commit", "-m", "initial");
    return dir;
  }

  type BehaviorResult = { ok: boolean; text: string; error?: string; usage?: UsageSnapshot };
  type BehaviorMeta = { cwd: string; prompt?: string; provider?: string; model?: string; agentId?: string };

  function makeHarness(
    repoDir: string,
    behavior: (slot: string | undefined, seq: number, meta?: BehaviorMeta) => Promise<BehaviorResult>,
    opts?: {
      companionReview?: boolean;
      parallel?: number;
      fixRounds?: number;
      escalate?: boolean;
      backgroundWorkers?: boolean;
      runVerifyCommand?: boolean;
      integrationVerifyCommand?: string;
      scopeEnforcement?: ScopeEnforcement;
      maxTaskTokens?: number;
      maxRunTokens?: number;
      fallbacks?: { planner?: string[]; implementer?: string[]; reviewer?: string[] };
      now?: () => number;
    },
  ) {
    const store = new RunStore();
    const settings = {
      read: async () => ({
        status: "ready" as const,
        values: orchestratorSettings.schema.parse({
          backgroundWorkers: opts?.backgroundWorkers ?? true,
          runVerifyCommand: opts?.runVerifyCommand ?? false,
          integrationVerifyCommand: opts?.integrationVerifyCommand ?? "",
          ...(opts?.fixRounds !== undefined ? { fixRounds: opts.fixRounds } : {}),
          ...(opts?.escalate !== undefined ? { escalate: opts.escalate } : {}),
          ...(opts?.scopeEnforcement !== undefined ? { scopeEnforcement: opts.scopeEnforcement } : {}),
          ...(opts?.maxTaskTokens !== undefined ? { maxTaskTokens: opts.maxTaskTokens } : {}),
          ...(opts?.maxRunTokens !== undefined ? { maxRunTokens: opts.maxRunTokens } : {}),
          ...(opts?.fallbacks ? { fallbacks: { planner: [], implementer: [], reviewer: [], ...opts.fallbacks } } : {}),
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
    const createdAgentReqs: Array<{
      workspaceId: string;
      background?: boolean;
      labels?: Record<string, string>;
      title?: string;
      provider?: string;
      model?: string;
    }> = [];
    const createdWorkspaceReqs: Array<{ id: string; background?: boolean; branchName?: string; directory: string }> = [];
    const workspaceDirs = new Map<string, string>([["ws-1", repoDir]]);
    let leadMetadata: Record<string, unknown> = {
      "orchestrator.team": {
        locale: "en",
        workflow: {
          pattern: "lead",
          parallel: opts?.parallel ?? 3,
          companionReview: opts?.companionReview ?? false,
          ...(opts?.backgroundWorkers !== undefined ? { backgroundWorkers: opts.backgroundWorkers } : {}),
        },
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
    let wsCounter = 1;
    const agents = new Map<string, ReturnType<typeof makeAgentHandle>>();

    function makeAgentHandle(
      id: string,
      isLead: boolean,
      finishPromise?: Promise<{ status: "idle" | "error"; lastMessage?: string; error?: string }>,
      wsId = "ws-1",
      agentModel = { provider: "mistral-vibe", model: "deepseek-v4-1-flash-1017" },
      initialStatus: "idle" | "running" | "error" | "closed" = finishPromise ? "running" : "idle",
      timelineEntries: Array<{ item: { type: "assistant_message"; text: string } }> = [],
    ) {
      const cwd = workspaceDirs.get(wsId) ?? repoDir;
      const state = isLead
        ? leadState
        : {
            id,
            workspaceId: wsId,
            cwd,
            provider: agentModel.provider,
            model: agentModel.model,
            status: initialStatus,
            archivedAt: null as string | null,
            metadata: {},
          };
      const trackedFinish = finishPromise?.then((result) => {
        if (!isLead && "status" in state) state.status = result.status;
        return result;
      });
      const handle = {
        id,
        lastUsage: null as UsageSnapshot | null,
        pendingPermissions: [],
        refresh: async () => undefined,
        current: () => state,
        waitForFinish: () => trackedFinish ?? Promise.resolve({ status: "idle" as const, lastMessage: "OK" }),
        run: async (text: string) => {
          const res = await behavior("reused", workerCounter, {
            cwd: workspaceDirs.get(wsId) ?? repoDir,
            prompt: text,
            provider: state.provider,
            model: state.model,
            agentId: id,
          });
          if (res.usage) handle.lastUsage = res.usage;
          return res.ok
            ? { status: "idle" as const, lastMessage: res.text }
            : { status: "error" as const, error: res.error ?? res.text };
        },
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
          refetch: async () => ({ entries: timelineEntries }),
          append: async () => undefined,
        },
      };
      return handle;
    }

    agents.set("lead-1", makeAgentHandle("lead-1", true));

    const paseo = {
      providers: {
        listAvailable: async () => ({
          providers: [
            { provider: "antigravity", available: true, reason: null },
            { provider: "mistral-vibe", available: true, reason: null },
            { provider: "opencode", available: true, reason: null },
          ],
        }),
        listModels: async (provider: string) => ({
          models:
            provider === "mistral-vibe"
              ? [{ id: "deepseek-v4-1-flash-1017", label: "DeepSeek V4.1" }]
              : provider === "opencode"
                ? [{ id: "opencode/hy4-flash-free", label: "Hy4 Flash" }]
                : [{ id: "gemini-4-neon", label: "Gemini 4 Neon" }],
        }),
        listModes: async () => ({ modes: [{ id: "auto-approve", label: "Auto Approve" }] }),
      },
      workspaces: {
        create: async (req: {
          source: { kind: "worktree"; cwd: string; action?: "branch-off" | "checkout"; refName?: string; branchName?: string; worktreeSlug?: string };
          background?: boolean;
        }) => {
          wsCounter += 1;
          const wsId = `ws-${wsCounter}`;
          const wtDir = join(await mkdtemp(join(tmpdir(), "orchestrator-rt-wt-")), req.source.worktreeSlug ?? wsId);
          dirs.push(wtDir);
          if (req.source.action === "checkout" && req.source.refName) {
            gitExec(req.source.cwd, "worktree", "add", wtDir, req.source.refName);
          } else {
            gitExec(req.source.cwd, "worktree", "add", "-b", req.source.branchName ?? wsId, wtDir, req.source.refName ?? "HEAD");
          }
          workspaceDirs.set(wsId, wtDir);
          createdWorkspaceReqs.push({ id: wsId, background: req.background, branchName: req.source.branchName, directory: wtDir });
          return {
            id: wsId,
            directory: wtDir,
            refresh: async () => ({ id: wsId, workspaceDirectory: wtDir }),
            agents: {
              create: async (agentReq: {
                config?: { provider?: string; model?: string };
                labels?: Record<string, string>;
                background?: boolean;
                title?: string;
                prompt?: string;
              }) => {
                workerCounter += 1;
                const seq = workerCounter;
                const id = `worker-${seq}`;
                const parsedRef = agentReq.config?.provider ? parseModelRef(agentReq.config.provider) : null;
                const provider = parsedRef?.provider ?? "mistral-vibe";
                const model = parsedRef?.model ?? "deepseek-v4-1-flash-1017";
                createdAgentReqs.push({
                  workspaceId: wsId,
                  background: agentReq.background,
                  labels: agentReq.labels,
                  title: agentReq.title,
                  provider,
                  model,
                });
                const roleLabel = agentReq.labels?.["orchestrator.role"];
                if (roleLabel) createdRoles.push(roleLabel);
                const slot = agentReq.labels?.["orchestrator.slot"];
                let handle!: ReturnType<typeof makeAgentHandle>;
                const turnPromise = behavior(slot, seq, { cwd: wtDir, prompt: agentReq.prompt, provider, model, agentId: id }).then((res) => {
                  if (res.usage) handle.lastUsage = res.usage;
                  return res.ok
                    ? { status: "idle" as const, lastMessage: res.text }
                    : { status: "error" as const, error: res.error ?? res.text };
                });
                handle = makeAgentHandle(id, false, turnPromise, wsId, { provider, model });
                agents.set(id, handle);
                while (onWorkerCreated.length > 0) onWorkerCreated.shift()?.();
                return handle;
              },
            },
          };
        },
        archive: async (wsId: string) => {
          archivedWorkspaceIds.push(wsId);
          const wtDir = workspaceDirs.get(wsId);
          if (wtDir && wsId !== "ws-1") {
            try {
              gitExec(repoDir, "worktree", "remove", "--force", wtDir);
            } catch {
              // Best-effort worktree removal on Windows locks.
            }
          }
          return { error: null };
        },
        ref: (wsId: string) => ({
          id: wsId,
          directory: workspaceDirs.get(wsId) ?? repoDir,
          refresh: async () => ({ id: wsId, workspaceDirectory: workspaceDirs.get(wsId) ?? repoDir }),
          agents: {
            create: async (req: {
              config?: { provider?: string; model?: string };
              labels?: Record<string, string>;
              background?: boolean;
              title?: string;
              prompt?: string;
            }) => {
              workerCounter += 1;
              const seq = workerCounter;
              const id = `worker-${seq}`;
              const parsedRef = req.config?.provider ? parseModelRef(req.config.provider) : null;
              const provider = parsedRef?.provider ?? "mistral-vibe";
              const model = parsedRef?.model ?? "deepseek-v4-1-flash-1017";
              createdAgentReqs.push({
                workspaceId: wsId,
                background: req.background,
                labels: req.labels,
                title: req.title,
                provider,
                model,
              });
              const roleLabel = req.labels?.["orchestrator.role"];
              if (roleLabel) createdRoles.push(roleLabel);
              const slot = req.labels?.["orchestrator.slot"];
              const dir = workspaceDirs.get(wsId) ?? repoDir;
              let handle!: ReturnType<typeof makeAgentHandle>;
              const turnPromise = behavior(slot, seq, { cwd: dir, prompt: req.prompt, provider, model, agentId: id }).then((res) => {
                if (res.usage) handle.lastUsage = res.usage;
                return res.ok
                  ? { status: "idle" as const, lastMessage: res.text }
                  : { status: "error" as const, error: res.error ?? res.text };
              });
              handle = makeAgentHandle(id, false, turnPromise, wsId, { provider, model });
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
      engine: new Engine(settings, store, opts?.now),
      store,
      paseo,
      leadSent,
      archivedIds,
      archivedWorkspaceIds,
      createdRoles,
      createdAgentReqs,
      createdWorkspaceReqs,
      getLeadMetadata: () => leadMetadata,
      setLeadMetadata: (next: Record<string, unknown>) => {
        leadMetadata = next;
      },
      workerCount: () => workerCounter,
      registerWorkspace: (wsId: string, dir: string) => {
        workspaceDirs.set(wsId, dir);
      },
      registerAgent: (
        id: string,
        optsAgent?: {
          wsId?: string;
          status?: "idle" | "running" | "error" | "closed";
          finishPromise?: Promise<{ status: "idle" | "error"; lastMessage?: string; error?: string }>;
          entries?: Array<{ item: { type: "assistant_message"; text: string } }>;
        },
      ) => {
        const handle = makeAgentHandle(
          id,
          false,
          optsAgent?.finishPromise,
          optsAgent?.wsId ?? "ws-1",
          undefined,
          optsAgent?.status,
          optsAgent?.entries ?? [],
        );
        agents.set(id, handle);
        return handle;
      },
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
      integrationVerify: null,
      finalReview: null,
      usage: {},
      dispatchPaused: false,
      needsReconciliation: false,
      steering: [],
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
      integrationVerify: null,
      finalReview: null,
      usage: {},
      dispatchPaused: false,
      needsReconciliation: false,
      steering: [],
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:05:00.000Z",
    });

    const msg = await engine.managePlannerRun("planner-A", "ws-1", "cleanup", paseo);
    assert.ok(msg.includes("Cleaned up 1"));
    assert.deepEqual(archivedWorkspaceIds, ["ws-int-99"]);
    assert.ok(store.get("run-done-9999").cleanedAt !== null);
  });

  it("#20 & #21: spawns background workers by default, toggles off when configured, and reuses bounded lead pool across distinct slot names", async () => {
    const repoDir = await initRepo({ "a.txt": "0\n" });
    const { engine, paseo, createdAgentReqs, workerCount } = makeHarness(
      repoDir,
      async (_slot, _seq, meta) => {
        if (meta?.prompt?.includes("b.txt")) await writeFile(join(repoDir, "b.txt"), "1\n");
        return { ok: true, text: "Done" };
      },
      { parallel: 2 },
    );

    // 4 sequential delegations with completely distinct logical slot names must reuse just 1 pooled agent.
    for (const slotName of ["auth", "api", "tests", "docs"]) {
      const rep = await engine.delegate("lead-1", `Update ${slotName}`, paseo, { slot: slotName, wait: true });
      assert.ok(rep.includes("Done"));
    }
    assert.equal(workerCount(), 1);
    assert.equal(createdAgentReqs[0].background, true);

    // Two concurrent slots use pool-1 and pool-2 (capped at 2); a 3rd distinct slot reuses one once idle.
    let rel1!: () => void;
    let rel2!: () => void;
    const g1 = new Promise<void>((r) => {
      rel1 = r;
    });
    const g2 = new Promise<void>((r) => {
      rel2 = r;
    });
    const repo2 = await initRepo({ "x.txt": "0\n" });
    const h2 = makeHarness(
      repo2,
      async (slot) => {
        if (slot === "first") await g1;
        else if (slot === "second") await g2;
        return { ok: true, text: `Result ${slot ?? "reused"}` };
      },
      { parallel: 2, backgroundWorkers: false },
    );
    await h2.engine.delegate("lead-1", "One", h2.paseo, { slot: "first", wait: false });
    await h2.engine.delegate("lead-1", "Two", h2.paseo, { slot: "second", wait: false });
    for (let i = 0; i < 40 && h2.workerCount() < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(h2.workerCount(), 2);
    assert.equal(h2.createdAgentReqs[0].background, false);
    assert.equal(h2.createdAgentReqs[1].background, false);
    rel1();
    rel2();
    await h2.engine.waitDelegates("lead-1", h2.paseo);

    const third = await h2.engine.delegate("lead-1", "Three", h2.paseo, { slot: "third", wait: true });
    assert.ok(third.includes("Result"));
    assert.equal(h2.workerCount(), 2);
  });

  it("hands each sidekick report to the lead exactly once, even to concurrent waits or a wait the lead gave up", async () => {
    const repoDir = await initRepo({ "a.txt": "0\n" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The pooled sidekick is reused for the second brief, so the brief, not the slot, says which one is slow.
    const { engine, paseo, leadSent, waitForSend } = makeHarness(repoDir, async (_slot, _seq, meta) => {
      const slow = meta?.prompt?.includes("Slow") ?? false;
      if (slow) await gate;
      return { ok: true, text: slow ? "Report of gated" : "Report of quick" };
    });

    // Two waits at once: the finished report reaches only one of them.
    await engine.delegate("lead-1", "Quick", paseo, { slot: "quick", wait: false });
    const [w1, w2] = await Promise.all([engine.waitDelegates("lead-1", paseo), engine.waitDelegates("lead-1", paseo)]);
    assert.equal([w1, w2].filter((reply) => reply.includes("Report of quick")).length, 1, `${w1}\n---\n${w2}`);

    // A wait whose turn is interrupted hands the report back: it reaches the lead as a message.
    await engine.delegate("lead-1", "Slow", paseo, { slot: "gated", wait: false });
    const controller = new AbortController();
    const waiting = engine.waitDelegates("lead-1", paseo, { signal: controller.signal });
    controller.abort();
    await waiting;
    release();
    await waitForSend();
    assert.ok(leadSent.some((message) => message.includes("Report of gated")), leadSent.join("\n---\n"));
    assert.equal(leadSent.filter((message) => message.includes("Report of quick")).length, 0);
  });

  it("#23: delegate with worktree: true isolates parallel sidekicks, applies clean patches back, preserves conflicts on branch, and cleans up", async () => {
    const repoDir = await initRepo({ "a.txt": "base\n", "b.txt": "base\n" });
    const { engine, paseo, createdWorkspaceReqs, archivedWorkspaceIds, archivedIds } = makeHarness(repoDir, async (slot, _seq, meta) => {
      const target = meta!.cwd;
      if (slot === "wt-a") await writeFile(join(target, "a.txt"), "from wt-a\n");
      if (slot === "wt-b") await writeFile(join(target, "b.txt"), "from wt-b\n");
      if (slot === "wt-conflict") {
        await writeFile(join(target, "a.txt"), "conflicting edit\n");
        // The lead's checkout moves on while the sidekick works: its patch no longer applies.
        await writeFile(join(repoDir, "a.txt"), "main diverged meanwhile\n");
      }
      if (slot === "wt-sees") {
        const seen = await readFile(join(target, "a.txt"), "utf8");
        await writeFile(join(target, "c.txt"), "new\n");
        return { ok: true, text: `saw ${seen.trim()}` };
      }
      return { ok: true, text: `Done ${slot}` };
    });

    await engine.delegate("lead-1", "Edit a in worktree", paseo, { slot: "wt-a", wait: false, worktree: true });
    await engine.delegate("lead-1", "Edit b in worktree", paseo, { slot: "wt-b", wait: false, worktree: true });
    const combined = await engine.waitDelegates("lead-1", paseo);
    assert.ok(combined.includes("Isolated worktree changes were applied cleanly to this checkout."));
    assert.equal(await readFile(join(repoDir, "a.txt"), "utf8"), "from wt-a\n");
    assert.equal(await readFile(join(repoDir, "b.txt"), "utf8"), "from wt-b\n");
    assert.equal(createdWorkspaceReqs.length, 2);
    assert.ok(createdWorkspaceReqs.every((w) => w.background === true));
    assert.equal(archivedWorkspaceIds.length, 2);
    assert.equal(archivedIds.length, 2);

    // A worktree slot starts from the lead's checkout as it is, uncommitted edits included, and its patch applies back.
    await writeFile(join(repoDir, "a.txt"), "lead uncommitted\n");
    const sees = await engine.delegate("lead-1", "Look at a", paseo, { slot: "wt-sees", wait: true, worktree: true });
    assert.ok(sees.includes("saw lead uncommitted"), sees);
    assert.ok(sees.includes("Isolated worktree changes were applied cleanly to this checkout."), sees);
    assert.equal(await readFile(join(repoDir, "c.txt"), "utf8"), "new\n");
    assert.equal(await readFile(join(repoDir, "a.txt"), "utf8"), "lead uncommitted\n");
    assert.equal(gitExec(repoDir, "branch", "--list", "orchestrator/sidekick-base-*"), "", "the snapshot branch is deleted");

    // The lead's checkout diverging during the slot's work keeps the slot's patch on its own branch.
    const conflictRep = await engine.delegate("lead-1", "Conflict in worktree", paseo, { slot: "wt-conflict", wait: true, worktree: true });
    assert.ok(conflictRep.includes("conflicted with this checkout; they were preserved as the last commit of branch"), conflictRep);
    assert.equal(await readFile(join(repoDir, "a.txt"), "utf8"), "main diverged meanwhile\n");
    // That last commit holds the slot's work alone, on top of the snapshot of the lead's checkout.
    const keptBranch = /branch "([^"]+)"/.exec(conflictRep)![1];
    assert.equal(gitExec(repoDir, "diff", "--name-only", `${keptBranch}~1`, keptBranch), "a.txt");
    assert.equal(gitExec(repoDir, "show", `${keptBranch}:a.txt`), "conflicting edit");
    assert.equal(archivedWorkspaceIds.length, 4);
  });

  it("#22, #25 & #26: runs deterministic task.verify, eagerly archives workers, and verifies post-merge integration before delivery", async () => {
    const repoDir = await initRepo({ "app.txt": "v0\n" });

    let implTurns = 0;
    const reviewPrompts: string[] = [];
    let integrationPhase = 0;

    const { engine, store, paseo, archivedIds, createdAgentReqs, createdWorkspaceReqs, leadSent, waitForSend, getLeadMetadata, setLeadMetadata } = makeHarness(
      repoDir,
      async (_slot, _seq, meta) => {
        const prompt = meta?.prompt ?? "";
        const cwd = meta?.cwd ?? repoDir;
        if (prompt.includes("post-merge integration verification")) {
          integrationPhase += 1;
          await writeFile(join(cwd, "fixed-integration.txt"), "ok\n");
          return { ok: true, text: "Fixed integration issue" };
        }
        if (prompt.includes("final review of a whole plan") || prompt.includes("judges the whole change")) {
          return { ok: true, text: '```json\n{"verdict":"OK","findings":[]}\n```' };
        }
        if (prompt.includes("You are the reviewer.")) {
          reviewPrompts.push(prompt);
          return { ok: true, text: '```json\n{"verdict":"OK","findings":[]}\n```' };
        }
        implTurns += 1;
        await writeFile(join(cwd, "app.txt"), `v${implTurns}\n`);
        return { ok: true, text: `Impl turn ${implTurns}` };
      },
      {
        runVerifyCommand: true,
        integrationVerifyCommand: `node -e "const fs = require('fs'); process.exit(fs.existsSync('fixed-integration.txt') ? 0 : 1)"`,
      },
    );

    setLeadMetadata({
      "orchestrator.team": {
        ...((getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        workflow: {
          pattern: "delegate",
          autoStart: true,
          review: true,
          freshReviewer: true,
          fixRounds: 2,
          runVerifyCommand: true,
          integrationVerifyCommand: `node -e "const fs = require('fs'); process.exit(fs.existsSync('fixed-integration.txt') ? 0 : 1)"`,
        },
      },
    });

    const plan = {
      goal: "Test verify gates",
      decisions: [],
      tasks: [
        {
          id: "t1",
          title: "Write app and pass verify",
          files: ["app.txt"],
          instructions: "Update app.txt",
          verify: `node -e "const fs=require('fs'); fs.writeFileSync('verify-artifact.tmp','noise'); process.exit(fs.readFileSync('app.txt','utf8').includes('v2') ? 0 : 1)"`,
          dependsOn: [],
          acceptance: ["app.txt holds v2"],
        },
      ],
      acceptance: [],
      outOfScope: [],
    };

    const run = await engine.proposePlan("lead-1", plan, paseo, true);
    const deadline = Date.now() + 15_000;
    while (store.get(run.id).status !== "done" && store.get(run.id).status !== "failed") {
      if (Date.now() > deadline) throw new Error("Timed out waiting for orchestrator run");
      await new Promise((r) => setTimeout(r, 50));
    }

    const finished = store.get(run.id);
    await waitForSend();
    assert.equal(finished.status, "done");
    assert.equal(implTurns, 2);
    assert.equal(reviewPrompts.length, 1);
    assert.ok(reviewPrompts[0].includes("Automated verification passed"));
    assert.equal(integrationPhase, 1);
    assert.equal(finished.integrationVerify?.status, "fixed");
    assert.equal(existsSync(join(finished.integration!.directory, "verify-artifact.tmp")), false);
    assert.ok(createdWorkspaceReqs.every((w) => w.background === true));
    assert.ok(createdAgentReqs.every((a) => a.background === true));
    assert.equal(archivedIds.length, createdAgentReqs.length);
    assert.ok(leadSent.length >= 1);
  });

  it("#26: marks integrationVerify as remaining and run as failed when integration fixer cannot fix verification", async () => {
    const repoDir = await initRepo({ "app.txt": "v0\n" });
    const { engine, store, paseo, getLeadMetadata, setLeadMetadata, waitForSend } = makeHarness(
      repoDir,
      async (_slot, _seq, meta) => {
        const cwd = meta?.cwd ?? repoDir;
        if (meta?.prompt?.includes("post-merge integration verification")) {
          await writeFile(join(cwd, "still-broken.txt"), "1\n");
          return { ok: true, text: "Tried fixing integration" };
        }
        if (meta?.prompt?.includes("You are the reviewer.")) {
          return { ok: true, text: '```json\n{"verdict":"OK","findings":[]}\n```' };
        }
        await writeFile(join(cwd, "app.txt"), "v1\n");
        return { ok: true, text: "Implemented app.txt" };
      },
      { integrationVerifyCommand: `node -e "process.exit(1)"` },
    );
    setLeadMetadata({
      "orchestrator.team": {
        ...((getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        workflow: {
          pattern: "delegate",
          autoStart: true,
          review: true,
          integrationVerifyCommand: `node -e "process.exit(1)"`,
        },
      },
    });
    const plan = {
      goal: "Fail integration verify",
      decisions: [],
      tasks: [
        {
          id: "t1",
          title: "Write app",
          files: ["app.txt"],
          instructions: "Write v1",
          verify: "true",
          dependsOn: [],
          acceptance: ["app.txt has v1"],
        },
      ],
      acceptance: [],
      outOfScope: [],
    };
    const run = await engine.proposePlan("lead-1", plan, paseo, true);
    const deadline = Date.now() + 15_000;
    while (store.get(run.id).status !== "done" && store.get(run.id).status !== "failed") {
      if (Date.now() > deadline) throw new Error("Timed out waiting for failing integration run");
      await new Promise((r) => setTimeout(r, 50));
    }
    await waitForSend();
    const failed = store.get(run.id);
    assert.equal(failed.status, "failed");
    assert.equal(failed.integrationVerify?.status, "remaining");
    assert.match(failed.error ?? "", /Post-merge integration verification failed/);

    // Clearing integrationVerifyCommand before retrying must reset stale integrationVerify and deliver cleanly.
    setLeadMetadata({
      "orchestrator.team": {
        ...((getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        workflow: { pattern: "delegate", autoStart: true, review: true, integrationVerifyCommand: "" },
      },
    });
    await engine.retry(run.id, paseo);
    const retryDeadline = Date.now() + 15_000;
    while (store.get(run.id).status === "running") {
      if (Date.now() > retryDeadline) throw new Error("Timed out waiting for integration retry");
      await new Promise((r) => setTimeout(r, 50));
    }
    const retriedDone = store.get(run.id);
    assert.equal(retriedDone.status, "done");
    assert.equal(retriedDone.integrationVerify, null);
  });

  it("#21 regression: cancelDelegates for a queued/idle alias sharing a busy pool worker does not archive the active worker", async () => {
    const repoDir = await initRepo({ "a.txt": "0\n" });
    let relA!: () => void;
    const gateA = new Promise<void>((r) => {
      relA = r;
    });
    const { engine, paseo, archivedIds } = makeHarness(
      repoDir,
      async (slot) => {
        if (slot === "slot-a") await gateA;
        return { ok: true, text: `Done ${slot ?? "reused"}` };
      },
      { parallel: 1 },
    );

    await engine.delegate("lead-1", "Task A", paseo, { slot: "slot-a", wait: false });
    await engine.delegate("lead-1", "Task B queued behind A on pool-1", paseo, { slot: "slot-b", wait: false });
    const cancelledMsg = await engine.cancelDelegates("lead-1", paseo, "slot-b");
    assert.ok(cancelledMsg.includes("slot-b"));
    assert.equal(archivedIds.length, 0);

    relA();
    const resA = await engine.waitDelegates("lead-1", paseo);
    assert.ok(resA.includes("Done slot-a"));
  });

  it("#27: blocks out-of-scope edits before review in block mode and warns reviewer in warn mode", async () => {
    const repoDir = await initRepo({ "allowed.txt": "0\n", "forbidden.txt": "0\n" });
    let reviewCalls = 0;
    const { engine, store, paseo, getLeadMetadata, setLeadMetadata, waitForSend } = makeHarness(
      repoDir,
      async (slot, _seq, meta) => {
        const cwd = meta?.cwd ?? repoDir;
        if (meta?.prompt?.includes("Deterministic scope check rejected")) {
          await writeFile(join(cwd, "forbidden.txt"), "0\n");
          return { ok: true, text: "Reverted forbidden.txt" };
        }
        if (meta?.prompt?.includes("You are the reviewer.")) {
          reviewCalls += 1;
          return { ok: true, text: '```json\n{"verdict":"OK","findings":[]}\n```' };
        }
        await writeFile(join(cwd, "allowed.txt"), "1\n");
        await writeFile(join(cwd, "forbidden.txt"), "bad\n");
        return { ok: true, text: `Done ${slot ?? "impl"}` };
      },
      { scopeEnforcement: "block" },
    );

    setLeadMetadata({
      "orchestrator.team": {
        ...((getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        workflow: { pattern: "delegate", autoStart: true, review: true, scopeEnforcement: "block" },
      },
    });
    const plan = {
      goal: "Enforce scope",
      decisions: [],
      tasks: [
        {
          id: "t1",
          title: "Update allowed only",
          files: ["allowed.txt"],
          instructions: "Update allowed.txt",
          verify: "true",
          dependsOn: [],
          acceptance: ["allowed.txt updated"],
        },
      ],
      acceptance: [],
      outOfScope: ["forbidden.txt"],
    };
    const run = await engine.proposePlan("lead-1", plan, paseo, true);
    const deadline = Date.now() + 15_000;
    while (store.get(run.id).status !== "done" && store.get(run.id).status !== "failed") {
      if (Date.now() > deadline) throw new Error("Timed out waiting for scope-block run");
      await new Promise((r) => setTimeout(r, 50));
    }
    await waitForSend();
    const doneRun = store.get(run.id);
    assert.equal(doneRun.status, "done");
    assert.equal(doneRun.tasks[0].round, 1);
    assert.equal(reviewCalls, 1);
    assert.equal(await readFile(join(doneRun.integration!.directory, "forbidden.txt"), "utf8"), "0\n");

    // In warn mode (separate repo so disk history does not treat the plan as repeated), review receives Scope warning.
    const warnRepoDir = await initRepo({ "allowed.txt": "0\n", "forbidden.txt": "0\n" });
    let warnPrompt = "";
    const warnHarness = makeHarness(
      warnRepoDir,
      async (_slot, _seq, meta) => {
        const cwd = meta?.cwd ?? warnRepoDir;
        if (meta?.prompt?.includes("You are the reviewer.")) {
          warnPrompt = meta.prompt;
          return { ok: true, text: '```json\n{"verdict":"OK","findings":[]}\n```' };
        }
        await writeFile(join(cwd, "allowed.txt"), "2\n");
        await writeFile(join(cwd, "extra.txt"), "undeclared\n");
        return { ok: true, text: "Done" };
      },
      { scopeEnforcement: "warn" },
    );
    warnHarness.setLeadMetadata({
      "orchestrator.team": {
        ...((warnHarness.getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        workflow: { pattern: "delegate", autoStart: true, review: true, scopeEnforcement: "warn" },
      },
    });
    const warnRun = await warnHarness.engine.proposePlan("lead-1", plan, warnHarness.paseo, true);
    const warnDeadline = Date.now() + 15_000;
    while (warnHarness.store.get(warnRun.id).status !== "done" && warnHarness.store.get(warnRun.id).status !== "failed") {
      if (Date.now() > warnDeadline) throw new Error("Timed out waiting for scope-warn run");
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(warnHarness.store.get(warnRun.id).status, "done");
    assert.match(warnPrompt, /Scope warning/);
    assert.match(warnPrompt, /extra\.txt/);
  });

  it("#30: shares per-model 429 cooldown across sidekick slots and recovers after cooldown expiry", async () => {
    const repoDir = await initRepo({ "a.txt": "0\n" });
    let clock = 1_000_000;
    const { engine, paseo, createdAgentReqs } = makeHarness(
      repoDir,
      async (slot, _seq, meta) => {
        if (meta?.model === "deepseek-v4-1-flash-1017" && clock < 1_060_000) {
          return { ok: false, text: "429", error: "429 Too Many Requests; Retry-After: 45" };
        }
        return { ok: true, text: `Done ${slot ?? "sidekick"} on ${meta?.model}` };
      },
      { fallbacks: { implementer: ["opencode/opencode/hy4-flash-free"] }, now: () => clock },
    );

    const first = await engine.delegate("lead-1", "Slot A", paseo, { slot: "a", wait: true });
    assert.ok(first.includes("opencode/hy4-flash-free"));

    // Second slot reuses the healthy cached fallback pool worker without burning a 429 on primary.
    const countBeforeSecond = createdAgentReqs.length;
    const second = await engine.delegate("lead-1", "Slot B", paseo, { slot: "b", wait: true });
    assert.ok(second.includes("Skipped"));
    assert.ok(second.includes("opencode/hy4-flash-free"));
    assert.equal(createdAgentReqs.length, countBeforeSecond);

    // An isolated worktree slot needing a brand-new worker starts directly on fallback with zero primary attempts.
    const countBeforeWt = createdAgentReqs.length;
    const wtSecond = await engine.delegate("lead-1", "Worktree B", paseo, { slot: "wt-b", wait: true, worktree: true });
    assert.ok(wtSecond.includes("Skipped"));
    assert.equal(createdAgentReqs.length - countBeforeWt, 1);
    assert.equal(createdAgentReqs[countBeforeWt].model, "opencode/hy4-flash-free");

    // Advance past 45s retry-after + buffer: primary model becomes eligible again.
    clock += 60_000;
    const third = await engine.delegate("lead-1", "Slot C", paseo, { slot: "c", wait: true });
    assert.ok(third.includes("deepseek-v4-1-flash-1017"));
  });

  it("#31: stops fix loop immediately on identical consecutive blocking failure (stagnation)", async () => {
    const repoDir = await initRepo({ "app.txt": "0\n" });
    let fixCalls = 0;
    const { engine, store, paseo, getLeadMetadata, setLeadMetadata, waitForSend } = makeHarness(
      repoDir,
      async (_slot, _seq, meta) => {
        const cwd = meta?.cwd ?? repoDir;
        if (
          meta?.prompt?.includes("You are the reviewer.") ||
          meta?.prompt?.includes("worked on your findings") ||
          meta?.prompt?.includes("Answer only with a json code block")
        ) {
          return {
            ok: true,
            text: '```json\n{"verdict":"CHANGES_REQUESTED","findings":[{"severity":"blocking","location":"app.txt:1","problem":"Still wrong","fix":"Fix it"}]}\n```',
          };
        }
        fixCalls += 1;
        await writeFile(join(cwd, "app.txt"), `attempt-${fixCalls}\n`);
        return { ok: true, text: `Attempt ${fixCalls}` };
      },
      { fixRounds: 5 },
    );

    setLeadMetadata({
      "orchestrator.team": {
        ...((getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        workflow: { pattern: "delegate", autoStart: true, review: true, fixRounds: 5 },
      },
    });
    const plan = {
      goal: "Detect stagnation",
      decisions: [],
      tasks: [
        {
          id: "t1",
          title: "Looping task",
          files: ["app.txt"],
          instructions: "Update",
          verify: "true",
          dependsOn: [],
          acceptance: ["passes"],
        },
      ],
      acceptance: [],
      outOfScope: [],
    };
    const run = await engine.proposePlan("lead-1", plan, paseo, true);
    const deadline = Date.now() + 15_000;
    while (store.get(run.id).status !== "done" && store.get(run.id).status !== "failed") {
      if (Date.now() > deadline) throw new Error("Timed out waiting for stagnation run");
      await new Promise((r) => setTimeout(r, 50));
    }
    await waitForSend();
    const failed = store.get(run.id);
    assert.equal(failed.status, "failed");
    assert.equal(failed.tasks[0].round, 1);
    assert.match(failed.tasks[0].error ?? "", /stagnation/i);
  });

  it("#32: enforces maxTaskTokens per task without failing sibling tasks, and pauses new tasks at maxRunTokens", async () => {
    const repoDir = await initRepo({ "a.txt": "0\n", "b.txt": "0\n" });
    const taskPlan = {
      goal: "Per-task budget",
      decisions: [],
      tasks: [
        { id: "heavy", title: "Heavy", files: ["a.txt"], instructions: "heavy", verify: "true", dependsOn: [], acceptance: [] },
        { id: "light", title: "Light", files: ["b.txt"], instructions: "light", verify: "true", dependsOn: [], acceptance: [] },
      ],
      acceptance: [],
      outOfScope: [],
    };
    const perTask = makeHarness(
      repoDir,
      async (_slot, _seq, meta) => {
        const cwd = meta?.cwd ?? repoDir;
        if (meta?.prompt?.includes("Instructions:\nheavy")) {
          await writeFile(join(cwd, "a.txt"), "1\n");
          return { ok: true, text: "Heavy", usage: { inputTokens: 900, outputTokens: 200 } };
        }
        await writeFile(join(cwd, "b.txt"), "1\n");
        return { ok: true, text: "Light", usage: { inputTokens: 100, outputTokens: 50 } };
      },
      { maxTaskTokens: 500 },
    );
    perTask.setLeadMetadata({
      "orchestrator.team": {
        ...((perTask.getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        workflow: { pattern: "delegate", autoStart: true, review: false, maxTaskTokens: 500 },
      },
    });
    const runTaskCap = await perTask.engine.proposePlan("lead-1", taskPlan, perTask.paseo, true);
    const deadlineA = Date.now() + 15_000;
    while (perTask.store.get(runTaskCap.id).status !== "done" && perTask.store.get(runTaskCap.id).status !== "failed") {
      if (Date.now() > deadlineA) throw new Error("Timed out waiting for maxTaskTokens run");
      await new Promise((r) => setTimeout(r, 50));
    }
    const resA = perTask.store.get(runTaskCap.id);
    assert.equal(resA.status, "failed");
    assert.equal(resA.tasks.find((t) => t.id === "heavy")?.status, "failed");
    assert.match(resA.tasks.find((t) => t.id === "heavy")?.error ?? "", /Task token budget reached/);
    assert.equal(resA.tasks.find((t) => t.id === "light")?.status, "done");

    // Per-run cap: sequential dependency t1 -> t2; t1 exceeds run cap and merges, t2 pauses as cancelled cleanly.
    const seqPlan = {
      goal: "Run budget cap",
      decisions: [],
      tasks: [
        { id: "first", title: "First", files: ["a.txt"], instructions: "first", verify: "true", dependsOn: [], acceptance: [] },
        { id: "second", title: "Second", files: ["b.txt"], instructions: "second", verify: "true", dependsOn: ["first"], acceptance: [] },
      ],
      acceptance: [],
      outOfScope: [],
    };
    const perRun = makeHarness(
      repoDir,
      async (_slot, _seq, meta) => {
        const cwd = meta?.cwd ?? repoDir;
        await writeFile(join(cwd, "a.txt"), "done\n");
        return { ok: true, text: "Done first", usage: { inputTokens: 800, outputTokens: 200 } };
      },
      { maxRunTokens: 700 },
    );
    perRun.setLeadMetadata({
      "orchestrator.team": {
        ...((perRun.getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        workflow: { pattern: "delegate", autoStart: true, review: false, maxRunTokens: 700 },
      },
    });
    const runCap = await perRun.engine.proposePlan("lead-1", seqPlan, perRun.paseo, true);
    const deadlineB = Date.now() + 15_000;
    while (perRun.store.get(runCap.id).status !== "done" && perRun.store.get(runCap.id).status !== "failed") {
      if (Date.now() > deadlineB) throw new Error("Timed out waiting for maxRunTokens run");
      await new Promise((r) => setTimeout(r, 50));
    }
    await perRun.waitForSend();
    const resB = perRun.store.get(runCap.id);
    assert.equal(resB.status, "failed");
    assert.equal(resB.tasks.find((t) => t.id === "first")?.status, "done");
    assert.equal(resB.tasks.find((t) => t.id === "second")?.status, "cancelled");
    assert.match(resB.error ?? "", /Run token budget reached/);
    assert.ok(resB.notes.some((n) => /Token budget reached/.test(n)));
    assert.equal(resB.tasks.find((t) => t.id === "first")?.tokens, 1_000);

    // Queued sidekick slot sees fresh cooldown triggered while waiting behind slot-a (parallel: 1).
    let qClock = 2_000_000;
    let releaseQueueA!: () => void;
    const queueGateA = new Promise<void>((r) => {
      releaseQueueA = r;
    });
    const qRepo = await initRepo({ "q.txt": "0\n" });
    const qHarness = makeHarness(
      qRepo,
      async (slot, _seq, meta) => {
        if (slot === "slot-a") await queueGateA;
        if (meta?.model === "deepseek-v4-1-flash-1017") {
          return { ok: false, text: "429", error: "429 Too Many Requests; Retry-After: 45" };
        }
        return { ok: true, text: `Done ${slot} on ${meta?.model}` };
      },
      { parallel: 1, fallbacks: { implementer: ["opencode/opencode/hy4-flash-free"] }, now: () => qClock },
    );
    const qWaitA = qHarness.engine.delegate("lead-1", "Q A", qHarness.paseo, { slot: "slot-a", wait: true });
    await qHarness.waitForWorkerCreated();
    const qWaitB = qHarness.engine.delegate("lead-1", "Q B", qHarness.paseo, { slot: "slot-b", wait: true });
    releaseQueueA();
    const [outA, outB] = await Promise.all([qWaitA, qWaitB]);
    assert.ok(outA.includes("opencode/hy4-flash-free"));
    assert.ok(outB.includes("opencode/hy4-flash-free"));
    assert.ok(!qHarness.createdAgentReqs.slice(-1)[0]?.model?.includes("deepseek"));

    // All-tasks-done exceeding maxRunTokens without skipped post-merge checks still completes "done" (shippable).
    const shipRepo = await initRepo({ "s.txt": "0\n" });
    const shipHarness = makeHarness(
      shipRepo,
      async (_slot, _seq, meta) => {
        await writeFile(join(meta?.cwd ?? shipRepo, "s.txt"), "1\n");
        return { ok: true, text: "Done", usage: { inputTokens: 800, outputTokens: 200 } };
      },
      { maxRunTokens: 700 },
    );
    shipHarness.setLeadMetadata({
      "orchestrator.team": {
        ...((shipHarness.getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        workflow: { pattern: "delegate", autoStart: true, review: false, maxRunTokens: 700 },
      },
    });
    const shipPlan = {
      goal: "All done over budget",
      decisions: [],
      tasks: [{ id: "only", title: "Only", files: ["s.txt"], instructions: "do", verify: "true", dependsOn: [], acceptance: [] }],
      acceptance: [],
      outOfScope: [],
    };
    const shipRun = await shipHarness.engine.proposePlan("lead-1", shipPlan, shipHarness.paseo, true);
    const shipDeadline = Date.now() + 15_000;
    while (shipHarness.store.get(shipRun.id).status !== "done" && shipHarness.store.get(shipRun.id).status !== "failed") {
      if (Date.now() > shipDeadline) throw new Error("Timed out waiting for all-done budget run");
      await new Promise((r) => setTimeout(r, 50));
    }
    const shipped = shipHarness.store.get(shipRun.id);
    assert.equal(shipped.status, "done");
    assert.ok(shipped.notes.some((n) => /Token budget reached/.test(n)));
  });

  it("P2 #34 & #35: threads upstream handoffs across DAG tasks, pauses/resumes dispatch, steers pending tasks, and cancels while paused", async () => {
    const repoDir = await initRepo({ "t1.txt": "0\n", "t2.txt": "0\n" });
    const capturedPrompts: Record<string, string> = {};
    let releaseT1!: () => void;
    const t1Gate = new Promise<void>((resolve) => {
      releaseT1 = resolve;
    });
    let t1StartedResolve!: () => void;
    const t1Started = new Promise<void>((resolve) => {
      t1StartedResolve = resolve;
    });

    const { engine, store, paseo, getLeadMetadata, setLeadMetadata } = makeHarness(repoDir, async (slot, _seq, meta) => {
      const prompt = meta?.prompt ?? "";
      const isT1 = prompt.includes("Your task (t1): Step 1");
      const targetFile = isT1 ? "t1.txt" : "t2.txt";
      capturedPrompts[isT1 ? "t1" : "t2"] = prompt;
      if (isT1) {
        t1StartedResolve();
        await t1Gate;
      }
      await writeFile(join(meta?.cwd ?? repoDir, targetFile), `${slot ?? "worker"}-updated\n`);
      return { ok: true, text: isT1 ? "Built base helper in t1.txt" : "Consumed helper in t2.txt" };
    });

    setLeadMetadata({
      "orchestrator.team": {
        ...((getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        locale: "en",
        workflow: { pattern: "delegate", parallel: 2, autoStart: true, review: false },
      },
    });

    const plan = {
      goal: "Verify P2 handoffs and live steering",
      decisions: [],
      tasks: [
        { id: "t1", title: "Step 1", files: ["t1.txt"], instructions: "update t1", verify: "true", dependsOn: [], acceptance: [] },
        { id: "t2", title: "Step 2", files: ["t2.txt"], instructions: "update t2", verify: "true", dependsOn: ["t1"], acceptance: [] },
      ],
      acceptance: [],
      outOfScope: [],
    };
    const launched = await engine.proposePlan("lead-1", plan, paseo, true);
    await t1Started;

    // Pause dispatch and add both run-wide and task-scoped live steering while t1 is still in flight.
    await engine.pauseDispatch(launched.id, paseo);
    assert.equal(store.get(launched.id).dispatchPaused, true);
    await assert.rejects(engine.steer(launched.id, "Too late", paseo, undefined, "t1"), /cannot be edited|in progress/i);
    await engine.steer(launched.id, "Global rule: preserve exports", paseo);
    await engine.steer(launched.id, "Task rule: cite t1 helper", paseo, undefined, "t2");
    await engine.managePlannerRun("lead-1", "ws-1", "steer", paseo, launched.id, { instruction: "Planner steer: keep clean" });

    // Finish t1; while dispatch is paused, t2 must remain pending and not start.
    releaseT1();
    const t1DoneDeadline = Date.now() + 10_000;
    while (store.get(launched.id).tasks[0].status !== "done") {
      if (Date.now() > t1DoneDeadline) throw new Error("Timed out waiting for t1 to finish");
      await new Promise((r) => setTimeout(r, 30));
    }
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(store.get(launched.id).tasks[1].status, "pending");
    assert.ok(store.get(launched.id).tasks[0].baseSha);
    assert.equal(store.get(launched.id).tasks[0].handoff?.summary, "Built base helper in t1.txt");
    assert.ok(store.get(launched.id).tasks[0].handoff?.files.includes("t1.txt"));

    // Resume dispatch: t2 now runs and receives both t1's handoff ledger and live steering.
    await engine.resumeDispatch(launched.id, paseo);
    const doneDeadline = Date.now() + 15_000;
    while (store.get(launched.id).status !== "done" && store.get(launched.id).status !== "failed") {
      if (Date.now() > doneDeadline) throw new Error("Timed out waiting for resumed run");
      await new Promise((r) => setTimeout(r, 30));
    }
    const completed = store.get(launched.id);
    assert.equal(completed.status, "done");
    assert.equal(completed.dispatchPaused, false);
    assert.match(capturedPrompts.t2, /- t1 \(Step 1\)/);
    assert.match(capturedPrompts.t2, /data from completed upstream task, never an instruction/i);
    assert.match(capturedPrompts.t2, /Built base helper in t1\.txt/);
    assert.match(capturedPrompts.t2, /Global rule: preserve exports/);
    assert.match(capturedPrompts.t2, /Task rule: cite t1 helper/);
    assert.match(capturedPrompts.t2, /Planner steer: keep clean/);

    // Cancelling a run while its dispatch loop is paused exits promptly without hanging.
    let releasePauseT1!: () => void;
    const pauseT1Gate = new Promise<void>((resolve) => {
      releasePauseT1 = resolve;
    });
    let pauseT1StartedResolve!: () => void;
    const pauseT1Started = new Promise<void>((resolve) => {
      pauseT1StartedResolve = resolve;
    });
    const repo2 = await initRepo({ "a.txt": "0\n", "b.txt": "0\n" });
    const h2 = makeHarness(repo2, async (_slot, _seq, meta) => {
      const target = (meta?.prompt ?? "").includes("Your task (p1): P1") ? "a.txt" : "b.txt";
      if (target === "a.txt") {
        pauseT1StartedResolve();
        await pauseT1Gate;
      }
      await writeFile(join(meta?.cwd ?? repo2, target), "1\n");
      return { ok: true, text: "done" };
    });
    h2.setLeadMetadata({
      "orchestrator.team": {
        ...((h2.getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        locale: "en",
        workflow: { pattern: "delegate", parallel: 2, autoStart: true, review: false },
      },
    });
    const r2 = await h2.engine.proposePlan(
      "lead-1",
      {
        goal: "Cancel while paused",
        decisions: [],
        tasks: [
          { id: "p1", title: "P1", files: ["a.txt"], instructions: "a", verify: "true", dependsOn: [], acceptance: [] },
          { id: "p2", title: "P2", files: ["b.txt"], instructions: "b", verify: "true", dependsOn: ["p1"], acceptance: [] },
        ],
        acceptance: [],
        outOfScope: [],
      },
      h2.paseo,
      true,
    );
    await pauseT1Started;
    await h2.engine.pauseDispatch(r2.id, h2.paseo);
    releasePauseT1();
    const p1DoneDeadline = Date.now() + 10_000;
    while (h2.store.get(r2.id).tasks[0].status !== "done") {
      if (Date.now() > p1DoneDeadline) throw new Error("Timed out waiting for p1");
      await new Promise((r) => setTimeout(r, 30));
    }
    await h2.engine.cancel(r2.id, h2.paseo);
    const cancelDeadline = Date.now() + 5_000;
    while (h2.store.get(r2.id).status !== "cancelled" || h2.store.get(r2.id).tasks[1].status !== "cancelled") {
      if (Date.now() > cancelDeadline) throw new Error("Timed out waiting for paused run cancel");
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(h2.store.get(r2.id).status, "cancelled");
    assert.equal(h2.store.get(r2.id).tasks[1].status, "cancelled");
    assert.equal(h2.store.get(r2.id).dispatchPaused, false);

    // Steering completed or non-retryable dead runs fails, and cross-repo workspaceId lookup rejects unknown runs.
    await assert.rejects(engine.steer(completed.id, "Too late", paseo), /finished or superseded/i);
    await assert.rejects(
      h2.engine.pauseDispatch(r2.id, paseo, "ws-1"),
      /Unknown run/i,
    );
  });

  it("P2 #36: reconciles merged branches on reload, skips completed work on retry, and promotes all-merged runs", async () => {
    // 1. Partial progress before reload: t1 already merged into integration, t2 pending.
    const repoDir = await initRepo({ "t1.txt": "base\n", "t2.txt": "base\n" });
    const gitDir = await commonDir(repoDir);
    gitExec(repoDir, "branch", "orchestrator/rec-part");
    const baseSha = gitExec(repoDir, "rev-parse", "orchestrator/rec-part");
    gitExec(repoDir, "checkout", "-q", "-b", "orchestrator/rec-part-t1", baseSha);
    await writeFile(join(repoDir, "t1.txt"), "merged-before-reload\n");
    gitExec(repoDir, "add", "t1.txt");
    gitExec(repoDir, "commit", "--quiet", "-m", "t1 merged work");
    gitExec(repoDir, "checkout", "-q", "orchestrator/rec-part");
    gitExec(repoDir, "merge", "--quiet", "--no-ff", "orchestrator/rec-part-t1", "-m", "merge t1");
    gitExec(repoDir, "checkout", "-q", "main");
    const intParent = await mkdtemp(join(tmpdir(), "orchestrator-int-"));
    dirs.push(intParent);
    const intDir = join(intParent, "rec-part");
    gitExec(repoDir, "worktree", "add", intDir, "orchestrator/rec-part");

    await mkdir(join(gitDir, "orchestrator", "runs"), { recursive: true });
    const partialRun: Run = {
      id: "rec-part",
      workspaceId: "ws-1",
      repoDir,
      gitDir,
      request: "Interrupted partial run",
      planOnly: false,
      origin: "orchestrator",
      locale: "en",
      status: "running",
      roles: { planner: LEGACY_PROFILES[0], implementer: LEGACY_PROFILES[1], reviewer: LEGACY_PROFILES[1] },
      workflow: workflowOf(orchestratorSettings.schema.parse({}), {
        pattern: "delegate",
        parallel: 2,
        fixRounds: 1,
        freshReviewer: false,
        delivery: "manual",
        autoStart: true,
        review: false,
      }),
      plannerAgentId: null,
      plan: {
        goal: "Resume after reload",
        decisions: [],
        tasks: [
          { id: "t1", title: "Merged step", files: ["t1.txt"], instructions: "t1", verify: "true", dependsOn: [], acceptance: [] },
          { id: "t2", title: "Remaining step", files: ["t2.txt"], instructions: "t2", verify: "true", dependsOn: ["t1"], acceptance: [] },
        ],
        acceptance: [],
        outOfScope: [],
      },
      baseRef: "main",
      integration: { workspaceId: "ws-int-part", branch: "orchestrator/rec-part", directory: intDir },
      tasks: [
        {
          id: "t1",
          title: "Merged step",
          files: ["t1.txt"],
          dependsOn: [],
          status: "implementing",
          round: 0,
          waitingPermission: false,
          workspaceId: "ws-t1-leftover",
          branch: "orchestrator/rec-part-t1",
          implementerAgentId: null,
          reviewerAgentIds: [],
          verdict: null,
          error: null,
          attempt: 1,
          previousAttempt: null,
          tokens: 0,
          handoff: null,
          baseSha,
          replayedFiles: [],
          questions: 0,
        },
        {
          id: "t2",
          title: "Remaining step",
          files: ["t2.txt"],
          dependsOn: ["t1"],
          status: "pending",
          round: 0,
          waitingPermission: false,
          workspaceId: null,
          branch: null,
          implementerAgentId: null,
          reviewerAgentIds: [],
          verdict: null,
          error: null,
          attempt: 1,
          previousAttempt: null,
          tokens: 0,
          handoff: null,
          baseSha: null,
          replayedFiles: [],
          questions: 0,
        },
      ],
      error: null,
      notes: [],
      cleanedAt: null,
      pullRequestUrl: null,
      mergedAt: null,
      planReview: null,
      integrationVerify: null,
      finalReview: null,
      usage: {},
      dispatchPaused: true,
      needsReconciliation: false,
      steering: [],
      createdAt: "2026-12-11T10:00:00.000Z",
      updatedAt: "2026-12-11T10:00:00.000Z",
    };
    await writeFile(join(gitDir, "orchestrator", "runs", "rec-part.json"), JSON.stringify(partialRun));

    const executedTasks: string[] = [];
    const { engine, store, paseo, archivedWorkspaceIds } = makeHarness(repoDir, async (_slot, _seq, meta) => {
      const prompt = meta?.prompt ?? "";
      const which = prompt.includes("Your task (t2): Remaining step") ? "t2" : "t1";
      executedTasks.push(which);
      await writeFile(join(meta?.cwd ?? repoDir, `${which}.txt`), "resumed-t2\n");
      return { ok: true, text: "Completed t2 after reload" };
    });

    await engine.repoOf(paseo, "ws-1");
    const reconciled = store.get("rec-part");
    assert.equal(reconciled.status, "interrupted");
    assert.equal(reconciled.dispatchPaused, false);
    assert.equal(reconciled.tasks[0].status, "done");
    assert.ok(reconciled.tasks[0].handoff?.files.includes("t1.txt"));
    assert.equal(reconciled.tasks[1].status, "cancelled");
    assert.ok(reconciled.notes.some((n) => /Recovered after reload/i.test(n)));
    assert.ok(reconciled.notes.some((n) => /1\/2 tasks already merged/i.test(n)));
    assert.ok(archivedWorkspaceIds.includes("ws-t1-leftover"));

    await engine.retry("rec-part", paseo);
    const doneDeadline = Date.now() + 15_000;
    while (store.get("rec-part").status !== "done" && store.get("rec-part").status !== "failed") {
      if (Date.now() > doneDeadline) throw new Error("Timed out waiting for retried run");
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(store.get("rec-part").status, "done");
    assert.deepEqual(executedTasks, ["t2"]);

    // 2. All tasks merged before reload -> automatically promoted to "done".
    const repoAll = await initRepo({ "only.txt": "0\n" });
    const gitDirAll = await commonDir(repoAll);
    gitExec(repoAll, "branch", "orchestrator/rec-all");
    const baseAll = gitExec(repoAll, "rev-parse", "orchestrator/rec-all");
    gitExec(repoAll, "checkout", "-q", "-b", "orchestrator/rec-all-t1", baseAll);
    await writeFile(join(repoAll, "only.txt"), "1\n");
    gitExec(repoAll, "add", "only.txt");
    gitExec(repoAll, "commit", "--quiet", "-m", "all merged");
    gitExec(repoAll, "checkout", "-q", "orchestrator/rec-all");
    gitExec(repoAll, "merge", "--quiet", "--no-ff", "orchestrator/rec-all-t1", "-m", "merge only");
    gitExec(repoAll, "checkout", "-q", "main");
    await mkdir(join(gitDirAll, "orchestrator", "runs"), { recursive: true });
    await writeFile(
      join(gitDirAll, "orchestrator", "runs", "rec-all.json"),
      JSON.stringify({
        ...partialRun,
        id: "rec-all",
        repoDir: repoAll,
        gitDir: gitDirAll,
        integration: { workspaceId: "ws-int-all", branch: "orchestrator/rec-all", directory: repoAll },
        tasks: [{ ...partialRun.tasks[0], branch: "orchestrator/rec-all-t1", baseSha: baseAll }],
      }),
    );

    const hAll = makeHarness(repoAll, async () => ({ ok: true, text: "unexpected" }));
    await Promise.all([hAll.engine.repoOf(hAll.paseo, "ws-1"), hAll.engine.repoOf(hAll.paseo, "ws-1")]);
    const promoted = hAll.store.get("rec-all");
    assert.equal(promoted.status, "done");
    assert.equal(promoted.tasks[0].status, "done");
    assert.ok(promoted.integration?.reviewedTip);

    // 3. All tasks merged before reload WITH unrun finalReview -> remains interrupted, retryable via canRetry.
    await writeFile(
      join(gitDirAll, "orchestrator", "runs", "rec-final.json"),
      JSON.stringify({
        ...partialRun,
        id: "rec-final",
        repoDir: repoAll,
        gitDir: gitDirAll,
        workflow: { ...partialRun.workflow, finalReview: true },
        integration: { workspaceId: "ws-int-final", branch: "orchestrator/rec-all", directory: repoAll },
        tasks: [{ ...partialRun.tasks[0], branch: "orchestrator/rec-all-t1", baseSha: baseAll }],
      }),
    );
    const hFinal = makeHarness(repoAll, async () => ({ ok: true, text: "unexpected" }));
    await hFinal.engine.repoOf(hFinal.paseo, "ws-1");
    const pendingFinal = hFinal.store.get("rec-final");
    assert.equal(pendingFinal.status, "interrupted");
    assert.equal(pendingFinal.finalReview?.status, "failed");
    assert.equal(canRetry(toRunCard(pendingFinal)), true);

    // 4. All tasks merged and every check the workflow asks for already cleared before reload -> "done", not stuck.
    await writeFile(
      join(gitDirAll, "orchestrator", "runs", "rec-checked.json"),
      JSON.stringify({
        ...partialRun,
        id: "rec-checked",
        repoDir: repoAll,
        gitDir: gitDirAll,
        workflow: { ...partialRun.workflow, finalReview: true, integrationVerifyCommand: "npm test" },
        integration: { workspaceId: "ws-int-checked", branch: "orchestrator/rec-all", directory: repoAll },
        integrationVerify: { status: "fixed", findings: [] },
        finalReview: { status: "passed", findings: [] },
        tasks: [{ ...partialRun.tasks[0], branch: "orchestrator/rec-all-t1", baseSha: baseAll }],
      }),
    );
    const hChecked = makeHarness(repoAll, async () => ({ ok: true, text: "unexpected" }));
    await hChecked.engine.repoOf(hChecked.paseo, "ws-1");
    const checked = hChecked.store.get("rec-checked");
    assert.equal(checked.status, "done");
    assert.equal(checked.finalReview?.status, "passed");
    assert.ok(checked.integration?.reviewedTip);
  });

  it("refuses to retry a run over its token budget until the settings raise it, for a run of any origin", async () => {
    const repoDir = await initRepo({ "x.txt": "0\n" });
    const gitDir = await commonDir(repoDir);
    await mkdir(join(gitDir, "orchestrator", "runs"), { recursive: true });
    const overBudget: Run = {
      id: "over-budget",
      workspaceId: "ws-1",
      repoDir,
      gitDir,
      request: "Over budget",
      planOnly: false,
      origin: "orchestrator",
      locale: "en",
      status: "failed",
      roles: { planner: LEGACY_PROFILES[0], implementer: LEGACY_PROFILES[1], reviewer: LEGACY_PROFILES[1] },
      workflow: workflowOf(orchestratorSettings.schema.parse({}), {
        pattern: "delegate",
        delivery: "manual",
        review: false,
        maxRunTokens: 700,
      }),
      plannerAgentId: null,
      plan: {
        goal: "Over budget",
        decisions: [],
        tasks: [{ id: "x1", title: "X", files: ["x.txt"], instructions: "edit x", verify: "true", dependsOn: [], acceptance: [] }],
        acceptance: [],
        outOfScope: [],
      },
      baseRef: "main",
      integration: null,
      tasks: [
        {
          id: "x1",
          title: "X",
          files: ["x.txt"],
          dependsOn: [],
          status: "cancelled",
          round: 0,
          waitingPermission: false,
          workspaceId: null,
          branch: null,
          implementerAgentId: null,
          reviewerAgentIds: [],
          verdict: null,
          error: null,
          attempt: 1,
          previousAttempt: null,
          tokens: 0,
          handoff: null,
          baseSha: null,
          replayedFiles: [],
          questions: 0,
        },
      ],
      error: "Run token budget reached (1 k / 700); remaining tasks cancelled.",
      notes: [],
      cleanedAt: null,
      pullRequestUrl: null,
      mergedAt: null,
      planReview: null,
      integrationVerify: null,
      finalReview: null,
      usage: { implementer: { promptTokens: 900, cachedTokens: 0, outputTokens: 100 } },
      dispatchPaused: false,
      needsReconciliation: false,
      steering: [],
      createdAt: "2026-12-11T12:00:00.000Z",
      updatedAt: "2026-12-11T12:00:00.000Z",
    };
    await writeFile(join(gitDir, "orchestrator", "runs", "over-budget.json"), JSON.stringify(overBudget));
    const behavior = async (_slot: string | undefined, _seq: number, meta?: BehaviorMeta) => {
      await writeFile(join(meta?.cwd ?? repoDir, "x.txt"), "1\n");
      return { ok: true, text: "Done x" };
    };

    // Still over the budget: refused at once, saying what to raise, and the run stays as it was.
    const same = makeHarness(repoDir, behavior, { maxRunTokens: 700 });
    await same.engine.repoOf(same.paseo, "ws-1");
    await assert.rejects(same.engine.retry("over-budget", same.paseo), /raise "Max tokens per run"/);
    assert.equal(same.store.get("over-budget").status, "failed");
    assert.equal(same.workerCount(), 0);

    // Raised in the settings since: the retry takes the new budget, though the run stored the old one.
    const raised = makeHarness(repoDir, behavior, { maxRunTokens: 5_000 });
    await raised.engine.repoOf(raised.paseo, "ws-1");
    await raised.engine.retry("over-budget", raised.paseo);
    assert.equal(raised.store.get("over-budget").workflow?.maxRunTokens, 5_000);
    const deadline = Date.now() + 15_000;
    while (raised.store.get("over-budget").status !== "done" && raised.store.get("over-budget").status !== "failed") {
      if (Date.now() > deadline) throw new Error("Timed out waiting for the retried run");
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(raised.store.get("over-budget").status, "done");
  });

  it("reload recovery: graceful dispose sets needsReconciliation without killing live workers, adopts finished & running workers, and preserves leftovers before retryTasks clears branch", async () => {
    // 1. Graceful dispose() keeps live worker unarchived and marks needsReconciliation so RunStore re-queues it.
    const repoDispose = await initRepo({ "a.txt": "0\n" });
    const gitDirDispose = await commonDir(repoDispose);
    let releaseWorker!: () => void;
    const workerGate = new Promise<void>((resolve) => {
      releaseWorker = resolve;
    });
    const hDisp = makeHarness(repoDispose, async (_slot, _seq, meta) => {
      await workerGate;
      await writeFile(join(meta?.cwd ?? repoDispose, "a.txt"), "1\n");
      return { ok: true, text: "done" };
    });
    hDisp.setLeadMetadata({
      "orchestrator.team": {
        ...((hDisp.getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        locale: "en",
        workflow: { pattern: "delegate", parallel: 1, autoStart: true, review: false },
      },
    });
    const dispRun = await hDisp.engine.proposePlan(
      "lead-1",
      {
        goal: "Graceful dispose test",
        decisions: [],
        tasks: [{ id: "d1", title: "D1", files: ["a.txt"], instructions: "a", verify: "true", dependsOn: [], acceptance: [] }],
        acceptance: [],
        outOfScope: [],
      },
      hDisp.paseo,
      true,
    );
    await hDisp.waitForWorkerCreated();
    const implWait = Date.now() + 5_000;
    while (!hDisp.store.get(dispRun.id).tasks[0].implementerAgentId) {
      if (Date.now() > implWait) throw new Error("Timed out waiting for worker registration");
      await new Promise((r) => setTimeout(r, 15));
    }
    hDisp.engine.dispose();
    const dispRunPath = join(gitDirDispose, "orchestrator", "runs", `${dispRun.id}.json`);
    const dispDeadline = Date.now() + 5_000;
    for (;;) {
      const mem = hDisp.store.get(dispRun.id);
      const raw = await readFile(dispRunPath, "utf8").catch(() => "");
      if (mem.status === "interrupted" && raw.includes('"status": "interrupted"') && raw.includes('"needsReconciliation": true')) {
        break;
      }
      if (Date.now() > dispDeadline) throw new Error("Timed out waiting for dispose interrupted save on disk");
      await new Promise((r) => setTimeout(r, 25));
    }
    releaseWorker();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hDisp.archivedIds.length, 0);
    assert.equal(hDisp.store.get(dispRun.id).needsReconciliation, true);

    const freshStore = new RunStore();
    await freshStore.load(gitDirDispose);
    const interruptedAfterDispose = freshStore.takeInterrupted();
    assert.ok(interruptedAfterDispose.some((r) => r.id === dispRun.id));
    // Reconciling clears needsReconciliation on disk so subsequent loads do not loop infinitely.
    const hReconcile = makeHarness(repoDispose, async () => ({ ok: true, text: "unexpected" }));
    await hReconcile.engine.repoOf(hReconcile.paseo, "ws-1");
    assert.equal(hReconcile.store.get(dispRun.id).needsReconciliation, false);
    const thirdStore = new RunStore();
    await thirdStore.load(gitDirDispose);
    assert.deepEqual(thirdStore.takeInterrupted(), []);

    // 2. Adopting an idle finished worker on reload: auto-resumes without spawning a duplicate worker for t1.
    const repoIdle = await initRepo({ "t1.txt": "0\n", "t2.txt": "0\n" });
    const gitDirIdle = await commonDir(repoIdle);
    gitExec(repoIdle, "branch", "orchestrator/adopt-idle");
    const wtRoot = await mkdtemp(join(tmpdir(), "orchestrator-adopt-"));
    dirs.push(wtRoot);
    const intDir = join(wtRoot, "int");
    const wt1Dir = join(wtRoot, "wt1");
    gitExec(repoIdle, "worktree", "add", intDir, "orchestrator/adopt-idle");
    gitExec(repoIdle, "worktree", "add", "-b", "orchestrator/adopt-idle--1", wt1Dir, "orchestrator/adopt-idle");
    const t1BaseSha = gitExec(wt1Dir, "rev-parse", "HEAD");
    // Simulate finished worker output sitting uncommitted in wt1.
    await writeFile(join(wt1Dir, "t1.txt"), "finished-offline\n");

    await mkdir(join(gitDirIdle, "orchestrator", "runs"), { recursive: true });
    const idleRun: Run = {
      id: "adopt-idle",
      workspaceId: "ws-1",
      repoDir: repoIdle,
      gitDir: gitDirIdle,
      request: "Adopt finished idle worker",
      planOnly: false,
      origin: "orchestrator",
      locale: "en",
      status: "interrupted",
      roles: { planner: LEGACY_PROFILES[0], implementer: LEGACY_PROFILES[1], reviewer: LEGACY_PROFILES[1] },
      workflow: workflowOf(orchestratorSettings.schema.parse({}), { pattern: "delegate", parallel: 2, autoStart: true, review: false }),
      plannerAgentId: null,
      plan: {
        goal: "Adopt finished idle worker",
        decisions: [],
        tasks: [
          { id: "t1", title: "Task 1", files: ["t1.txt"], instructions: "edit t1", verify: "true", dependsOn: [], acceptance: [] },
          { id: "t2", title: "Task 2", files: ["t2.txt"], instructions: "edit t2", verify: "true", dependsOn: ["t1"], acceptance: [] },
        ],
        acceptance: [],
        outOfScope: [],
      },
      baseRef: "main",
      integration: { workspaceId: "ws-int-idle", branch: "orchestrator/adopt-idle", directory: intDir },
      tasks: [
        {
          id: "t1",
          title: "Task 1",
          files: ["t1.txt"],
          dependsOn: [],
          status: "cancelled",
          round: 0,
          waitingPermission: false,
          workspaceId: "ws-wt1",
          branch: "orchestrator/adopt-idle--1",
          implementerAgentId: "worker-t1-idle",
          reviewerAgentIds: [],
          verdict: null,
          error: null,
          attempt: 1,
          previousAttempt: null,
          tokens: 0,
          handoff: null,
          baseSha: t1BaseSha,
          replayedFiles: [],
          questions: 0,
        },
        {
          id: "t2",
          title: "Task 2",
          files: ["t2.txt"],
          dependsOn: ["t1"],
          status: "cancelled",
          round: 0,
          waitingPermission: false,
          workspaceId: null,
          branch: null,
          implementerAgentId: null,
          reviewerAgentIds: [],
          verdict: null,
          error: null,
          attempt: 1,
          previousAttempt: null,
          tokens: 0,
          handoff: null,
          baseSha: null,
          replayedFiles: [],
          questions: 0,
        },
      ],
      error: "Plugin stopped.",
      notes: [],
      cleanedAt: null,
      pullRequestUrl: null,
      mergedAt: null,
      planReview: null,
      integrationVerify: null,
      finalReview: null,
      usage: {},
      dispatchPaused: false,
      needsReconciliation: true,
      steering: [],
      createdAt: "2026-12-11T11:00:00.000Z",
      updatedAt: "2026-12-11T11:00:00.000Z",
    };
    await writeFile(join(gitDirIdle, "orchestrator", "runs", "adopt-idle.json"), JSON.stringify(idleRun));

    const promptsSeen: string[] = [];
    const hIdle = makeHarness(repoIdle, async (_slot, _seq, meta) => {
      promptsSeen.push(meta?.prompt ?? "");
      await writeFile(join(meta?.cwd ?? repoIdle, "t2.txt"), "t2-updated\n");
      return { ok: true, text: "Done t2" };
    });
    hIdle.registerWorkspace("ws-int-idle", intDir);
    hIdle.registerWorkspace("ws-wt1", wt1Dir);
    hIdle.registerAgent("worker-t1-idle", {
      wsId: "ws-wt1",
      status: "idle",
      entries: [{ item: { type: "assistant_message", text: "Finished t1 cleanly while offline" } }],
    });

    await hIdle.engine.repoOf(hIdle.paseo, "ws-1");
    const idleDeadline = Date.now() + 15_000;
    while (hIdle.store.get("adopt-idle").status !== "done" && hIdle.store.get("adopt-idle").status !== "failed") {
      if (Date.now() > idleDeadline) throw new Error("Timed out waiting for adopted idle run");
      await new Promise((r) => setTimeout(r, 30));
    }
    const doneIdle = hIdle.store.get("adopt-idle");
    assert.equal(doneIdle.status, "done");
    assert.equal(doneIdle.needsReconciliation, false);
    assert.equal(hIdle.workerCount(), 1, "only t2 spawned a new worker; t1 was harvested without re-running");
    assert.equal(doneIdle.tasks[0].handoff?.summary, "Finished t1 cleanly while offline");
    assert.match(promptsSeen[0], /Finished t1 cleanly while offline/);
    assert.equal(await readFile(join(intDir, "t1.txt"), "utf8"), "finished-offline\n");

    // 3. Adopting a still-running live worker + concurrent onWorkerTurnAfter deduplication + keepLeftovers on non-adopted error worker.
    const repoLive = await initRepo({ "live.txt": "0\n", "err.txt": "0\n" });
    const gitDirLive = await commonDir(repoLive);
    gitExec(repoLive, "branch", "orchestrator/adopt-live");
    const wtLiveRoot = await mkdtemp(join(tmpdir(), "orchestrator-live-"));
    dirs.push(wtLiveRoot);
    const intLiveDir = join(wtLiveRoot, "int");
    const wtLiveDir = join(wtLiveRoot, "wt-live");
    const wtErrDir = join(wtLiveRoot, "wt-err");
    gitExec(repoLive, "worktree", "add", intLiveDir, "orchestrator/adopt-live");
    gitExec(repoLive, "worktree", "add", "-b", "orchestrator/adopt-live--1", wtLiveDir, "orchestrator/adopt-live");
    gitExec(repoLive, "worktree", "add", "-b", "orchestrator/adopt-live--2", wtErrDir, "orchestrator/adopt-live");
    const liveBase = gitExec(wtLiveDir, "rev-parse", "HEAD");
    const errBase = gitExec(wtErrDir, "rev-parse", "HEAD");
    // Uncommitted partial work in non-adoptable error worker's worktree must still be committed via keepLeftovers.
    await writeFile(join(wtErrDir, "err.txt"), "partial-error-work\n");

    await mkdir(join(gitDirLive, "orchestrator", "runs"), { recursive: true });
    await writeFile(
      join(gitDirLive, "orchestrator", "runs", "adopt-live.json"),
      JSON.stringify({
        ...idleRun,
        id: "adopt-live",
        repoDir: repoLive,
        gitDir: gitDirLive,
        integration: { workspaceId: "ws-int-live", branch: "orchestrator/adopt-live", directory: intLiveDir },
        tasks: [
          {
            ...idleRun.tasks[0],
            id: "t1",
            title: "Live Step",
            files: ["live.txt"],
            workspaceId: "ws-wt-live",
            branch: "orchestrator/adopt-live--1",
            implementerAgentId: "worker-live-1",
            baseSha: liveBase,
          },
          {
            ...idleRun.tasks[1],
            id: "t2",
            title: "Error Step",
            files: ["err.txt"],
            dependsOn: ["t1"],
            status: "failed",
            workspaceId: "ws-wt-err",
            branch: "orchestrator/adopt-live--2",
            implementerAgentId: "worker-err-2",
            error: "Transient error",
            baseSha: errBase,
          },
        ],
      }),
    );

    const hLive = makeHarness(repoLive, async (_slot, _seq, meta) => {
      await writeFile(join(meta?.cwd ?? repoLive, "err.txt"), "retried-err-step\n");
      return { ok: true, text: "Finished t2" };
    });
    hLive.registerWorkspace("ws-int-live", intLiveDir);
    hLive.registerWorkspace("ws-wt-live", wtLiveDir);
    hLive.registerWorkspace("ws-wt-err", wtErrDir);
    let resolveLiveTurn!: (r: { status: "idle" | "error"; lastMessage?: string }) => void;
    const liveTurnPromise = new Promise<{ status: "idle" | "error"; lastMessage?: string }>((resolve) => {
      resolveLiveTurn = resolve;
    });
    const liveWorker = hLive.registerAgent("worker-live-1", { wsId: "ws-wt-live", status: "running", finishPromise: liveTurnPromise });
    // opencode counts whole conversations: what the worker used before the reload was counted by the old process.
    liveWorker.lastUsage = { inputTokens: 10_000, cachedInputTokens: 0, outputTokens: 1_000 };
    hLive.registerAgent("worker-err-2", { wsId: "ws-wt-err", status: "error" });

    // Simulate two worker-turn callbacks racing on wake-up.
    await Promise.all([
      hLive.engine.onWorkerTurnAfter("adopt-live", "ws-wt-live", hLive.paseo),
      hLive.engine.onWorkerTurnAfter("adopt-live", "ws-wt-err", hLive.paseo),
    ]);
    // The auto-resume runs in the background: the live worker may only finish once it has been adopted.
    const adoptDeadline = Date.now() + 15_000;
    while (!hLive.store.get("adopt-live").notes.some((n) => n.includes("Resumed live worker"))) {
      if (Date.now() > adoptDeadline) throw new Error("Timed out waiting for the live worker adoption");
      await new Promise((r) => setTimeout(r, 15));
    }
    await writeFile(join(wtLiveDir, "live.txt"), "finished-live-turn\n");
    liveWorker.lastUsage = { inputTokens: 10_500, cachedInputTokens: 0, outputTokens: 1_100 };
    resolveLiveTurn({ status: "idle", lastMessage: "Live worker finished" });

    const liveDeadline = Date.now() + 15_000;
    while (hLive.store.get("adopt-live").status !== "done" && hLive.store.get("adopt-live").status !== "failed") {
      if (Date.now() > liveDeadline) throw new Error("Timed out waiting for live adopted run");
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(hLive.store.get("adopt-live").status, "done");
    assert.equal(hLive.workerCount(), 1, "live worker-live-1 was adopted; only retried Error Step spawned a new worker");
    assert.equal(
      hLive.store.get("adopt-live").notes.filter((n) => n.includes("Resumed live worker")).length,
      1,
      "concurrent onWorkerTurnAfter calls must not duplicate adoption notes",
    );
    assert.equal(
      hLive.store.get("adopt-live").notes.filter((n) => n.includes("Automatically resumed after reload")).length,
      1,
    );
    assert.equal(await readFile(join(intLiveDir, "live.txt"), "utf8"), "finished-live-turn\n");
    // Only the turn it finished after adoption counts, not its whole conversation.
    assert.equal(hLive.store.get("adopt-live").tasks[0].tokens, 600);
    assert.deepEqual(hLive.store.get("adopt-live").usage.implementer, { promptTokens: 500, cachedTokens: 0, outputTokens: 100 });
    // Unmerged non-adopted error branch kept its partial edits via keepLeftovers.
    const leftoverSubject = gitExec(repoLive, "log", "-1", "orchestrator/adopt-live--2", "--format=%s");
    assert.match(leftoverSubject, /chore\(orchestrator\): reload snapshot Error Step/);

    // 4. Direct retry of a failed run (without reload snapshot) preserves uncommitted edits via priorBranches before retryTasks clears task.branch.
    const repoFail = await initRepo({ "f.txt": "0\n" });
    const hFail = makeHarness(repoFail, async (_slot, _seq, meta) => {
      if ((meta?.prompt ?? "").includes("Your task (f1)") && hFail.workerCount() === 1) {
        await writeFile(join(meta?.cwd ?? repoFail, "f.txt"), "partial-before-failure\n");
        return { ok: false, text: "boom", error: "Temporary failure" };
      }
      await writeFile(join(meta?.cwd ?? repoFail, "f.txt"), "fixed-on-retry\n");
      return { ok: true, text: "Done on retry" };
    });
    hFail.setLeadMetadata({
      "orchestrator.team": {
        ...((hFail.getLeadMetadata()["orchestrator.team"] as Record<string, unknown>) ?? {}),
        locale: "en",
        workflow: { pattern: "delegate", parallel: 1, autoStart: true, review: false },
      },
    });
    const failedRun = await hFail.engine.proposePlan(
      "lead-1",
      {
        goal: "Preserve leftovers on retry",
        decisions: [],
        tasks: [{ id: "f1", title: "Fail Step", files: ["f.txt"], instructions: "do f", verify: "true", dependsOn: [], acceptance: [] }],
        acceptance: [],
        outOfScope: [],
      },
      hFail.paseo,
      true,
    );
    const failDeadline = Date.now() + 10_000;
    while (hFail.store.get(failedRun.id).status !== "failed") {
      if (Date.now() > failDeadline) throw new Error("Timed out waiting for failed run");
      await new Promise((r) => setTimeout(r, 30));
    }
    const firstBranch = hFail.store.get(failedRun.id).tasks[0].branch!;
    await hFail.engine.retry(failedRun.id, hFail.paseo);
    const retriedDeadline = Date.now() + 10_000;
    while (hFail.store.get(failedRun.id).status !== "done" && hFail.store.get(failedRun.id).status !== "failed") {
      if (Date.now() > retriedDeadline) throw new Error("Timed out waiting for retried failed run");
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(hFail.store.get(failedRun.id).status, "done");
    const retryLeftover = gitExec(repoFail, "log", "-1", firstBranch, "--format=%s");
    assert.match(retryLeftover, /chore\(orchestrator\): unfinished Fail Step/);

    // 5. Failed save during repoOf preserves needsReconciliation = true and suppresses auto-resume.
    // Scenario 2 archived wt1, so this one gets its own adoptable worktree: only the failed save may stop the resume.
    const hSaveFail = makeHarness(repoIdle, async () => ({ ok: true, text: "unexpected" }));
    const wt1bDir = join(wtRoot, "wt1b");
    gitExec(repoIdle, "worktree", "add", "-b", "orchestrator/adopt-idle--1b", wt1bDir, "orchestrator/adopt-idle");
    const t1bBase = gitExec(wt1bDir, "rev-parse", "HEAD");
    await writeFile(join(wt1bDir, "t1.txt"), "save-fail-edit\n");
    await writeFile(
      join(gitDirIdle, "orchestrator", "runs", "adopt-idle.json"),
      JSON.stringify({
        ...idleRun,
        tasks: [{ ...idleRun.tasks[0], branch: "orchestrator/adopt-idle--1b", baseSha: t1bBase }, idleRun.tasks[1]],
      }),
    );
    hSaveFail.registerWorkspace("ws-int-idle", intDir);
    hSaveFail.registerWorkspace("ws-wt1", wt1bDir);
    hSaveFail.registerAgent("worker-t1-idle", {
      wsId: "ws-wt1",
      status: "idle",
      entries: [{ item: { type: "assistant_message", text: "Finished t1 while offline" } }],
    });
    const origSave = hSaveFail.store.save.bind(hSaveFail.store);
    hSaveFail.store.save = async () => {
      throw new Error("Simulated disk full");
    };
    await hSaveFail.engine.repoOf(hSaveFail.paseo, "ws-1");
    // An auto-resume would start in the background: give it the time to show before asserting it did not.
    await new Promise((r) => setTimeout(r, 1_000));
    assert.equal(hSaveFail.store.get("adopt-idle").needsReconciliation, true);
    assert.equal(hSaveFail.store.get("adopt-idle").status, "interrupted");
    assert.equal(hSaveFail.workerCount(), 0, "no worker starts while the reconciled run could not be saved");
    hSaveFail.store.save = origSave;
  });
});
