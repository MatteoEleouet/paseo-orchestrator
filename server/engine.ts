import { randomUUID } from "node:crypto";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginSettings } from "@getpaseo/plugin/server";
import type { ParseResult } from "../shared/json";
import { findGraphError, parsePlan, type Plan, type PlanTask } from "../shared/plan";
import {
  RUN_CARD_KIND,
  RUN_CARD_VERSION,
  TERMINAL_RUN_STATUSES,
  toRunCard,
  type getTeam,
  type Run,
  type startRun,
  type TaskState,
} from "../shared/run";
import {
  composerTeamOf,
  orchestratorSettings,
  ROLE_ACCESS,
  type ComposerTeam,
  type OrchestratorSettings,
  type Profile,
  type Role,
} from "../shared/settings";
import { isBlocking, parseVerdict, type Verdict } from "../shared/verdict";
import {
  agentConfig,
  finishTurn,
  firstUserMessage,
  type AgentHandle,
  type PaseoApi,
  type TurnOptions,
  type WorkspaceHandle,
} from "./agents";
import {
  commitReviewed,
  commonDir,
  currentBranch,
  errorMessage,
  hasUncommittedChanges,
  mergeBranch,
  repoRoot,
  requireIdentity,
  stagedChanges,
} from "./git";
import {
  fixPrompt,
  implementerPrompt,
  jsonCorrectionPrompt,
  MAX_DIFF_CHARS,
  NO_CHANGES_VERDICT,
  plannerPrompt,
  reviewerPrompt,
} from "./prompts";
import { effectiveSettings, prepareRoles, ProviderCatalog, selectRoles, withModelLabel } from "./roles";
import { blockedTasks, readyTasks } from "./schedule";
import type { RunStore } from "./store";

type StartInput = RpcInput<typeof startRun>;
type TurnStart = Parameters<typeof finishTurn>[1];

/** What the run needs from the settings once the plan is approved. */
interface Limits {
  parallel: number;
  fixRounds: number;
  implementMs: number;
  reviewMs: number;
}

/** A run in progress: its cancel switch and the agents a cancel must stop. */
interface ActiveRun {
  controller: AbortController;
  workers: Set<AgentHandle>;
  /** Stopped by a cancel only while it is still planning. */
  planner: AgentHandle | null;
}

const IGNORE_PERMISSION = async () => undefined;

export class Engine {
  private readonly active = new Map<string, ActiveRun>();
  private readonly mergeQueues = new Map<string, Promise<unknown>>();
  /** One plan at a time per composer planner, so two quick proposals cannot both stay launchable. */
  private readonly proposals = new Map<string, Promise<unknown>>();

  constructor(
    private readonly settings: PluginSettings<typeof orchestratorSettings.schema>,
    private readonly store: RunStore,
  ) {}

  /** Resolves the repository a workspace belongs to and loads its run history. */
  async repoOf(paseo: PaseoApi, workspaceId: string): Promise<{ root: string; gitDir: string }> {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new Error("Espace de travail introuvable.");
    const directory = workspace.workspaceDirectory;
    const [root, gitDir] = await Promise.all([repoRoot(directory), commonDir(directory)]);
    await this.store.load(gitDir);
    return { root, gitDir };
  }

  /** The team a new run in this workspace would get. */
  async team(paseo: PaseoApi, workspaceId: string): Promise<RpcOutput<typeof getTeam>> {
    const { root } = await this.repoOf(paseo, workspaceId);
    const { settings, repoConfigPath } = await effectiveSettings(await this.readSettings(), root);
    return { profiles: settings.profiles, roles: settings.roles, thinking: settings.thinking, repoConfigPath };
  }

  async start(input: StartInput, paseo: PaseoApi): Promise<string> {
    const { root, gitDir } = await this.repoOf(paseo, input.workspaceId);
    await requireIdentity(root);
    const { settings, repoConfigPath } = await effectiveSettings(await this.readSettings(), root);
    const roles = await prepareRoles(paseo, selectRoles(settings, input.roles));
    const run = await newRun({
      workspaceId: input.workspaceId,
      repoDir: root,
      gitDir,
      request: input.request,
      planOnly: input.planOnly,
      origin: "orchestrator",
      status: "planning",
      roles,
      plannerAgentId: null,
      plan: null,
      notes: repoConfigPath ? [`Équipe lue dans ${repoConfigPath}.`] : [],
    });
    await this.persist(run);
    this.launch(run, paseo, () => this.plan(run, paseo, settings));
    return run.id;
  }

