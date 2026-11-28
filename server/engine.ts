import { randomUUID } from "node:crypto";
import type { PluginSettings } from "@getpaseo/plugin/server";
import type { ParseResult } from "../shared/json";
import { parsePlan, type Plan, type PlanTask } from "../shared/plan";
import {
  RUN_CARD_KIND,
  RUN_CARD_VERSION,
  toRunCard,
  type Run,
  type TaskState,
  type startRun,
} from "../shared/run";
import type { RpcInput } from "@getpaseo/plugin";
import { neonSettings, type NeonSettings, type Role } from "../shared/settings";
import { parseVerdict, type Verdict } from "../shared/verdict";
import {
  agentConfig,
  finishTurn,
  resolveRoles,
  type AgentHandle,
  type PaseoApi,
  type TurnOutcome,
  type WorkspaceHandle,
} from "./agents";
import {
  commitAll,
  commonDir,
  currentBranch,
  errorMessage,
  hasUncommittedChanges,
  mergeBranch,
  repoRoot,
  stagedChanges,
} from "./git";
import {
  fixPrompt,
  implementerPrompt,
  jsonCorrectionPrompt,
  NO_CHANGES_VERDICT,
  plannerPrompt,
  reviewerPrompt,
} from "./prompts";
import { blockedTasks, readyTasks } from "./schedule";
import type { RunStore } from "./store";

type StartInput = RpcInput<typeof startRun>;

/** What the run needs from the settings once the plan is approved. */
interface Limits {
  parallel: number;
  fixRounds: number;
  implementMs: number;
  reviewMs: number;
}

/** A run in progress: its cancel switch and the worker agents to stop on cancel. */
interface ActiveRun {
  controller: AbortController;
  workers: Set<AgentHandle>;
}