  async approve(runId: string, paseo: PaseoApi, workspaceId?: string): Promise<void> {
    const run = await this.runOf(runId, paseo, workspaceId);
    if (run.status !== "plan_ready" || this.active.has(runId)) throw new Error("Ce plan n'attend pas de validation.");
    // Flipped before any await, so a second tap or another device cannot start the run twice.
    run.status = "running";
    try {
      if (run.origin === "composer") await this.prepareComposerTeam(run, paseo);
    } catch (error) {
      run.status = "plan_ready";
      throw error;
    }
    this.launch(run, paseo, async () => {
      await this.save(run, paseo);
      const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
      await this.execute(run, paseo, limitsOf(settings));
    });
  }

  /**
   * Turns a plan that a composer planner proposed into a run waiting for approval. A plan of the same
   * planner still waiting is superseded: the conversation goes on, the newest plan is the one to run.
   */
  proposePlan(agentId: string, plan: Plan, paseo: PaseoApi): Promise<Run> {
    const next = (this.proposals.get(agentId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.recordPlan(agentId, plan, paseo));
    this.proposals.set(agentId, next);
    return next;
  }

  private async recordPlan(agentId: string, plan: Plan, paseo: PaseoApi): Promise<Run> {
    const graphError = findGraphError(plan.tasks);
    if (graphError) throw new Error(`Plan refusé : ${graphError}.`);
    const planner = await plannerSnapshot(paseo, agentId);
    const { root, gitDir } = await this.repoOf(paseo, planner.workspaceId);
    const { settings, repoConfigPath } = await effectiveSettings(await this.readSettings(), root);
    const ownRuns = this.store.list(gitDir).filter((entry) => entry.plannerAgentId === agentId);
    // The planner repeating a plan that waits or runs, in a later answer, is not a new plan.
    const same = ownRuns.find(
      (entry) => (entry.status === "plan_ready" || entry.status === "running") && JSON.stringify(entry.plan) === JSON.stringify(plan),
    );
    if (same) return same;
    for (const previous of ownRuns) {
      if (previous.status !== "plan_ready") continue;
      previous.status = "superseded";
      await this.save(previous, paseo);
    }
    const run = await newRun({
      workspaceId: planner.workspaceId,
      repoDir: root,
      gitDir,
      request: (await firstUserMessage(paseo.agents.ref(agentId))) ?? plan.goal,
      planOnly: true,
      origin: "composer",
      status: "plan_ready",
      roles: await composerRoles(paseo, settings, planner),
      plannerAgentId: agentId,
      plan,
      notes: repoConfigPath ? [`Profils lus dans ${repoConfigPath}.`] : [],
    });
    await this.save(run, paseo);
    return run;
  }

  /** Shows the team now picked in the planner's composer on its plan waiting for approval. */
  async syncComposerTeam(agentId: string, paseo: PaseoApi): Promise<string | null> {
    const planner = await plannerSnapshot(paseo, agentId);
    const { root } = await this.repoOf(paseo, planner.workspaceId);
    const waiting = () =>
      this.store.all().find((entry) => entry.plannerAgentId === agentId && entry.status === "plan_ready" && entry.origin === "composer");
    const run = waiting();
    if (!run) return null;
    const { settings } = await effectiveSettings(await this.readSettings(), root);
    const roles = await composerRoles(paseo, settings, planner);
    // An approval may have frozen the roles meanwhile; every card mount must not rewrite an unchanged run.
    if (waiting() !== run || JSON.stringify(roles) === JSON.stringify(run.roles)) return run.id;
    run.roles = roles;
    await this.save(run, paseo);
    return run.id;
  }

  /** Whether a composer planner already produced a plan, so it needs no reminder of its role. */
  async hasPlanFrom(paseo: PaseoApi, agentId: string, workspaceId: string | null): Promise<boolean> {
    // After a restart, a repository's history loads on first use.
    if (workspaceId) await this.repoOf(paseo, workspaceId).catch(() => undefined);
    return this.store.all().some((run) => run.plannerAgentId === agentId);
  }

  async cancel(runId: string, paseo: PaseoApi, workspaceId?: string): Promise<void> {
    const run = await this.runOf(runId, paseo, workspaceId);
    const active = this.active.get(runId);
    if (!active) {
      if (run.status !== "plan_ready") throw new Error("Cette exécution n'est plus en cours.");
      run.status = "cancelled";
      await this.save(run, paseo);
      return;
    }
    const wasPlanning = run.status === "planning";
    active.controller.abort();
    // Shown at once: an agent still being created cannot be interrupted, the run finishes stopping behind.
    run.status = "cancelled";
    await this.save(run, paseo);
    const agents = [...active.workers, ...(wasPlanning && active.planner ? [active.planner] : [])];
    await Promise.all(agents.map((agent) => agent.archive().catch(() => undefined)));
  }

  /** Archives the workspaces a finished run left behind (failed tasks, integration); branches stay. */
  async cleanup(runId: string, paseo: PaseoApi, workspaceId?: string): Promise<number> {
    const run = await this.runOf(runId, paseo, workspaceId);
    if (this.active.has(runId) || !TERMINAL_RUN_STATUSES.includes(run.status)) {
      throw new Error("Seule une exécution terminée peut être rangée.");
    }
    if (run.cleanedAt) throw new Error("Cette exécution est déjà rangée.");
    const results = await Promise.all([
      ...run.tasks.map((task) => this.archiveTaskWorkspace(run, task, paseo)),
      run.integration ? archiveWorkspace(paseo, run.integration.workspaceId) : Promise.resolve(false),
    ]);
    run.cleanedAt = new Date().toISOString();
    await this.save(run, paseo);
    return results.filter(Boolean).length;
  }

  /** Active runs and runs finished in the last day, across every repository loaded so far. */
  recentRuns(): Run[] {
    const since = Date.now() - 24 * 60 * 60_000;
    return this.store
      .all()
      .filter((run) => !TERMINAL_RUN_STATUSES.includes(run.status) || Date.parse(run.updatedAt) > since)
      .slice(0, 20);
  }

  /** Stops orchestrating; agents keep their history and the runs read as interrupted on next load. */
  dispose(): void {
    for (const { controller } of this.active.values()) controller.abort();
  }

  /** A run by id; after a restart its repository's history loads from the workspace the caller names. */
  private async runOf(runId: string, paseo: PaseoApi, workspaceId: string | undefined): Promise<Run> {
    if (workspaceId) await this.repoOf(paseo, workspaceId).catch(() => undefined);
    return this.store.get(runId);
  }

  /** Checks the team the planner's composer holds right now, as a run started from the panel would be. */
  private async prepareComposerTeam(run: Run, paseo: PaseoApi): Promise<void> {
    await requireIdentity(run.repoDir);
    const planner = await plannerSnapshot(paseo, requirePlanner(run));
    const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
    const roles = await prepareRoles(paseo, await composerRoles(paseo, settings, planner), ["implementer", "reviewer"]);
    run.roles = roles;
  }

  private launch(run: Run, paseo: PaseoApi, work: () => Promise<void>): void {
    const entry: ActiveRun = { controller: new AbortController(), workers: new Set(), planner: null };
    this.active.set(run.id, entry);
    const { signal } = entry.controller;
    void work()
      .catch(async (error: unknown) => {
        run.status = signal.aborted ? "cancelled" : "failed";
        run.error = signal.aborted ? null : errorMessage(error);
        for (const task of run.tasks) {
          if (!["done", "failed", "blocked", "cancelled"].includes(task.status)) task.status = "cancelled";
          task.waitingPermission = false;
        }
        await this.save(run, paseo);
      })
      .finally(() => {
        if (this.active.get(run.id) !== entry) return;
        this.active.delete(run.id);
        this.mergeQueues.delete(run.id);
      });
  }

  private async plan(run: Run, paseo: PaseoApi, settings: OrchestratorSettings): Promise<void> {
    const planner = await paseo.workspaces.ref(run.workspaceId).agents.create({
      config: agentConfig(run.roles.planner, "planner"),
      title: `Plan · ${shorten(run.request, 60)}`,
      prompt: plannerPrompt(run.request),
      labels: labels(run, "planner"),
    });
    this.activeOf(run).planner = planner;
    run.plannerAgentId = planner.id;
    await this.save(run, paseo);

    const plan = await this.askJson(run, planner, "planner", (ms) => planner.waitForFinish(ms), parsePlan, {
      timeoutMs: minutes(settings.timeoutMinutes.plan),
      onPermission: IGNORE_PERMISSION,
    });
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
    const branch = `orchestrator/${slugify(run.request)}-${run.id.slice(0, 6)}`;
    const integration = await paseo.workspaces.create({
      source: { kind: "worktree", cwd: run.repoDir, action: "branch-off", refName: run.baseRef, branchName: branch },
      title: `Intégration · ${shorten(run.request, 40)}`,
    });
    run.integration = { workspaceId: integration.id, branch, directory: await directoryOf(integration) };
    await this.save(run, paseo);
    this.checkpoint(run);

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
      await Promise.all(
        run.tasks.filter((task) => task.status === "cancelled").map((task) => this.archiveTaskWorkspace(run, task, paseo)),
      );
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
    const branch = `${integration.branch}--${index + 1}`;

    const workspace = await paseo.workspaces.create({
      source: { kind: "worktree", cwd: run.repoDir, action: "branch-off", refName: integration.branch, branchName: branch },
      title: `Tâche · ${shorten(task.title, 50)}`,
    });
    task.workspaceId = workspace.id;
    task.branch = branch;
    await this.save(run, paseo);
    this.checkpoint(run);
    const directory = await directoryOf(workspace);

    const turn = {
      access: ROLE_ACCESS.implementer,
      timeoutMs: limits.implementMs,
      onPermission: async (waiting: boolean) => {
        task.waitingPermission = waiting;
        await this.save(run, paseo);
      },
    };
    const implementer = await this.createWorker(run, workspace, "implementer", {
      title: `${task.id} · implémentation`,
      prompt: implementerPrompt(plan, planTask),
    });
    task.implementerAgentId = implementer.id;
    await this.save(run, paseo);
    await this.turn(run, implementer, (ms) => implementer.waitForFinish(ms), turn, "Implémentation");

    for (;;) {
      this.checkpoint(run);
      task.status = "reviewing";
      await this.save(run, paseo);
      const verdict = await this.review(run, task, planTask, workspace, directory, limits);
      task.verdict = verdict;
      if (!isBlocking(verdict)) break;
      if (task.round >= limits.fixRounds) throw new Error("Des constats bloquants restent après les tours de correction.");
      task.round += 1;
      task.status = "fixing";
      await this.save(run, paseo);
      await this.turn(run, implementer, (ms) => implementer.run(fixPrompt(verdict), { timeoutMs: ms }), turn, "Correction");
    }

    this.checkpoint(run);
    task.status = "merging";
    await this.save(run, paseo);
    await commitReviewed(directory, `orchestrator: ${task.title}`);
    await this.serialMerge(run.id, () =>
      mergeBranch(integration.directory, branch, `Merge ${branch} (orchestrator: ${task.title})`),
    );
    task.status = "done";
    await this.save(run, paseo);
    // Archiving takes a few seconds; the next task should not wait for it to get this slot.
    void this.archiveTaskWorkspace(run, task, paseo);
  }

  /** Asks a fresh read-only reviewer for a verdict on everything the task changed. */
  private async review(
    run: Run,
    task: TaskState,
    planTask: PlanTask,
    workspace: WorkspaceHandle,
    directory: string,
    limits: Limits,
  ): Promise<Verdict> {
    const { stat, diff } = await stagedChanges(directory);
    if (diff === "") return NO_CHANGES_VERDICT;
    if (diff.length > MAX_DIFF_CHARS) {
      throw new Error(`Le diff dépasse ${MAX_DIFF_CHARS} caractères : découpe cette tâche pour qu'elle reste relisible.`);
    }
    const reviewer = await this.createWorker(run, workspace, "reviewer", {
      title: `${task.id} · relecture ${task.round + 1}`,
      prompt: reviewerPrompt(requirePlan(run), planTask, stat, diff),
    });
    task.reviewerAgentIds.push(reviewer.id);
    await this.persist(run);
    return this.askJson(run, reviewer, "reviewer", (ms) => reviewer.waitForFinish(ms), parseVerdict, {
      timeoutMs: limits.reviewMs,
      onPermission: IGNORE_PERMISSION,
    });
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
    const active = this.activeOf(run);
    // A cancel that landed while the agent was being created could not archive it.
    if (active.controller.signal.aborted) {
      await agent.archive().catch(() => undefined);
      throw new Error("Exécution annulée.");
    }
    active.workers.add(agent);
    return agent;
  }

  /** Runs one worker turn; a worker whose turn fails (timeout, error) is archived so it stops working. */
  private async turn(
    run: Run,
    agent: AgentHandle,
    start: TurnStart,
    options: Omit<TurnOptions, "signal">,
    step: string,
  ): Promise<string> {
    const outcome = await finishTurn(agent, start, { ...options, signal: this.signalOf(run) });
    if (outcome.ok) return outcome.text;
    if (agent !== this.active.get(run.id)?.planner) await agent.archive().catch(() => undefined);
    throw new Error(`${step} : ${outcome.error}`);
  }

  /** Runs a turn that must answer with JSON, and gives the agent one chance to fix an unreadable answer. */
  private async askJson<T>(
    run: Run,
    agent: AgentHandle,
    role: Extract<Role, "planner" | "reviewer">,
    firstTurn: TurnStart,
    parse: (text: string) => ParseResult<T>,
    options: Omit<TurnOptions, "signal" | "access">,
  ): Promise<T> {
    const turn = { ...options, access: ROLE_ACCESS[role] };
    const first = parse(await this.turn(run, agent, firstTurn, turn, "Réponse"));
    if (first.ok) return first.value;
    const correction = jsonCorrectionPrompt(first.error);
    const second = parse(
      await this.turn(run, agent, (ms) => agent.run(correction, { timeoutMs: ms }), turn, "Réponse corrigée"),
    );
    if (!second.ok) throw new Error(`Réponse inexploitable après correction : ${second.error}`);
    return second.value;
  }

  /** Archives a task's worktree workspace (its branch stays) and forgets it once Paseo confirms. */
  private async archiveTaskWorkspace(run: Run, task: TaskState, paseo: PaseoApi): Promise<boolean> {
    if (task.workspaceId === null) return false;
    const archived = await archiveWorkspace(paseo, task.workspaceId);
    if (archived) {
      task.workspaceId = null;
      await this.persist(run);
    }
    return archived;
  }

  /** Merges one task at a time into the integration branch. */
  private serialMerge(runId: string, merge: () => Promise<void>): Promise<void> {
    const next = (this.mergeQueues.get(runId) ?? Promise.resolve()).catch(() => undefined).then(merge);
    this.mergeQueues.set(runId, next);
    return next;
  }

  /**
   * Saves the run and refreshes its live card in the planner's timeline. The card first appears once
   * the planner has answered, so it sits below the plan rather than above it.
   */
  private async save(run: Run, paseo: PaseoApi): Promise<void> {
    await this.persist(run);
    if (!run.plannerAgentId || run.status === "planning") return;
    await paseo.agents
      .ref(run.plannerAgentId)
      .timeline.append({
        type: "plugin",
        id: `run-${run.id}`,
        kind: RUN_CARD_KIND,
        version: RUN_CARD_VERSION,
        data: toRunCard(run),
      })
      .catch((error: unknown) => console.error("Orchestrator: timeline card update failed", errorMessage(error)));
  }

  /** A failed write must not fail a task: the state stays in memory and the next save retries. */
  private async persist(run: Run): Promise<void> {
    await this.store.save(run).catch((error: unknown) => console.error("Orchestrator: saving run failed", errorMessage(error)));
  }

  /** Stops the run's own flow once it has been cancelled. */
  private checkpoint(run: Run): void {
    if (this.signalOf(run).aborted) throw new Error("Exécution annulée.");
  }

  private signalOf(run: Run): AbortSignal {
    return this.activeOf(run).controller.signal;
  }

  private activeOf(run: Run): ActiveRun {
    const active = this.active.get(run.id);
    if (!active) throw new Error("Cette exécution n'est plus en cours.");
    return active;
  }

  private async readSettings(): Promise<OrchestratorSettings> {
    const state = await this.settings.read();
    if (state.status !== "ready") throw new Error(`Réglages de l'orchestrateur invalides : ${state.error}`);
    return state.values;
  }
}

/** Archives a workspace; an archived worktree is removed and its branch stays. */
function archiveWorkspace(paseo: PaseoApi, workspaceId: string): Promise<boolean> {
  return paseo.workspaces.archive(workspaceId).then(
    (result) => result.error === null,
    (error: unknown) => {
      console.error(`Orchestrator: archiving ${workspaceId} failed`, errorMessage(error));
      return false;
    },
  );
}

/** A composer planner as the orchestrator needs it: where it works, the model it runs, the team it was given. */
interface PlannerSnapshot {
  id: string;
  workspaceId: string;
  provider: string;
  model: string | null;
  thinking: string | null;
  mode: string | null;
  team: ComposerTeam;
}

async function plannerSnapshot(paseo: PaseoApi, agentId: string): Promise<PlannerSnapshot> {
  const agent = paseo.agents.ref(agentId);
  await agent.refresh();
  const snapshot = agent.current();
  if (!snapshot) throw new Error("L'agent planificateur est introuvable.");
  if (!snapshot.workspaceId) throw new Error("Le planificateur n'appartient à aucun espace de travail.");
  const team = composerTeamOf(snapshot.metadata);
  if (!team) throw new Error("L'orchestration n'est pas activée sur cet agent.");
  return {
    id: snapshot.id,
    workspaceId: snapshot.workspaceId,
    provider: snapshot.provider,
    model: snapshot.model,
    thinking: snapshot.thinkingOptionId ?? null,
    mode: snapshot.currentModeId,
    team,
  };
}

/** The planner as the composer configured it, and the team its composer controls picked. */
async function composerRoles(
  paseo: PaseoApi,
  settings: OrchestratorSettings,
  planner: PlannerSnapshot,
): Promise<Record<Role, Profile>> {
  // A role left on default follows the repository's team, or the plugin settings.
  const team = selectRoles(settings, {
    implementer: planner.team.implementer ?? undefined,
    reviewer: planner.team.reviewer ?? undefined,
  });
  const catalog = new ProviderCatalog(paseo);
  const [implementer, reviewer] = await Promise.all([
    withModelLabel(catalog, team.implementer),
    withModelLabel(catalog, team.reviewer),
  ]);
  const model = planner.model ?? "default";
  const listed = planner.model
    ? (await catalog.models(planner.provider).catch(() => [])).find((entry) => entry.id === model)
    : undefined;
  const plannerProfile: Profile = {
    id: "composer",
    label: listed?.label ?? (planner.model ? model : planner.provider),
    provider: planner.provider,
    model,
    thinking: planner.thinking ?? undefined,
    readMode: planner.mode ?? undefined,
  };
  return { planner: plannerProfile, implementer, reviewer };
}

/** A new run's shared fields; the base branch and the dirty-checkout note come from the repository. */
async function newRun(
  fields: Pick<
    Run,
    | "workspaceId"
    | "repoDir"
    | "gitDir"
    | "request"
    | "planOnly"
    | "origin"
    | "status"
    | "roles"
    | "plannerAgentId"
    | "plan"
    | "notes"
  >,
): Promise<Run> {
  const dirty = await hasUncommittedChanges(fields.repoDir);
  const now = new Date().toISOString();
  return {
    ...fields,
    id: randomUUID(),
    baseRef: await currentBranch(fields.repoDir),
    integration: null,
    tasks: fields.plan ? fields.plan.tasks.map(initialTask) : [],
    error: null,
    notes: [
      ...fields.notes,
      ...(dirty ? ["Les changements non commités de l'espace de travail ne sont pas inclus : l'exécution part du dernier commit."] : []),
    ],
    cleanedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function requirePlanner(run: Run): string {
  if (!run.plannerAgentId) throw new Error("Le planificateur manque.");
  return run.plannerAgentId;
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
    reviewerAgentIds: [],
    verdict: null,
    error: null,
  };
}

function limitsOf(settings: OrchestratorSettings): Limits {
  return {
    parallel: settings.parallel,
    fixRounds: settings.fixRounds,
    implementMs: minutes(settings.timeoutMinutes.implement),
    reviewMs: minutes(settings.timeoutMinutes.review),
  };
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
  return { "orchestrator.run": run.id, "orchestrator.role": role };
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