export class Engine {
  private readonly active = new Map<string, ActiveRun>();
  private readonly mergeQueues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly settings: PluginSettings<typeof neonSettings.schema>,
    private readonly store: RunStore,
  ) {}

  /** Resolves the repository a workspace belongs to and loads its run history. */
  async repoOf(paseo: PaseoApi, workspaceId: string): Promise<{ root: string; gitDir: string }> {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error("Espace de travail introuvable.");
    const [root, gitDir] = await Promise.all([repoRoot(workspace.workspaceDirectory), commonDir(workspace.workspaceDirectory)]);
    await this.store.load(gitDir);
    return { root, gitDir };
  }

  async start(input: StartInput, paseo: PaseoApi): Promise<string> {
    const settings = await this.readSettings();
    const roles = resolveRoles(settings, input.roles);
    const { root, gitDir } = await this.repoOf(paseo, input.workspaceId);
    const now = new Date().toISOString();
    const run: Run = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      repoDir: root,
      gitDir,
      request: input.request,
      planOnly: input.planOnly,
      status: "planning",
      roles,
      plannerAgentId: null,
      plan: null,
      baseRef: await currentBranch(root),
      integration: null,
      tasks: [],
      error: null,
      notes: (await hasUncommittedChanges(root))
        ? ["Les changements non commités de l'espace de travail ne sont pas inclus : Neon part du dernier commit."]
        : [],
      createdAt: now,
      updatedAt: now,
    };
    await this.store.save(run);
    this.launch(run, paseo, () => this.plan(run, paseo, settings));
    return run.id;
  }

  async approve(runId: string, paseo: PaseoApi): Promise<void> {
    const run = this.store.get(runId);
    if (run.status !== "plan_ready") throw new Error("Ce plan n'attend pas de validation.");
    const settings = await this.readSettings();
    run.status = "running";
    await this.save(run, paseo);
    this.launch(run, paseo, () => this.execute(run, paseo, limitsOf(settings)));
  }

  async cancel(runId: string, paseo: PaseoApi): Promise<void> {
    const run = this.store.get(runId);
    const active = this.active.get(runId);
    if (!active) {
      if (run.status !== "plan_ready") throw new Error("Cette exécution n'est plus en cours.");
      run.status = "cancelled";
      await this.save(run, paseo);
      return;
    }
    active.controller.abort();
    await Promise.all([...active.workers].map((agent) => agent.archive().catch(() => undefined)));
  }

  /** Stops orchestrating; agents keep their history and the runs read as interrupted on next load. */
  dispose(): void {
    for (const { controller } of this.active.values()) controller.abort();
  }

  private launch(run: Run, paseo: PaseoApi, work: () => Promise<void>): void {
    const controller = new AbortController();
    this.active.set(run.id, { controller, workers: new Set() });
    void work()
      .catch(async (error: unknown) => {
        run.status = controller.signal.aborted ? "cancelled" : "failed";
        run.error = controller.signal.aborted ? null : errorMessage(error);
        await this.save(run, paseo);
      })
      .finally(() => {
        this.active.delete(run.id);
        this.mergeQueues.delete(run.id);
      });
  }

  private async plan(run: Run, paseo: PaseoApi, settings: NeonSettings): Promise<void> {
    const planner = await paseo.workspaces.ref(run.workspaceId).agents.create({
      config: agentConfig(run.roles.planner, "planner"),
      title: `Neon · ${shorten(run.request, 60)}`,
      prompt: plannerPrompt(run.request),
      labels: labels(run, "planner"),
    });
    run.plannerAgentId = planner.id;
    await this.save(run, paseo);

    const plan = await this.askJson(
      run,
      planner,
      (ms) => planner.waitForFinish(ms),
      parsePlan,
      minutes(settings.timeoutMinutes.plan),
      async () => undefined,
    );
    this.checkpoint(run);
    run.plan = plan;
    run.tasks = plan.tasks.map(initialTask);
    if (run.planOnly) {
      run.status = "plan_ready";
      await this.save(run, paseo);
      return;
    }
    run.status = "running";
    await this.save(run, paseo);
    await this.execute(run, paseo, limitsOf(settings));
  }

  private async execute(run: Run, paseo: PaseoApi, limits: Limits): Promise<void> {
    const branch = `neon/${slugify(run.request)}-${run.id.slice(0, 6)}`;
    const integration = await paseo.workspaces.create({
      source: { kind: "worktree", cwd: run.repoDir, action: "branch-off", refName: run.baseRef, branchName: branch },
      title: `Neon · ${shorten(run.request, 40)}`,
    });
    run.integration = { workspaceId: integration.id, branch, directory: await directoryOf(integration) };
    await this.save(run, paseo);

    const signal = this.signalOf(run);
    const running = new Map<string, Promise<void>>();
    for (;;) {
      for (let blocked = blockedTasks(run.tasks); blocked.length > 0; blocked = blockedTasks(run.tasks)) {
        for (const task of blocked) {
          task.status = "blocked";
          task.error = "Une tâche dont elle dépend n'a pas abouti.";
        }
      }
      for (const task of signal.aborted ? [] : readyTasks(run.tasks)) {
        if (running.size >= limits.parallel) break;
        task.status = "implementing";
        const index = run.tasks.indexOf(task);
        running.set(
          task.id,
          this.runTask(run, task, index, paseo, limits)
            .catch(async (error: unknown) => {
              task.status = signal.aborted ? "cancelled" : "failed";
              task.error = signal.aborted ? null : errorMessage(error);
              task.waitingPermission = false;
              await this.save(run, paseo);
            })
            .finally(() => running.delete(task.id)),
        );
      }
      await this.save(run, paseo);
      if (running.size === 0) break;
      await Promise.race(running.values());
    }

    if (signal.aborted) {
      for (const task of run.tasks) if (task.status === "pending") task.status = "cancelled";
      run.status = "cancelled";
    } else {
      const unfinished = run.tasks.filter((task) => task.status !== "done").length;
      run.status = unfinished === 0 ? "done" : "failed";
      run.error = unfinished === 0 ? null : `${unfinished} tâche(s) n'ont pas abouti.`;
    }
    await this.save(run, paseo);
  }

  private async runTask(run: Run, task: TaskState, index: number, paseo: PaseoApi, limits: Limits): Promise<void> {
    const plan = requirePlan(run);
    const planTask = plan.tasks[index];
    const integration = run.integration;
    if (!integration) throw new Error("La branche d'intégration manque.");
    const signal = this.signalOf(run);
    const branch = `${integration.branch}--${index + 1}`;

    const workspace = await paseo.workspaces.create({
      source: { kind: "worktree", cwd: run.repoDir, action: "branch-off", refName: integration.branch, branchName: branch },
      title: `Neon · ${shorten(task.title, 50)}`,
    });
    const directory = await directoryOf(workspace);
    task.workspaceId = workspace.id;
    task.branch = branch;
    await this.save(run, paseo);

    const onPermission = async (waiting: boolean) => {
      task.waitingPermission = waiting;
      await this.save(run, paseo);
    };
    const implementer = await this.createWorker(run, workspace, "implementer", {
      title: `Neon · ${task.id} · implémentation`,
      prompt: implementerPrompt(plan, planTask),
    });
    task.implementerAgentId = implementer.id;
    await this.save(run, paseo);
    expectOk(await finishTurn(implementer, (ms) => implementer.waitForFinish(ms), limits.implementMs, onPermission, signal), "Implémentation");

    for (;;) {
      this.checkpoint(run);
      task.status = "reviewing";
      await this.save(run, paseo);
      const verdict = await this.review(run, task, planTask, workspace, directory, limits, onPermission);
      task.verdict = verdict;
      if (verdict.verdict === "OK") break;
      if (task.round >= limits.fixRounds) throw new Error("Des constats bloquants restent après les tours de correction.");
      task.round += 1;
      task.status = "fixing";
      await this.save(run, paseo);
      expectOk(
        await finishTurn(implementer, (ms) => implementer.run(fixPrompt(verdict), { timeoutMs: ms }), limits.implementMs, onPermission, signal),
        "Correction",
      );
    }

    this.checkpoint(run);
    task.status = "merging";
    await this.save(run, paseo);
    await commitAll(directory, `neon: ${task.title}`);
    await this.serialMerge(run.id, () =>
      mergeBranch(integration.directory, branch, `Merge ${branch} (neon: ${task.title})`),
    );
    task.status = "done";
    await this.save(run, paseo);
    await paseo.workspaces.archive(workspace.id).catch((error: unknown) => {
      console.error(`Neon: archiving ${workspace.id} failed`, errorMessage(error));
    });
  }

  /** Asks a fresh read-only reviewer for a verdict on everything the task changed. */
  private async review(
    run: Run,
    task: TaskState,
    planTask: PlanTask,
    workspace: WorkspaceHandle,
    directory: string,
    limits: Limits,
    onPermission: (waiting: boolean) => Promise<void>,
  ): Promise<Verdict> {
    const { stat, diff } = await stagedChanges(directory);
    if (diff === "") return NO_CHANGES_VERDICT;
    const reviewer = await this.createWorker(run, workspace, "reviewer", {
      title: `Neon · ${task.id} · relecture ${task.round + 1}`,
      prompt: reviewerPrompt(requirePlan(run), planTask, stat, diff),
    });
    return this.askJson(run, reviewer, (ms) => reviewer.waitForFinish(ms), parseVerdict, limits.reviewMs, onPermission);
  }

  private async createWorker(
    run: Run,
    workspace: WorkspaceHandle,
    role: Extract<Role, "implementer" | "reviewer">,
    options: { title: string; prompt: string },
  ): Promise<AgentHandle> {
    const agent = await workspace.agents.create({
      config: agentConfig(run.roles[role], role),
      parent: run.plannerAgentId ?? undefined,
      labels: labels(run, role),
      ...options,
    });
    this.active.get(run.id)?.workers.add(agent);
    return agent;
  }

  /** Runs a turn that must answer with JSON, and gives the agent one chance to fix an unreadable answer. */
  private async askJson<T>(
    run: Run,
    agent: AgentHandle,
    firstTurn: Parameters<typeof finishTurn>[1],
    parse: (text: string) => ParseResult<T>,
    timeoutMs: number,
    onPermission: (waiting: boolean) => Promise<void>,
  ): Promise<T> {
    const signal = this.signalOf(run);
    const first = parse(expectOk(await finishTurn(agent, firstTurn, timeoutMs, onPermission, signal), "Réponse"));
    if (first.ok) return first.value;
    const correction = jsonCorrectionPrompt(first.error);
    const second = parse(
      expectOk(
        await finishTurn(agent, (ms) => agent.run(correction, { timeoutMs: ms }), timeoutMs, onPermission, signal),
        "Réponse corrigée",
      ),
    );
    if (!second.ok) throw new Error(`Réponse inexploitable après correction : ${second.error}`);
    return second.value;
  }

  /** Merges one task at a time into the integration branch. */
  private serialMerge(runId: string, merge: () => Promise<void>): Promise<void> {
    const next = (this.mergeQueues.get(runId) ?? Promise.resolve()).catch(() => undefined).then(merge);
    this.mergeQueues.set(runId, next);
    return next;
  }

  /** Saves the run and refreshes its live card in the planner's timeline. */
  private async save(run: Run, paseo: PaseoApi): Promise<void> {
    await this.store.save(run);
    if (!run.plannerAgentId) return;
    await paseo.agents
      .ref(run.plannerAgentId)
      .timeline.append({
        type: "plugin",
        id: `run-${run.id}`,
        kind: RUN_CARD_KIND,
        version: RUN_CARD_VERSION,
        data: toRunCard(run),
      })
      .catch((error: unknown) => console.error("Neon: timeline card update failed", errorMessage(error)));
  }

  /** Stops the run's own flow once it has been cancelled. */
  private checkpoint(run: Run): void {
    if (this.signalOf(run).aborted) throw new Error("Exécution annulée.");
  }

  private signalOf(run: Run): AbortSignal {
    const active = this.active.get(run.id);
    if (!active) throw new Error("Cette exécution n'est plus en cours.");
    return active.controller.signal;
  }

  private async readSettings(): Promise<NeonSettings> {
    const state = await this.settings.read();
    if (state.status !== "ready") throw new Error(`Réglages Neon invalides : ${state.error}`);
    return state.values;
  }
}

function initialTask(task: PlanTask): TaskState {
  return {
    id: task.id,
    title: task.title,
    files: task.files,
    dependsOn: task.dependsOn,
    status: "pending",
    round: 0,
    waitingPermission: false,
    workspaceId: null,
    branch: null,
    implementerAgentId: null,
    verdict: null,
    error: null,
  };
}

function limitsOf(settings: NeonSettings): Limits {
  return {
    parallel: settings.parallel,
    fixRounds: settings.fixRounds,
    implementMs: minutes(settings.timeoutMinutes.implement),
    reviewMs: minutes(settings.timeoutMinutes.review),
  };
}

function expectOk(outcome: TurnOutcome, step: string): string {
  if (!outcome.ok) throw new Error(`${step} : ${outcome.error}`);
  return outcome.text;
}

function requirePlan(run: Run): Plan {
  if (!run.plan) throw new Error("Le plan manque.");
  return run.plan;
}

async function directoryOf(workspace: WorkspaceHandle): Promise<string> {
  const directory = workspace.directory ?? (await workspace.refresh())?.workspaceDirectory;
  if (!directory) throw new Error(`L'espace de travail ${workspace.id} n'a pas de dossier.`);
  return directory;
}

function labels(run: Run, role: Role): Record<string, string> {
  return { "neon.run": run.id, "neon.role": role };
}

function minutes(value: number): number {
  return value * 60_000;
}

function shorten(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function slugify(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return slug || "run";
}
