import { z } from "zod";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginSettings } from "@getpaseo/plugin/server";
import { errorMessage, stripAccents } from "../shared/format";
import type { Locale } from "../shared/locale";
import type { ParseResult } from "../shared/json";
import { findGraphError, parsePlan, type Plan, type PlanTask } from "../shared/plan";
import {
  canRetry,
  canShip,
  isActive,
  RUN_CARD_KIND,
  RUN_CARD_VERSION,
  stopUnfinishedTasks,
  TERMINAL_RUN_STATUSES,
  TERMINAL_TASK_STATUSES,
  toRunCard,
  LIVE_RUN_KEY,
  liveRunOf,
  runReviews,
  type getTeam,
  type Run,
  type startRun,
  type TaskState,
} from "../shared/run";
import {
  composerTeamOf,
  orchestratorSettings,
  modelRef,
  patternOf,
  resolveProfile,
  ROLE_ACCESS,
  ROLES,
  workflowOf,
  type OrchestratorSettings,
  type Pattern,
  type Profile,
  type Role,
  type RoleInstructions,
  type Delivery,
  type ComposerTeam,
  type Workflow,
  AUTO_PARALLEL,
  MAX_PARALLEL,
  effectiveParallel,
  isDelegatePlanner,
} from "../shared/settings";
import { isQuotaOrRateLimitError, pickReadOnlyMode } from "../shared/provider";
import { addUsage, compactCount, roleTotalTokens, runTotalTokens, turnUsage, type UsageSnapshot } from "../shared/usage";
import { isBlocking, parseVerdict, type Finding, type Verdict } from "../shared/verdict";
import {
  agentConfig,
  finishTurn,
  firstUserMessage,
  turnOutput,
  ADVISOR_KEY,
  COMPANION_REVIEWER_KEY,
  REVIEW_ROUNDS_KEY,
  REVIEWED_TREE_KEY,
  SIDEKICK_KEY,
  SIDEKICKS_KEY,
  WORKER_KEY,
  type AgentHandle,
  type PaseoApi,
  type TurnOptions,
  type TurnOutcome,
  type WorkspaceHandle,
} from "./agents";
import { githubRepoOf, openGitHubPullRequest, requireGitHubCli } from "./forge";
import {
  applyWorktreeChanges,
  changedFiles,
  commitReviewed,
  commonDir,
  currentBranch,
  deleteBranch,
  discardUncommitted,
  filesWithConflictMarkers,
  freshestBase,
  hasTrackedChanges,
  hasUncommittedChanges,
  headOf,
  isBranchMerged,
  keepLeftovers,
  mergeBranch,
  pushBranch,
  remoteFor,
  remoteUrl,
  tipOf,
  replayOnto,
  requireBranch,
  repoRoot,
  requireIdentity,
  restoreReviewedState,
  reviewedState,
  snapshotBranch,
  stagedChanges,
  treeChanges,
  treeOf,
  uncommitSince,
  workingTree,
} from "./git";
import {
  advisorPrompt,
  companionFixPrompt,
  companionReviewFollowUp,
  companionReviewLeft,
  companionReviewNote,
  companionReviewPrompt,
  consolidateSidekickReports,
  integrationVerifyFixPrompt,
  REVIEW_SHAPE_REMINDER,
  advisorQuestion,
  blockedQuestion,
  MAX_PLANNER_QUESTIONS,
  plannerAnswerPrompt,
  plannerQuestionPrompt,
  taskFailedReport,
  escalationPrompt,
  formatRunStatus,
  isBlockedSidekickReport,
  plannerReviewPrompt,
  runOutcomeReport,
  sidekickBrief,
  sidekickPrompt,
  sidekickReport,
  deliveredElsewhere,
  sidekicksStoppedByReload,
  stillRunningNote,
  type SidekickChanges,
  type VerifyEvidence,
  verifyFailedVerdict,
  verifyFixPrompt,
  conflictMarkersVerdict,
  conflictPrompt,
  finalFixPrompt,
  finalReviewFollowUpPrompt,
  finalReviewPrompt,
  fixPrompt,
  implementerPrompt,
  jsonCorrectionPrompt,
  MAX_DIFF_CHARS,
  MAX_HANDOFF_FILES,
  MAX_HANDOFF_SUMMARY_CHARS,
  NO_CHANGES_VERDICT,
  plannerPrompt,
  planReviewPrompt,
  planRevisionPrompt,
  quotaContinuationPrompt,
  redoPrompt,
  reviewerPrompt,
  reviewFollowUpPrompt,
  scopeFixPrompt,
  scopeViolationVerdict,
  type UpstreamHandoff,
} from "./prompts";
import { FixLoopTracker, ModelCooldownCache, failureFingerprint } from "./guardrails";
import { runVerifyCommand, type VerifyResult } from "./verify";
import { KeyedQueue } from "./queue";
import {
  composerRoles,
  effectiveSettings,
  plannerSnapshot,
  prepareRoles,
  selectRoles,
  type PlannerSnapshot,
} from "./roles";
import { blockedTasks, checkScope, readyTasks, retryTasks, type ScopeCheckResult } from "./schedule";
import type { RunStore } from "./store";
import { messageIn, SERVER_TEXT, UserError, type Message, type ServerText } from "./text";

type StartInput = RpcInput<typeof startRun>;
type TurnStart = Parameters<typeof finishTurn>[1];

/** What the run needs from the settings once the plan is approved. */
interface Limits
  extends Pick<
    Workflow,
    | "parallel"
    | "fixRounds"
    | "freshReviewer"
    | "delivery"
    | "review"
    | "reviewBy"
    | "planReview"
    | "finalReview"
    | "escalate"
    | "backgroundWorkers"
    | "runVerifyCommand"
    | "integrationVerifyCommand"
    | "scopeEnforcement"
    | "maxTaskTokens"
    | "maxRunTokens"
  > {
  planMs: number;
  implementMs: number;
  reviewMs: number;
}

interface BudgetState {
  exceeded: boolean;
  pausedNoted: boolean;
}

/** What a task's reviews carry from one round to the next. */
interface ReviewThread {
  /**
   * The reviewer that goes on, with the staged tree it judged last and the base that tree was taken from;
   * null before its first review or with a fresh reviewer per round.
   */
  reviewer: { agent: AgentHandle; tree: string; base: string } | null;
  /** The implementer's summaries since the last verdict; null until the work changes. */
  since: { summary: string } | null;
  /** The last verdict a reviewer gave, not one the orchestrator made up (no changes, markers left). */
  verdict: Verdict | null;
  /** The staged tree the last review was shown: the commit must hold exactly this. Absent with review off. */
  shownTree?: string;
  /** Models already tried for this task's review, to avoid repeating an exhausted fallback. */
  tried: Set<string>;
  /** Profile currently assigned to this task's dedicated reviewer. */
  profile: Profile;
}

/** A run in progress: its cancel switch and the agents a cancel must stop. */
interface ActiveRun {
  controller: AbortController;
  workers: Set<AgentHandle>;
  /** Stopped by a cancel only while it is still planning. */
  planner: AgentHandle | null;
  /** The careful workflow's critic: it reviews the plan, then the whole change in the same conversation. */
  critic: AgentHandle | null;
  /** Wakes a paused `execute` loop immediately on `resumeDispatch` or cancellation. */
  wakeDispatch: (() => void) | null;
}

/** Live or freshly finished task worker state preserved across a plugin reload. */
interface AdoptedTask {
  mode: "running" | "finished";
  workspace: WorkspaceHandle;
  directory: string;
  branch: string;
  baseSha: string;
  implementer: AgentHandle | null;
  summary: string;
}

/** In-flight delegated sidekick turn, used for wave batching, `wait_delegates`, and `cancel_delegate`. */
interface ActiveSidekickTask {
  id: string;
  leadId: string;
  slot: string;
  /** Physical pool key (`pool-1`..`pool-N`) for checkout reuse, or unique `wt-*` key for isolated worktree tasks. */
  poolKey: string;
  modelLabel: string;
  agent: AgentHandle | null;
  worktreeWorkspaceId: string | null;
  worktreeBranch: string | null;
  lead: AgentHandle;
  startedAt: number;
  abortController: AbortController;
  done: Promise<string>;
  resolveDone(report: string): void;
  turnSettled: Promise<void>;
  consumedByWait: boolean;
  cancelled: boolean;
  report: string | null;
  /** Its report was handed to a waiting lead: a second wait or the wave flush must not deliver it again. */
  claimed: boolean;
  /** Shared-checkout slots without `files` that ran while this one did: its diff may hold their edits. */
  overlapped: Set<string>;
  /** The files of shared-checkout slots that ran while this one did: their edits are not this slot's overreach. */
  overlappedFiles: string[];
  /** A worktree slot's work was committed on `worktreeBranch` (a cancel may only claim it then). */
  keptOnBranch: boolean;
  /** Shared-checkout state when the turn started, to tell the lead what a cancelled slot left behind. */
  before: string | null;
  checkout: string;
  files: string[] | undefined;
}


const IGNORE_PERMISSION = async () => undefined;

/** The recent runs screen lists at most this many, newest first. */
const RECENT_RUNS_LIMIT = 20;

/** Times a task is replayed on a moved integration branch before its conflict fails it. */
const MAX_REPLAYS = 2;

/** Files a scope warning names in the run's notes; the others are counted. */
const MAX_SCOPE_NOTE_FILES = 10;

export class Engine {
  private readonly active = new Map<string, ActiveRun>();
  /**
   * One change at a time per run: merging a task into its integration branch, retrying, cleaning up,
   * opening its pull request, merging it. A cleanup cannot archive the worktree a retry just kept.
   */
  private readonly serial = new KeyedQueue();
  /** One plan at a time per composer planner, so two quick proposals cannot both stay launchable. */
  private readonly proposals = new KeyedQueue();
  private disposing = false;
  /** Merges into a user's checkout, one at a time per checkout. */
  private readonly checkouts = new KeyedQueue();
  /** One advisor question at a time per executor. */
  private readonly advisors = new KeyedQueue();
  /** One brief handed over at a time per lead; the sidekick then works on its own. */
  private readonly sidekicks = new KeyedQueue();
  /** One sidekick task at a time per sidekick, past the tool call that handed it over. */
  private readonly sidekickTurns = new KeyedQueue();
  /** An executor's turns are reviewed one after the other. */
  private readonly executorTurns = new KeyedQueue();
  /** The other ways of working's reviews, one at a time per lead or executor. */
  private readonly companionReviews = new KeyedQueue();
  /** In-flight delegated sidekick turns, keyed by lead agent id then task id. */
  private readonly activeSidekickTasks = new Map<string, Map<string, ActiveSidekickTask>>();
  /** Last logical slot -> poolKey affinity per lead so follow-ups keep prompt cache without growing open chats. */
  private readonly slotAffinity = new Map<string, Map<string, string>>();
  /** Serializes applying isolated sidekick worktree patches into each lead's checkout. */
  private readonly leadMerges = new KeyedQueue();
  /** Finished async sidekick reports waiting for the rest of the wave (or `wait_delegates`). */
  private readonly bufferedSidekickReports = new Map<string, Array<{ taskId: string; slot: string; report: string }>>();
  /** Since when a lead's finished reports wait for its other slots, and the timer that sends them anyway. */
  private readonly reportHolds = new Map<string, { since: number; timer: ReturnType<typeof setTimeout> | null }>();
  /** One task review at a time in a planner's conversation, for a workflow where the planner reviews. */
  private readonly plannerReviews = new KeyedQueue();
  /** Failed tasks waiting to be told to their run's planner, together. */
  private readonly failureReports = new Map<string, Set<string>>();
  /** The last live summary written on each run's planner, to write only what changed. */
  private readonly liveRuns = new Map<string, string>();
  private readonly plannerHandles = new Map<string, AgentHandle>();
  /** Composer planners asked to correct their plan after its review, by planner id. */
  private readonly revisions = new Map<string, { run: Run; resolve(plan: Plan): void }>();
  /** Each agent's usage after its last turn, from which the next turn's own usage is worked out. */
  private readonly usageSeen = new WeakMap<AgentHandle, UsageSnapshot>();
  /** Shared per-model quota/429 cooldown tracker across parallel tasks and sidekick slots. */
  private readonly cooldowns: ModelCooldownCache;
  /** Serializes per-repository load + interrupted-run reconciliation so concurrent callers never bypass it. */
  private readonly reconciliations = new Map<string, Promise<void>>();

  constructor(
    private readonly settings: PluginSettings<typeof orchestratorSettings.schema>,
    private readonly store: RunStore,
    now: () => number = Date.now,
  ) {
    this.cooldowns = new ModelCooldownCache(now);
  }

  /** Resolves the repository a workspace belongs to and loads its run history. */
  async repoOf(paseo: PaseoApi, workspaceId: string): Promise<{ root: string; gitDir: string }> {
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace) throw new UserError((t) => t.workspaceNotFound());
    const directory = workspace.workspaceDirectory;
    const [root, gitDir] = await Promise.all([repoRoot(directory), commonDir(directory)]);
    const autoResumeIds: string[] = [];
    let inflight = this.reconciliations.get(gitDir);
    if (!inflight) {
      inflight = (async () => {
        await this.store.load(gitDir);
        for (const run of this.store.takeInterrupted()) {
          const reconciled = await this.reconcileInterrupted(run, paseo).catch((error: unknown) => {
            console.error(`Orchestrator: reconciling interrupted run ${run.id} failed`, errorMessage(error));
            return { autoResume: false, adoptedCount: 0 };
          });
          let saved = false;
          try {
            await this.store.save(run);
            saved = true;
          } catch (error: unknown) {
            if (run.status === "interrupted") run.needsReconciliation = true;
            console.error(`Orchestrator: saving interrupted run ${run.id} failed`, errorMessage(error));
          }
          if (saved) void this.refreshTimelineCard(run, paseo);
          if (saved && reconciled.autoResume && !this.disposing) {
            autoResumeIds.push(run.id);
            continue;
          }
          const recent = Date.now() - Date.parse(run.updatedAt) < RECENT_INTERRUPTED_MS;
          if (saved && recent && !this.disposing && run.origin === "composer" && run.plannerAgentId) {
            void this.notifyPlannerOfRun(run, paseo);
          }
        }
      })();
      this.reconciliations.set(gitDir, inflight);
    }
    try {
      await inflight;
    } finally {
      if (this.reconciliations.get(gitDir) === inflight) this.reconciliations.delete(gitDir);
    }
    for (const runId of autoResumeIds) {
      if (this.disposing) break;
      void this.retry(runId, paseo, undefined, true).catch(async (error: unknown) => {
        console.error(`Orchestrator: auto-resuming run ${runId} failed`, errorMessage(error));
        if (this.disposing || this.active.has(runId) || !this.store.has(runId)) return;
        const failedRun = this.store.get(runId);
        if (failedRun.status === "interrupted") {
          failedRun.notes.push(textOf(failedRun).autoStartFailed(messageIn(failedRun.locale, error)));
          await this.save(failedRun, paseo);
        }
      });
    }
    return { root, gitDir };
  }

  /**
   * Probes whether an interrupted task can be seamlessly adopted on its existing branch and worktree without
   * spawning a fresh worktree: either its implementer is still running/initializing, or it finished cleanly
   * while the plugin was offline and left real changes since `task.baseSha`.
   */
  private async probeAdoptableTask(run: Run, task: TaskState, paseo: PaseoApi): Promise<AdoptedTask | null> {
    if (!run.integration || task.status === "done" || !task.workspaceId || !task.branch || !task.baseSha || !task.implementerAgentId) {
      return null;
    }
    const workspace = paseo.workspaces.ref(task.workspaceId);
    const ws = await workspace.refresh().catch(() => null);
    const directory = ws?.workspaceDirectory;
    if (!ws || ws.archivingAt || !directory || !existsSync(directory)) return null;
    const branch = await currentBranch(directory).catch(() => null);
    if (branch !== task.branch) return null;

    const agent = paseo.agents.ref(task.implementerAgentId);
    const current = await agent.refresh().then(() => agent.current(), () => null);
    if (!current || current.archivedAt) return null;

    if (current.status === "running" || current.status === "initializing") {
      return { mode: "running", workspace, directory, branch, baseSha: task.baseSha, implementer: agent, summary: "" };
    }
    if (current.status === "idle" || current.status === "closed") {
      const [baseTree, afterTree] = await Promise.all([
        treeOf(directory, task.baseSha).catch(() => null),
        workingTree(directory).catch(() => null),
      ]);
      if (!baseTree || !afterTree || baseTree === afterTree) return null;
      const output = await turnOutput(agent, null).catch(() => ({ text: "", tools: [] }));
      if (output.text.trim() === "") return null;
      return {
        mode: "finished",
        workspace,
        directory,
        branch,
        baseSha: task.baseSha,
        implementer: current.status === "idle" ? agent : null,
        summary: output.text.trim(),
      };
    }
    return null;
  }

  /**
   * Reconciles a run that was interrupted by a plugin reload or daemon restart: promotes any task whose
   * branch already merged into the integration branch (preserving handoff records and archiving leftovers),
   * detects adoptable live/finished workers so the run can resume without discarding their work, saves
   * uncommitted edits from stopped non-adoptable workers, and marks fully merged runs shippable.
   */
  private async reconcileInterrupted(run: Run, paseo: PaseoApi): Promise<{ autoResume: boolean; adoptedCount: number }> {
    run.dispatchPaused = false;
    const archivePromises: Promise<unknown>[] = [];
    if (run.integration && existsSync(run.repoDir)) {
      for (const task of run.tasks) {
        if (task.status === "done" || !task.branch || !task.baseSha) continue;
        const merged = await isBranchMerged(run.repoDir, task.branch, run.integration.branch, task.baseSha).catch(
          () => false,
        );
        if (!merged) continue;
        const concreteFiles = await changedFiles(run.repoDir, task.baseSha, `refs/heads/${task.branch}`).catch(() => []);
        const oldAgentIds = [...(task.implementerAgentId ? [task.implementerAgentId] : []), ...task.reviewerAgentIds];
        task.status = "done";
        task.error = null;
        task.waitingPermission = false;
        task.replayedFiles = [];
        task.implementerAgentId = null;
        task.reviewerAgentIds = [];
        if (!task.handoff) {
          task.handoff = {
            files: (concreteFiles.length > 0 ? concreteFiles : task.files).slice(0, MAX_HANDOFF_FILES),
            summary: "Merged before reload.",
          };
        }
        run.notes.push(textOf(run).noteReconciledMerged(task.title));
        for (const id of oldAgentIds) archivePromises.push(archiveAgent(paseo.agents.ref(id)).catch(() => undefined));
        archivePromises.push(this.archiveTaskWorkspace(run, task, paseo));
      }
    }

    let adoptedCount = 0;
    for (const task of run.tasks) {
      if (task.status === "done") continue;
      if (await this.probeAdoptableTask(run, task, paseo)) {
        adoptedCount += 1;
        continue;
      }
      if (!task.implementerAgentId || task.workspaceId === null || !task.branch) continue;
      const agent = paseo.agents.ref(task.implementerAgentId);
      const current = await agent.refresh().then(() => agent.current(), () => null);
      if (!current || current.archivedAt) continue;
      if (current.status !== "running" && current.status !== "initializing") {
        const ws = await paseo.workspaces.ref(task.workspaceId).refresh().catch(() => null);
        const dir = ws?.workspaceDirectory;
        if (ws && !ws.archivingAt && dir && existsSync(dir)) {
          await keepLeftovers(dir, task.branch, `chore(orchestrator): reload snapshot ${task.title}`).catch(() => undefined);
        }
      }
    }
    if (archivePromises.length > 0) await Promise.all(archivePromises);

    const doneCount = run.tasks.filter((task) => task.status === "done").length;
    const needsVerify = Boolean(run.workflow?.integrationVerifyCommand?.trim());
    const needsFinal = runReviews(run.workflow, run.plan).finalReview;
    // Every check the workflow asks for already cleared the change (or none is asked): nothing is left to run.
    const cleared = (status: string | undefined) => status === "passed" || status === "fixed";
    const checksCleared =
      (!needsVerify || cleared(run.integrationVerify?.status)) && (!needsFinal || cleared(run.finalReview?.status));
    if (run.tasks.length > 0 && doneCount === run.tasks.length && run.integration) {
      if (checksCleared) {
        run.status = "done";
        run.error = null;
        run.integration.reviewedTip = await tipOf(run.repoDir, run.integration.branch).catch(() => undefined);
        run.remote = await remoteFor(run.repoDir, run.baseRef).catch(() => undefined);
      } else {
        if (needsVerify && !run.integrationVerify) run.integrationVerify = { status: "failed", findings: [] };
        if (needsFinal && !run.finalReview) run.finalReview = { status: "failed", findings: [] };
        run.notes.push(textOf(run).noteInterruptedResumable(doneCount, run.tasks.length));
      }
    } else if (doneCount > 0 && adoptedCount === 0) {
      run.notes.push(textOf(run).noteInterruptedResumable(doneCount, run.tasks.length));
    }

    if (!this.disposing) run.needsReconciliation = false;
    const autoResume =
      !this.disposing &&
      run.status === "interrupted" &&
      run.integration !== null &&
      run.plan !== null &&
      adoptedCount > 0 &&
      canRetry(toRunCard(run));
    return { autoResume, adoptedCount };
  }

  /** The team a new run in this workspace would get. */
  async team(paseo: PaseoApi, workspaceId: string): Promise<RpcOutput<typeof getTeam>> {
    const { root } = await this.repoOf(paseo, workspaceId);
    const { settings, repoConfigPath } = await effectiveSettings(await this.readSettings(), root);
    const { profiles, roles, thinking, modes } = settings;
    return { profiles, roles, thinking, modes, repoConfigPath };
  }

  async start(input: StartInput, paseo: PaseoApi): Promise<string> {
    const { root, gitDir } = await this.repoOf(paseo, input.workspaceId);
    await requireIdentity(root);
    const { settings, repoConfigPath } = await effectiveSettings(await this.readSettings(), root);
    const roles = await prepareRoles(paseo, selectRoles(settings, input.roles), rolesAtWork(workflowOf(settings), ROLES));
    const run = await newRun({
      workspaceId: input.workspaceId,
      repoDir: root,
      gitDir,
      request: input.request,
      planOnly: input.planOnly,
      origin: "orchestrator",
      status: "planning",
      roles,
      workflow: { ...workflowOf(settings), autoStart: !input.planOnly },
      plannerAgentId: null,
      plan: null,
      locale: input.locale,
      notes: repoConfigPath ? [SERVER_TEXT[input.locale].noteRepoTeam(repoConfigPath)] : [],
    });
    await this.persist(run);
    if (this.disposing) return run.id;
    this.launch(run, paseo, () => this.plan(run, paseo, settings));
    return run.id;
  }

  async approve(runId: string, paseo: PaseoApi, workspaceId?: string): Promise<void> {
    const run = await this.runOf(runId, paseo, workspaceId);
    if (run.status !== "plan_ready" || this.active.has(runId)) throw new UserError((t) => t.planNotWaiting());
    // Flipped before any await, so a second tap or another device cannot start the run twice.
    run.status = "running";
    try {
      await requireIdentity(run.repoDir);
      if (run.origin === "composer") {
        await this.prepareComposerTeam(run, paseo, await plannerSnapshot(paseo, requirePlanner(run)));
      }
    } catch (error) {
      run.status = "plan_ready";
      throw error;
    }
    if (this.disposing) {
      run.status = "plan_ready";
      return;
    }
    this.launch(run, paseo, async () => {
      await this.save(run, paseo);
      const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
      await this.execute(run, paseo, limitsOf(settings, run.workflow));
    });
  }

  /**
   * Turns a plan that a composer planner proposed into a run waiting for approval. A plan of the same
   * planner still waiting is superseded: the conversation goes on, the newest plan is the one to run.
   */
  /**
   * `viaTool`: the planner handed the plan over with its tool. A plan only found in a json block of its answer may
   * be a draft it was showing: it never starts on its own.
   */
  proposePlan(agentId: string, plan: Plan, paseo: PaseoApi, viaTool = true): Promise<Run> {
    // A plan the engine asked for after the plan's review corrects the running run, rather than start another.
    const revision = this.revisions.get(agentId);
    if (revision) {
      const graphError = findGraphError(plan.tasks);
      if (graphError) return Promise.reject(new UserError((t) => t.planRejected(graphError)));
      this.revisions.delete(agentId);
      revision.resolve(plan);
      return Promise.resolve(revision.run);
    }
    return this.proposals.run(agentId, () => this.recordPlan(agentId, plan, paseo, viaTool));
  }

  private async recordPlan(agentId: string, plan: Plan, paseo: PaseoApi, viaTool: boolean): Promise<Run> {
    const graphError = findGraphError(plan.tasks);
    if (graphError) throw new UserError((t) => t.planRejected(graphError));
    const planner = await plannerSnapshot(paseo, agentId);
    const { root, gitDir } = await this.repoOf(paseo, planner.workspaceId);
    const { settings, repoConfigPath } = await effectiveSettings(await this.readSettings(), root);
    const ownRuns = this.store.list(gitDir).filter((entry) => entry.plannerAgentId === agentId);
    // The planner repeating a plan that waits or runs, in a later answer, is not a new plan.
    const same = ownRuns.find(
      (entry) => (entry.status === "plan_ready" || entry.status === "running") && JSON.stringify(entry.plan) === JSON.stringify(plan),
    );
    if (same) return same;
    // The new plan is built first: one that cannot be built leaves the previous one waiting, not nothing.
    const run = await newRun({
      workspaceId: planner.workspaceId,
      repoDir: root,
      gitDir,
      request: (await firstUserMessage(paseo.agents.ref(agentId))) ?? plan.goal,
      planOnly: true,
      origin: "composer",
      status: "plan_ready",
      roles: await composerRoles(paseo, settings, planner),
      workflow: workflowOf(settings, planner.team.workflow),
      plannerAgentId: agentId,
      plan,
      locale: planner.team.locale,
      notes: repoConfigPath ? [SERVER_TEXT[planner.team.locale].noteRepoTeam(repoConfigPath)] : [],
    });
    for (const previous of ownRuns) {
      if (previous.status !== "plan_ready") continue;
      previous.status = "superseded";
      await this.save(previous, paseo);
    }
    if (!viaTool && run.workflow?.autoStart) {
      run.workflow = { ...run.workflow, autoStart: false };
      run.notes.push(textOf(run).autoStartJson());
    }
    await this.save(run, paseo);
    if (!run.workflow?.autoStart) return run;
    // A plan that corrects one still running, or repeats one that already ran, waits for the user: starting it
    // would run the same work twice, and could push or merge it twice.
    const busy = ownRuns.some((entry) => isActive(entry.status));
    const repeated = ownRuns.some((entry) => entry.integration !== null && JSON.stringify(entry.plan) === JSON.stringify(plan));
    if (busy || repeated) {
      // It now waits for approval, and its card says so.
      run.workflow = { ...run.workflow, autoStart: false };
      run.notes.push(textOf(run).autoStartHeld(busy));
      await this.save(run, paseo);
      return run;
    }
    // A planner whose last run used up the user's token budget does not spend more without them.
    if (lastRunOverBudget(ownRuns)) {
      run.workflow = { ...run.workflow, autoStart: false };
      run.notes.push(textOf(run).autoStartOverBudget());
      await this.save(run, paseo);
      return run;
    }
    await this.startProposed(run, paseo);
    return run;
  }

  /** Starts a plan whose workflow skips the approval; a plan that cannot start waits for the user instead. */
  private async startProposed(run: Run, paseo: PaseoApi): Promise<void> {
    try {
      await this.approve(run.id, paseo);
    } catch (error) {
      if (run.workflow) run.workflow = { ...run.workflow, autoStart: false };
      run.notes.push(textOf(run).autoStartFailed(messageIn(run.locale, error)));
      await this.save(run, paseo);
    }
  }

  /** The language of a run, for what its workers are told; English when the run is unknown. */
  runLocale(runId: string): Locale {
    try {
      return this.store.get(runId).locale;
    } catch {
      return "en";
    }
  }

  /**
   * An implementer's question to its run's planner, through `ask_planner`. The planner holds the plan's intent and
   * the code it read, in its cache: it answers in its own conversation, one question at a time with its reviews, as
   * the implementer's message so the user sees it. A task asks a bounded number of questions per attempt.
   */
  async askPlanner(implementerId: string, runId: string, question: string, paseo: PaseoApi, signal: AbortSignal): Promise<string> {
    let run: Run;
    try {
      run = this.store.get(runId);
    } catch {
      throw new UserError((t) => t.notAnImplementer());
    }
    const task = run.tasks.find((entry) => entry.implementerAgentId === implementerId);
    if (!task || run.status !== "running") throw new UserError((t) => t.notAnImplementer());
    return this.askPlannerFor(run, task, question, paseo, signal);
  }

  private async askPlannerFor(run: Run, task: TaskState, question: string, paseo: PaseoApi, signal: AbortSignal): Promise<string> {
    const plannerId = run.plannerAgentId;
    if (!plannerId) throw new UserError((t) => t.noPlannerToAsk());
    if (task.questions >= MAX_PLANNER_QUESTIONS) throw new UserError((t) => t.questionsExhausted(MAX_PLANNER_QUESTIONS));
    task.questions += 1;
    await this.save(run, paseo);
    // Paseo gives a tool call ten minutes: the planner answers within nine, or the implementer decides alone.
    const deadline = Date.now() + ADVISOR_MAX_MS;
    const prompt = plannerQuestionPrompt(task, question);
    const answer = await this.plannerReviews.run(plannerId, async () => {
      const planner = this.plannerHandle(paseo, run, plannerId);
      const current = await planner.refresh().then(() => planner.current(), () => null);
      if (!current || current.archivedAt || current.status === "closed") throw new UserError((t) => t.noPlannerToAsk());
      const left = () => deadline - Date.now();
      await this.idle(run, planner, Math.max(0, left() - 60_000));
      // The user's conversation: only this answer is the run's, so the count starts from where it stands now.
      if (planner !== this.active.get(run.id)?.planner) await this.baselineUsage(planner, true);
      const send = { sourceAgentId: task.implementerAgentId ?? undefined, activeTurnBehavior: "queue" as const };
      const outcome = await finishTurn(planner, (ms) => planner.run(prompt, { timeoutMs: ms, ...send }), {
        timeoutMs: Math.max(30_000, left()),
        signal,
        access: "read",
        onPermission: IGNORE_PERMISSION,
      });
      await planner.refresh().catch(() => undefined);
      this.recordUsage(run, "planner", planner, undefined, task);
      if (!outcome.ok) throw new UserError((t) => t.stepFailed(t.role.planner, outcome.error(t)));
      return outcome.text.trim();
    });
    if (!answer) throw new UserError((t) => t.noPlannerToAsk());
    run.notes.push(textOf(run).noteAskedPlanner(task.id));
    await this.save(run, paseo);
    return answer;
  }

  /**
   * The advisor pattern: answers an executor's question with its advisor, created on the first question in the
   * executor's workspace, read-only, then continued so the provider serves what it already read from its cache.
   * One question at a time per executor. Falls back on quota/rate limits to configured planner fallbacks.
   */
  askAdvisor(executorId: string, question: string, paseo: PaseoApi, signal: AbortSignal): Promise<string> {
    // Paseo's ten minutes count from the tool call: time spent waiting behind an earlier question is gone.
    const deadline = Date.now() + ADVISOR_MAX_MS;
    return this.advisors.run(executorId, async () => {
      // Read now, behind any earlier question: a second call must see the advisor the first one created.
      const executor = paseo.agents.ref(executorId);
      await executor.refresh();
      const snapshot = executor.current();
      const team = composerTeamOf(snapshot?.metadata);
      const settings = await this.readSettings();
      // The advisor picked in the dialog, else the settings' planner: the strong model the user already chose.
      const pick = team ? advisorPickOf(team, settings) : null;
      if (!team || !pick) throw new UserError((t) => t.noAdvisor());
      if (!snapshot?.workspaceId) throw new UserError((t) => t.executorWithoutWorkspace());
      // Paseo gives a tool call ten minutes: the advisor answers within nine, or the executor carries on alone.
      const remainingMs = () => Math.min(minutes(settings.timeoutMinutes.review), deadline - Date.now());
      const initialTimeoutMs = remainingMs();
      if (initialTimeoutMs < 30_000) throw new UserError((t) => t.advisorBusy());
      const choice = JSON.stringify([pick.profile, pick.thinking]);
      const known = AdvisorRefSchema.safeParse(snapshot.metadata?.[ADVISOR_KEY]).data;
      const tried = new Set<string>();
      const profile = resolveProfile(settings.profiles, pick.profile);
      if (!profile) throw new UserError((t) => t.notAProfileOrModel(t.advisorTitle(), pick.profile));
      tried.add(modelRef(profile.provider, profile.model));

      let quotaFailedOnKnown = false;
      let lastError: Message = (t) => t.agentFailed();

      if (known) {
        const advisor = paseo.agents.ref(known.id);
        const current = await advisor.refresh().then(() => advisor.current(), () => null);
        const alive = current !== null && !current.archivedAt;
        if (alive && known.choice === choice) {
          if (current.provider && current.model) tried.add(modelRef(current.provider, current.model));
          const ask = (ms: number) =>
            advisor.run(advisorQuestion(question), { timeoutMs: ms, sourceAgentId: executorId, activeTurnBehavior: "queue" });
          const outcome = await finishTurn(advisor, ask, {
            timeoutMs: initialTimeoutMs,
            signal,
            access: "read",
            onPermission: IGNORE_PERMISSION,
          });
          if (outcome.ok) return outcome.text;
          const raw = outcome.rawError ?? outcome.error(SERVER_TEXT.en);
          if (!isQuotaOrRateLimitError(raw)) {
            // A timed-out or interrupted advisor would keep spending the strong model and hold up the next question.
            await archiveAgent(advisor);
            throw new UserError((t) => t.stepFailed(t.advisorTitle(), outcome.error(t)));
          }
          if (current.provider && current.model) this.cooldowns.mark(modelRef(current.provider, current.model), raw);
          quotaFailedOnKnown = true;
          lastError = outcome.error;
          await archiveAgent(advisor);
        } else if (alive) {
          // Another model picked since: the old advisor stops, a new one starts with it.
          await archiveAgent(advisor);
        }
      }

      const thinking = pick.thinking ?? profile.thinking;
      const advisorFallbacks = workflowOf(settings, team.workflow).fallbacks.planner;
      const primaryAdvisor = { ...profile, ...(thinking ? { thinking } : {}) };
      const pickedAdvisor = quotaFailedOnKnown
        ? null
        : await this.pickAvailableProfile(paseo, settings, "planner", primaryAdvisor, advisorFallbacks, "planner");
      if (pickedAdvisor?.skippedFrom) {
        tried.add(modelRef(pickedAdvisor.profile.provider, pickedAdvisor.profile.model));
      }
      const advisorCandidate = pickedAdvisor?.profile ?? primaryAdvisor;
      let currentAdvisor: Profile | null = quotaFailedOnKnown
        ? await this.nextFallback(paseo, settings, "planner", tried, "planner", advisorFallbacks)
        : await prepareRoles(
            paseo,
            { planner: advisorCandidate, implementer: advisorCandidate, reviewer: advisorCandidate },
            ["planner"],
          )
            .then((prepared) => prepared.planner)
            .catch(async (error) => {
              const raw = messageIn("en", error);
              if (!isQuotaOrRateLimitError(raw)) throw error;
              this.cooldowns.mark(modelRef(advisorCandidate.provider, advisorCandidate.model), raw);
              lastError = (t) => messageIn(team.locale, error) || t.agentFailed();
              return this.nextFallback(paseo, settings, "planner", tried, "planner", advisorFallbacks);
            });

      const workflow = workflowOf(settings, team.workflow);
      while (currentAdvisor) {
        if (signal.aborted) throw new UserError((t) => t.runCancelled());
        const timeoutMs = remainingMs();
        if (timeoutMs < 30_000) throw new UserError((t) => t.advisorBusy());
        const advisor = await paseo.workspaces.ref(snapshot.workspaceId).agents.create({
          config: agentConfig(currentAdvisor, "planner"),
          title: SERVER_TEXT[team.locale].advisorTitle(),
          prompt: advisorPrompt(question, workflow.instructions.advisor),
          parent: executorId,
          background: workflow.backgroundWorkers,
          labels: { "orchestrator.role": "advisor" },
          metadata: { [WORKER_KEY]: "advisor" },
        });
        try {
          await executor.setMetadata({ [ADVISOR_KEY]: { id: advisor.id, choice } });
        } catch (error) {
          // An advisor nobody can find again would only cost a turn.
          await archiveAgent(advisor);
          throw error;
        }
        const outcome = await finishTurn(advisor, (ms) => advisor.waitForFinish(ms), {
          timeoutMs,
          signal,
          access: "read",
          onPermission: IGNORE_PERMISSION,
        });
        if (outcome.ok) return outcome.text;
        const raw = outcome.rawError ?? outcome.error(SERVER_TEXT.en);
        await archiveAgent(advisor);
        if (!isQuotaOrRateLimitError(raw)) throw new UserError((t) => t.stepFailed(t.advisorTitle(), outcome.error(t)));
        this.cooldowns.mark(modelRef(currentAdvisor.provider, currentAdvisor.model), raw);
        lastError = outcome.error;
        currentAdvisor = await this.nextFallback(paseo, settings, "planner", tried, "planner", advisorFallbacks);
      }
      throw new UserError((t) => t.stepFailed(t.advisorTitle(), lastError(t)));
    });
  }

  /**
   * The other ways of working's reviewer: judges what the sidekick did for a brief, or what the executor changed in
   * a turn, between two trees of the owner's checkout. It runs read-only in the owner's workspace and goes on from
   * one review to the next, so the provider serves what it already read from its cache. One review at a time per
   * owner. Null when nothing changed.
   */
  reviewCompanion(
    paseo: PaseoApi,
    ownerId: string,
    {
      what,
      asked,
      from,
      to,
      files,
      target,
    }: { what: string; asked: string; from: string; to: string; files?: readonly string[]; target?: { workspaceId: string; cwd: string } },
  ): Promise<Verdict | null> {
    return this.companionReviews.run(ownerId, async () => {
      const owner = paseo.agents.ref(ownerId);
      await owner.refresh();
      const snapshot = owner.current();
      const team = composerTeamOf(snapshot?.metadata);
      if (!team || !snapshot?.workspaceId) throw new UserError((t) => t.executorWithoutWorkspace());
      const reviewCwd = target?.cwd ?? snapshot.cwd;
      const reviewWorkspaceId = target?.workspaceId ?? snapshot.workspaceId;
      const changes = await treeChanges(reviewCwd, from, to, files);
      if (changes.diff === "") return null;
      const settings = await this.readSettings();
      const workflow = workflowOf(settings, team.workflow);
      // The reviewer picked in the dialog, else the settings' reviewer, else the owner's own model.
      const own = snapshot.model ? modelRef(snapshot.provider, snapshot.model) : "";
      const picked = team.reviewer ?? { profile: settings.roles.reviewer || own, thinking: null, mode: null };
      const options = {
        timeoutMs: minutes(settings.timeoutMinutes.review),
        signal: new AbortController().signal,
        access: "read" as const,
        onPermission: IGNORE_PERMISSION,
      };
      const parsed = async (reviewer: AgentHandle, start: TurnStart): Promise<Verdict> => {
        const outcome = await finishTurn(reviewer, start, options);
        if (!outcome.ok) {
          const raw = outcome.rawError ?? outcome.error(SERVER_TEXT.en);
          if (isQuotaOrRateLimitError(raw)) throw new QuotaError(raw, outcome.error);
          throw new UserError((t) => t.stepFailed(t.reviewerTitle(), outcome.error(t)));
        }
        const verdict = parseVerdict(outcome.text);
        if (verdict.ok) return verdict.value;
        // One more chance, in the same conversation: only the answer's shape was wrong.
        const again = await finishTurn(reviewer, (ms) => reviewer.run(REVIEW_SHAPE_REMINDER, { timeoutMs: ms }), options);
        if (!again.ok) {
          const raw = again.rawError ?? again.error(SERVER_TEXT.en);
          if (isQuotaOrRateLimitError(raw)) throw new QuotaError(raw, again.error);
        }
        const retried = again.ok ? parseVerdict(again.text) : null;
        if (retried?.ok) return retried.value;
        throw new UserError((t) => t.stepFailed(t.reviewerTitle(), verdict.error));
      };
      const choice = JSON.stringify([picked.profile, picked.thinking]);
      const profile = resolveProfile(settings.profiles, picked.profile);
      if (!profile) throw new UserError((t) => t.notAProfileOrModel(t.reviewerTitle(), picked.profile));
      const thinking = picked.thinking ?? profile.thinking;
      const reviewerProfile = { ...profile, ...(thinking ? { thinking } : {}) };
      const tried = new Set<string>([modelRef(profile.provider, profile.model)]);

      let quotaFailedOnKnown = false;
      let lastError: Message = (t) => t.agentFailed();

      if (!target) {
        const known = AdvisorRefSchema.safeParse(snapshot.metadata?.[COMPANION_REVIEWER_KEY]).data;
        if (known) {
          const reviewer = paseo.agents.ref(known.id);
          const current = await reviewer.refresh().then(() => reviewer.current(), () => null);
          const alive = current !== null && !current.archivedAt;
          if (alive && known.choice === choice) {
            if (current.provider && current.model) tried.add(modelRef(current.provider, current.model));
            const prompt = companionReviewFollowUp(what, asked, changes.stat, changes.diff);
            try {
              return await parsed(reviewer, (ms) =>
                reviewer.run(prompt, { timeoutMs: ms, sourceAgentId: ownerId, activeTurnBehavior: "queue" }),
              );
            } catch (error) {
              if (!(error instanceof QuotaError)) throw error;
              if (current.provider && current.model) this.cooldowns.mark(modelRef(current.provider, current.model), error.raw);
              quotaFailedOnKnown = true;
              lastError = error.describe;
              await archiveAgent(reviewer);
            }
          } else if (alive) {
            await archiveAgent(reviewer);
          }
        }
      }

      const pickedReviewer = quotaFailedOnKnown
        ? null
        : await this.pickAvailableProfile(paseo, settings, "reviewer", reviewerProfile, workflow.fallbacks.reviewer, "planner");
      if (pickedReviewer?.skippedFrom) {
        tried.add(modelRef(pickedReviewer.profile.provider, pickedReviewer.profile.model));
      }
      const reviewerCandidate = pickedReviewer?.profile ?? reviewerProfile;
      // Read-only, as a planner: it reads the user's own checkout (or ephemeral worktree).
      let currentReviewer: Profile | null = quotaFailedOnKnown
        ? await this.nextFallback(paseo, settings, "reviewer", tried, "planner", workflow.fallbacks.reviewer)
        : await prepareRoles(
            paseo,
            { planner: reviewerCandidate, implementer: reviewerCandidate, reviewer: reviewerCandidate },
            ["planner"],
          )
            .then((prepared) => prepared.planner)
            .catch(async (error) => {
              const raw = messageIn("en", error);
              if (!isQuotaOrRateLimitError(raw)) throw error;
              this.cooldowns.mark(modelRef(reviewerCandidate.provider, reviewerCandidate.model), raw);
              lastError = (t) => messageIn(team.locale, error) || t.agentFailed();
              return this.nextFallback(paseo, settings, "reviewer", tried, "planner", workflow.fallbacks.reviewer);
            });

      while (currentReviewer) {
        const reviewer = await paseo.workspaces.ref(reviewWorkspaceId).agents.create({
          config: agentConfig(currentReviewer, "planner"),
          title: SERVER_TEXT[team.locale].reviewerTitle(),
          prompt: companionReviewPrompt(what, asked, changes.stat, changes.diff, workflow.instructions.reviewer),
          parent: ownerId,
          background: workflow.backgroundWorkers,
          labels: { "orchestrator.role": "reviewer" },
          metadata: { [WORKER_KEY]: "reviewer" },
        });
        if (!target) {
          try {
            await owner.setMetadata({ [COMPANION_REVIEWER_KEY]: { id: reviewer.id, choice } });
          } catch (error) {
            await archiveAgent(reviewer);
            throw error;
          }
        }
        try {
          const outcome = await parsed(reviewer, (ms) => reviewer.waitForFinish(ms));
          if (target) await archiveAgent(reviewer);
          return outcome;
        } catch (error) {
          await archiveAgent(reviewer);
          if (!(error instanceof QuotaError)) throw error;
          this.cooldowns.mark(modelRef(currentReviewer.provider, currentReviewer.model), error.raw);
          lastError = error.describe;
          currentReviewer = await this.nextFallback(paseo, settings, "reviewer", tried, "planner", workflow.fallbacks.reviewer);
        }
      }
      throw new UserError((t) => t.stepFailed(t.reviewerTitle(), lastError(t)));
    });
  }

  /**
   * The lead pattern: hands a brief to a bounded pool of reusable sidekick workers in the lead's workspace
   * (or to an isolated temporary git worktree when `worktree: true`). With `wait: true`, returns the report +
   * inline diff directly in this turn; otherwise batches parallel async results into a single wake-up (or `wait_delegates`).
   */
  async delegate(
    leadId: string,
    brief: string,
    paseo: PaseoApi,
    opts?: { slot?: string; wait?: boolean; files?: string[]; worktree?: boolean; signal?: AbortSignal },
  ): Promise<string> {
    const waitDeadline = Date.now() + DELEGATE_WAIT_MAX_MS;
    const { task, immediateReply, cancelledText, stillRunningText } = await this.sidekicks.run(leadId, async () => {
      const lead = paseo.agents.ref(leadId);
      await lead.refresh();
      const snapshot = lead.current();
      const team = composerTeamOf(snapshot?.metadata);
      if (!team || !snapshot) throw new UserError((t) => t.noSidekick());
      if (!snapshot.workspaceId) throw new UserError((t) => t.executorWithoutWorkspace());
      const workspaceId = snapshot.workspaceId;
      const settings = await this.readSettings();
      // The sidekick picked in the dialog, else the settings' implementer, else the lead's own model.
      const own = snapshot.model ? modelRef(snapshot.provider, snapshot.model) : "";
      const picked = team.sidekick ?? { profile: settings.roles.implementer || own, thinking: null, mode: null };
      if (!picked.profile) throw new UserError((t) => t.noSidekick());
      const choice = JSON.stringify([picked.profile, picked.thinking, picked.mode]);
      const workflow = workflowOf(settings, team.workflow);
      // Auto: the lead decides how many slots it opens, within the hard maximum.
      const maxSlots = workflow.parallel === AUTO_PARALLEL ? MAX_PARALLEL : Math.max(1, workflow.parallel);
      const requested = normalizeSlot(opts?.slot);
      const isWorktree = Boolean(opts?.worktree);
      const reviewing = workflow.companionReview;
      const checkout = snapshot.cwd;
      const text = SERVER_TEXT[team.locale];
      const scopedFiles = opts?.files?.map((f) => f.trim()).filter(Boolean);
      const files = scopedFiles && scopedFiles.length > 0 ? scopedFiles : undefined;
      const background = workflow.backgroundWorkers;

      const sourceBranch = isWorktree ? await currentBranch(checkout) : null;

      let poolKey: string;
      let queued = false;
      const modelLabels = new Map<string, string>();

      if (isWorktree) {
        poolKey = `wt-${randomUUID().slice(0, 8)}`;
        queued = this.isWorktreeSlotBusy(leadId, requested);
      } else {
        const storedMap = SidekicksMapSchema.safeParse(snapshot.metadata?.[SIDEKICKS_KEY]).data ?? {};
        const legacy = AdvisorRefSchema.safeParse(snapshot.metadata?.[SIDEKICK_KEY]).data;
        const rawMap: Record<string, SidekickPoolEntry> = {
          ...storedMap,
          ...(legacy && !storedMap.default ? { default: legacy } : {}),
        };
        const poolKeys = Array.from({ length: maxSlots }, (_, idx) => `pool-${idx + 1}`);
        const validPoolSet = new Set(poolKeys);
        const livePool: Record<string, SidekickPoolEntry> = {};
        const legacyEntries: Array<[string, SidekickPoolEntry]> = [];
        const excessToArchive: AgentHandle[] = [];
        let needsPersist = Boolean(legacy);

        for (const [key, entry] of Object.entries(rawMap)) {
          const ref = paseo.agents.ref(entry.id);
          const current = await ref.refresh().then(() => ref.current(), () => null);
          if (!current || current.archivedAt) {
            needsPersist = true;
            continue;
          }
          if (current.model) modelLabels.set(key, current.model);
          if (validPoolSet.has(key)) {
            livePool[key] = entry;
          } else {
            needsPersist = true;
            legacyEntries.push([key, entry]);
          }
        }

        let affinity = this.slotAffinity.get(leadId);
        if (!affinity) {
          affinity = new Map();
          this.slotAffinity.set(leadId, affinity);
        }
        // Preserve `default` and other legacy keys by mapping them into free `pool-*` slots without spawning extra chats.
        const sortedLegacy = legacyEntries.sort(([a], [b]) => (a === "default" ? -1 : b === "default" ? 1 : a.localeCompare(b)));
        for (const [oldKey, entry] of sortedLegacy) {
          const freeKey = poolKeys.find((pk) => !(pk in livePool) && !this.isPoolKeyBusy(leadId, pk));
          if (freeKey) {
            livePool[freeKey] = entry;
            if (modelLabels.has(oldKey)) modelLabels.set(freeKey, modelLabels.get(oldKey)!);
            if (!affinity.has(oldKey)) affinity.set(oldKey, freeKey);
          } else if (!this.isPoolKeyBusy(leadId, oldKey)) {
            excessToArchive.push(paseo.agents.ref(entry.id));
          }
        }
        if (excessToArchive.length > 0) await Promise.all(excessToArchive.map(archiveAgent));
        if (needsPersist) {
          await saveSidekickPool(lead, livePool);
        }

        const activePoolForSlot = [...(this.activeSidekickTasks.get(leadId)?.values() ?? [])].find(
          (entry) => !entry.cancelled && !entry.worktreeWorkspaceId && entry.slot === requested && validPoolSet.has(entry.poolKey),
        );
        if (activePoolForSlot) {
          poolKey = activePoolForSlot.poolKey;
          queued = true;
        } else {
          const claimedPools = new Set(affinity.values());
          const affinityPool = affinity.get(requested);
          if (affinityPool && validPoolSet.has(affinityPool) && !this.isPoolKeyBusy(leadId, affinityPool)) {
            poolKey = affinityPool;
          } else {
            const idleUnclaimed = poolKeys.find(
              (pk) => pk in livePool && !claimedPools.has(pk) && !this.isPoolKeyBusy(leadId, pk),
            );
            // An idle sidekick is reused before a new one starts: fewer chats, and its prompt cache is warm.
            const idleLive = idleUnclaimed ?? poolKeys.find((pk) => pk in livePool && !this.isPoolKeyBusy(leadId, pk));
            const freeUnused = poolKeys.find((pk) => !(pk in livePool) && !this.isPoolKeyBusy(leadId, pk));
            if (idleLive) {
              poolKey = idleLive;
            } else if (freeUnused) {
              poolKey = freeUnused;
            } else {
              poolKey = poolKeys.reduce((best, pk) =>
                this.poolLoad(leadId, pk) < this.poolLoad(leadId, best) ? pk : best,
              );
              queued = true;
            }
          }
        }
        affinity.set(requested, poolKey);
      }

      const profile = resolveProfile(settings.profiles, picked.profile);
      if (!profile) throw new UserError((t) => t.notAProfileOrModel(t.sidekickTitle(), picked.profile));
      const thinking = picked.thinking ?? profile.thinking;
      const mode = picked.mode;
      const chosen = { ...profile, ...(thinking ? { thinking } : {}), ...(mode ? { writeMode: mode } : {}) };
      const prepared = await prepareRoles(paseo, { planner: chosen, implementer: chosen, reviewer: chosen }, ["implementer"]);
      const primaryProfile = prepared.implementer;
      const initialLabel = modelLabels.get(poolKey) ?? primaryProfile.label;

      const abortController = new AbortController();
      let resolveDone!: (report: string) => void;
      const done = new Promise<string>((resolve) => {
        resolveDone = resolve;
      });
      let resolveTurnSettled!: () => void;
      const turnSettled = new Promise<void>((resolve) => {
        resolveTurnSettled = resolve;
      });
      const slotTask: ActiveSidekickTask = {
        id: randomUUID(),
        leadId,
        slot: requested,
        poolKey,
        modelLabel: initialLabel,
        agent: null,
        worktreeWorkspaceId: null,
        worktreeBranch: null,
        lead,
        startedAt: Date.now(),
        abortController,
        done,
        resolveDone,
        turnSettled,
        consumedByWait: Boolean(opts?.wait),
        cancelled: false,
        report: null,
        claimed: false,
        overlapped: new Set(),
        overlappedFiles: [],
        keptOnBranch: false,
        before: null,
        checkout,
        files,
      };
      if (!isWorktree) {
        // Two shared-checkout slots on different workers run at once: each diff may hold the other's edits.
        for (const other of this.activeSidekickTasks.get(leadId)?.values() ?? []) {
          if (other.cancelled || other.worktreeWorkspaceId || other.poolKey.startsWith("wt-") || other.poolKey === poolKey) continue;
          other.overlapped.add(requested);
          slotTask.overlapped.add(other.slot);
          other.overlappedFiles.push(...(files ?? []));
          slotTask.overlappedFiles.push(...(other.files ?? []));
        }
      }
      this.registerSidekickTask(slotTask);

      // Pool tasks serialize per pool worker; isolated worktree tasks serialize per logical slot.
      const slotQueueKey = isWorktree ? `wt:${leadId}:${requested}` : `${leadId}:${poolKey}`;
      const options: TurnOptions = {
        timeoutMs: minutes(settings.timeoutMinutes.implement),
        signal: abortController.signal,
        access: "write",
        onPermission: IGNORE_PERMISSION,
      };
      const poolIndex = Number(poolKey.replace(/^pool-/, "")) || 1;
      const poolTitle = isWorktree
        ? text.sidekickWorktreeTitle(requested)
        : maxSlots === 1
          ? text.sidekickTitle()
          : text.sidekickPoolTitle(poolIndex);

      void this.sidekickTurns.run(slotQueueKey, async () => {
        let worker: AgentHandle | null = null;
        let wtWorkspace: WorkspaceHandle | null = null;
        let wtDir: string | null = null;
        let wtBase: string | null = null;
        let wtBranch: string | null = null;
        let worktreeHandled = false;
        try {
          if (slotTask.cancelled) return;

          const latestSettings = await this.readSettings();
          const latestWorkflow = workflowOf(latestSettings, team.workflow);
          const availProfile = await this.pickAvailableProfile(
            paseo,
            latestSettings,
            "implementer",
            primaryProfile,
            latestWorkflow.fallbacks.implementer,
            "implementer",
          );
          const activeProfile = availProfile.profile;
          const skippedCooldownFrom = availProfile.skippedFrom;
          slotTask.modelLabel = activeProfile.label;

          let workWorkspaceId = workspaceId;
          let workDir = checkout;
          let before: string | null = null;
          let start!: TurnStart;
          let activeLabel = activeProfile.label;
          let currentProvider = activeProfile.provider;
          let currentModel = activeProfile.model;

          if (isWorktree) {
            const shortId = randomUUID().slice(0, 8);
            wtBranch = `orchestrator/sidekick-${shortId}`;
            const worktreeSlug = `orchestrator-sk-${shortId}`;
            // The worktree starts from what the lead's checkout holds now, uncommitted work and earlier sidekicks'
            // applied patches included: from the branch alone, it would redo work on stale code and its patch would not apply.
            const snapshotRef = `orchestrator/sidekick-base-${shortId}`;
            const snapshotted = await snapshotBranch(checkout, snapshotRef).then(
              () => true,
              (error: unknown) => {
                console.error("Orchestrator: snapshotting the lead's checkout failed, branching off HEAD", errorMessage(error));
                return false;
              },
            );
            try {
              wtWorkspace = await paseo.workspaces.create({
                source: {
                  kind: "worktree",
                  cwd: checkout,
                  action: "branch-off",
                  refName: snapshotted ? snapshotRef : sourceBranch!,
                  branchName: wtBranch,
                  worktreeSlug,
                },
                title: text.sidekickWorktreeTitle(requested),
                background,
              });
            } finally {
              if (snapshotted) await deleteBranch(checkout, snapshotRef);
            }
            slotTask.worktreeWorkspaceId = wtWorkspace.id;
            slotTask.worktreeBranch = wtBranch;
            if (slotTask.cancelled) return;
            wtDir = await directoryOf(wtWorkspace);
            wtBranch = await currentBranch(wtDir);
            slotTask.worktreeBranch = wtBranch;
            wtBase = await headOf(wtDir);
            workWorkspaceId = wtWorkspace.id;
            workDir = wtDir;
            before = await treeOf(wtDir, wtBase);
            const created = await paseo.workspaces.ref(workWorkspaceId).agents.create({
              config: agentConfig(activeProfile, "implementer"),
              title: poolTitle,
              prompt: sidekickPrompt(brief, workflow.instructions.sidekick, files),
              parent: leadId,
              background,
              labels: { "orchestrator.role": "sidekick", "orchestrator.slot": requested, "orchestrator.worktree": "true" },
              metadata: { [WORKER_KEY]: "sidekick" },
            });
            if (slotTask.cancelled) {
              await archiveAgent(created);
              return;
            }
            worker = created;
            slotTask.agent = created;
            start = (ms) => created.waitForFinish(ms);
          } else {
            const resolved = await this.sidekicks.run(leadId, async () => {
              if (slotTask.cancelled) return null;
              await lead.refresh().catch(() => null);
              const curMeta = lead.current()?.metadata;
              const curStored = SidekicksMapSchema.safeParse(curMeta?.[SIDEKICKS_KEY]).data ?? {};
              const existingEntry = curStored[poolKey];
              if (existingEntry) {
                const existing = paseo.agents.ref(existingEntry.id);
                const current = await existing.refresh().then(() => existing.current(), () => null);
                const existingKey = current?.provider && current.model ? modelRef(current.provider, current.model) : null;
                const activeKey = modelRef(activeProfile.provider, activeProfile.model);
                const coolingExisting = existingKey ? this.cooldowns.isCoolingDown(existingKey) : false;
                const fallbackStale = Boolean(existingEntry.fallback && !skippedCooldownFrom);
                const canReuse =
                  current &&
                  !current.archivedAt &&
                  existingEntry.choice === choice &&
                  !fallbackStale &&
                  (!coolingExisting || !skippedCooldownFrom) &&
                  (!skippedCooldownFrom || existingKey === activeKey);
                if (canReuse) {
                  return { existing, current };
                }
                if (current && !current.archivedAt) await archiveAgent(existing);
                const slotMap = { ...curStored };
                delete slotMap[poolKey];
                await saveSidekickPool(lead, slotMap);
                return { slotMap };
              }
              return { slotMap: curStored };
            });

            if (!resolved || slotTask.cancelled) return;

            if ("existing" in resolved && resolved.existing) {
              const existing = resolved.existing;
              worker = existing;
              slotTask.agent = existing;
              if (resolved.current.model) activeLabel = resolved.current.model;
              if (resolved.current.provider && resolved.current.model) {
                currentProvider = resolved.current.provider;
                currentModel = resolved.current.model;
              }
              slotTask.modelLabel = activeLabel;
              before = await workingTree(workDir).catch(() => null);
              slotTask.before = before;
              start = (ms) => existing.run(sidekickBrief(brief, files), { timeoutMs: ms, sourceAgentId: leadId, activeTurnBehavior: "queue" });
            } else {
              before = await workingTree(workDir).catch(() => null);
              slotTask.before = before;
              const created = await paseo.workspaces.ref(workWorkspaceId).agents.create({
                config: agentConfig(activeProfile, "implementer"),
                title: poolTitle,
                prompt: sidekickPrompt(brief, workflow.instructions.sidekick, files),
                parent: leadId,
                background,
                labels: { "orchestrator.role": "sidekick", "orchestrator.slot": requested, "orchestrator.pool": poolKey },
                metadata: { [WORKER_KEY]: "sidekick" },
              });
              if (slotTask.cancelled) {
                await archiveAgent(created);
                return;
              }
              worker = created;
              slotTask.agent = created;
              await this.sidekicks.run(leadId, async () => {
                if (slotTask.cancelled) {
                  await archiveAgent(created);
                  slotTask.agent = null;
                  return;
                }
                await lead.refresh().catch(() => null);
                const latestStored = SidekicksMapSchema.safeParse(lead.current()?.metadata?.[SIDEKICKS_KEY]).data ?? {};
                const latestMap: Record<string, { id: string; choice: string; fallback?: boolean }> = {
                  ...latestStored,
                  [poolKey]: { id: created.id, choice, ...(skippedCooldownFrom ? { fallback: true } : {}) },
                };
                try {
                  await saveSidekickPoolOrThrow(lead, latestMap);
                } catch (error) {
                  await archiveAgent(created);
                  slotTask.agent = null;
                  throw error;
                }
              });
              if (slotTask.cancelled) return;
              start = (ms) => created.waitForFinish(ms);
            }
          }

          const turn = (target: AgentHandle, begin: TurnStart) =>
            finishTurn(target, begin, options).catch(
              (error: unknown): TurnOutcome => ({ ok: false, rawError: errorMessage(error), error: () => messageIn(team.locale, error) }),
            );
          let outcome = await turn(worker, start);
          let fallbackNote: string | undefined = skippedCooldownFrom
            ? text.sidekickCooldownNote(skippedCooldownFrom.label, activeProfile.label)
            : undefined;
          let reportLabel = activeLabel;

          if (!slotTask.cancelled && !outcome.ok && isQuotaOrRateLimitError(outcome.rawError ?? outcome.error(SERVER_TEXT.en))) {
            const firstRaw = outcome.rawError ?? outcome.error(SERVER_TEXT.en);
            this.cooldowns.mark(modelRef(currentProvider, currentModel), firstRaw);
            const tried = new Set<string>([
              modelRef(prepared.implementer.provider, prepared.implementer.model),
              modelRef(activeProfile.provider, activeProfile.model),
              modelRef(currentProvider, currentModel),
            ]);
            await archiveAgent(worker);
            slotTask.agent = null;
            const firstFailedLabel = activeLabel;
            let fallback = await this.nextFallback(paseo, settings, "implementer", tried, "implementer", workflow.fallbacks.implementer);
            while (fallback && !slotTask.cancelled) {
              currentProvider = fallback.provider;
              currentModel = fallback.model;
              const replacement = await paseo.workspaces
                .ref(workWorkspaceId)
                .agents.create({
                  config: agentConfig(fallback, "implementer"),
                  title: poolTitle,
                  prompt: sidekickPrompt(quotaContinuationPrompt(brief), workflow.instructions.sidekick, files),
                  parent: leadId,
                  background,
                  labels: {
                    "orchestrator.role": "sidekick",
                    "orchestrator.slot": requested,
                    ...(isWorktree ? { "orchestrator.worktree": "true" } : { "orchestrator.pool": poolKey }),
                  },
                  metadata: { [WORKER_KEY]: "sidekick" },
                })
                .catch(() => null);
              if (!replacement) {
                fallback = await this.nextFallback(paseo, settings, "implementer", tried, "implementer", workflow.fallbacks.implementer);
                continue;
              }
              if (slotTask.cancelled) {
                await archiveAgent(replacement);
                break;
              }
              worker = replacement;
              slotTask.agent = replacement;
              reportLabel = fallback.label;
              slotTask.modelLabel = fallback.label;
              fallbackNote = text.sidekickFallbackNote(firstFailedLabel, fallback.label);
              if (!isWorktree) {
                // Persist the fallback handle under the original `choice` so subsequent briefs reuse its cache.
                const latestChoice = choice;
                await this.sidekicks
                  .run(leadId, async () => {
                    if (slotTask.cancelled) return;
                    await lead.refresh().catch(() => null);
                    const latestMap = SidekicksMapSchema.safeParse(lead.current()?.metadata?.[SIDEKICKS_KEY]).data ?? {};
                    latestMap[poolKey] = { id: replacement.id, choice: latestChoice, fallback: true };
                    await saveSidekickPoolOrThrow(lead, latestMap);
                  })
                  .catch(() => undefined);
              }
              if (slotTask.cancelled) {
                await archiveAgent(replacement);
                break;
              }
              outcome = await turn(worker, (ms) => worker!.waitForFinish(ms));
              if (outcome.ok) break;
              const nextRaw = outcome.rawError ?? outcome.error(SERVER_TEXT.en);
              await archiveAgent(worker);
              slotTask.agent = null;
              if (!isQuotaOrRateLimitError(nextRaw)) break;
              this.cooldowns.mark(modelRef(fallback.provider, fallback.model), nextRaw);
              fallback = await this.nextFallback(paseo, settings, "implementer", tried, "implementer", workflow.fallbacks.implementer);
            }
          } else if (!slotTask.cancelled && !outcome.ok) {
            // A sidekick that did not finish stops, so the lead taking the work back is alone in the checkout.
            await archiveAgent(worker);
            slotTask.agent = null;
          }

          if (slotTask.cancelled) return;

          const blocked = outcome.ok && isBlockedSidekickReport(outcome.text);
          let reviewNote = "";
          if (outcome.ok && !blocked && reviewing && before && !slotTask.cancelled && worker) {
            const activeWorker = worker;
            reviewNote = await this.reviewSidekick(
              paseo,
              leadId,
              activeWorker,
              brief,
              before,
              workflow.fixRounds,
              (begin) => turn(activeWorker, begin),
              text,
              files,
              wtWorkspace && wtDir ? { workspaceId: wtWorkspace.id, cwd: wtDir } : undefined,
            );
          }

          if (slotTask.cancelled) return;

          let changes: SidekickChanges | undefined;
          let worktreeNote: string | undefined;

          if (isWorktree && wtDir && wtBase && wtBranch) {
            if (outcome.ok && !blocked) {
              const applied = await this.leadMerges.run(leadId, async () => {
                if (slotTask.cancelled) return null;
                return applyWorktreeChanges(wtDir!, wtBase!, checkout);
              });
              // Applied before a cancel landed: the work is in the lead's checkout, not to be kept on the branch too.
              if (applied?.applied) worktreeHandled = true;
              if (!applied || slotTask.cancelled) return;
              if (applied.stat === "" && applied.diff === "") {
                worktreeHandled = true;
                changes = "none";
              } else {
                if (applied.applied) {
                  worktreeHandled = true;
                  worktreeNote = text.sidekickWorktreeApplied();
                } else {
                  slotTask.keptOnBranch = await keepLeftovers(wtDir, wtBranch, `chore(orchestrator): sidekick ${requested}`).then(
                    () => true,
                    () => false,
                  );
                  worktreeHandled = true;
                  worktreeNote = text.sidekickWorktreeConflict(wtBranch);
                }
                const wtAfter = files ? await workingTree(wtDir).catch(() => null) : null;
                const scopedRes = files && wtAfter ? await treeChanges(wtDir, wtBase, wtAfter, files).catch(() => null) : null;
                const scopedEmpty = !scopedRes || (scopedRes.stat.trim() === "" && scopedRes.diff.trim() === "");
                const useApplied = !files || scopedEmpty;
                const finalStat = useApplied ? applied.stat : scopedRes!.stat;
                const finalDiff = useApplied ? applied.diff : scopedRes!.diff;
                // The whole patch went into the lead's checkout: what lay outside `files` must not land unseen.
                const outOfScope = wtAfter ? await changedOutside(wtDir, wtBase, wtAfter, files) : [];
                if (finalStat.trim() !== "" || finalDiff.trim() !== "" || outOfScope.length > 0) {
                  changes = {
                    stat: finalStat,
                    diff: finalDiff,
                    ...(files && !scopedEmpty ? { scopedPaths: files } : {}),
                    ...(outOfScope.length > 0 ? { outOfScope } : {}),
                  };
                } else {
                  changes = "none";
                }
              }
            } else {
              const wtAfter = await workingTree(wtDir).catch(() => wtBase);
              if (wtAfter && wtAfter !== wtBase) {
                const diffRes = await treeChanges(wtDir, wtBase, wtAfter, files).catch(() => null);
                if (diffRes && (diffRes.stat.trim() !== "" || diffRes.diff.trim() !== "")) {
                  changes = { stat: diffRes.stat, diff: diffRes.diff, ...(files ? { scopedPaths: files } : {}) };
                }
                slotTask.keptOnBranch = await keepLeftovers(wtDir, wtBranch, `chore(orchestrator): partial sidekick ${requested}`).then(
                  () => true,
                  () => false,
                );
                worktreeHandled = true;
                worktreeNote = text.sidekickWorktreeSaved(wtBranch);
              } else {
                worktreeHandled = true;
                changes = "none";
              }
            }
          } else {
            const after = before ? await workingTree(workDir).catch(() => null) : null;
            if (before && after) {
              if (before === after) {
                changes = "none";
              } else {
                const diffRes = await treeChanges(workDir, before, after, files).catch(() => null);
                // The other slots' own files changed beside this one are theirs, not this slot's overreach.
                const outOfScope = await changedOutside(workDir, before, after, files, slotTask.overlappedFiles);
                const overlapped = files ? [] : [...slotTask.overlapped];
                if (diffRes && (diffRes.stat.trim() !== "" || diffRes.diff.trim() !== "" || outOfScope.length > 0)) {
                  changes = {
                    stat: diffRes.stat,
                    diff: diffRes.diff,
                    ...(files ? { scopedPaths: files } : {}),
                    ...(outOfScope.length > 0 ? { outOfScope } : {}),
                    ...(overlapped.length > 0 ? { overlapped } : {}),
                  };
                } else if (diffRes) {
                  changes = "none";
                }
              }
            }
          }

          let report = sidekickReport(outcome.ok ? outcome.text : outcome.error(text), !outcome.ok, {
            slot: requested,
            model: reportLabel,
            fallbackNote,
            worktreeNote,
            changes,
            blocked,
          });
          if (reviewNote) report = `${report}\n\n${reviewNote}`;
          slotTask.report = report;
        } catch (error) {
          if (!slotTask.cancelled && slotTask.report === null) {
            slotTask.report = sidekickReport(messageIn(team.locale, error), true, {
              slot: requested,
              model: slotTask.modelLabel,
            });
          }
        } finally {
          if (isWorktree) {
            if (worker) await archiveAgent(worker);
            slotTask.agent = null;
            if (wtWorkspace) {
              // Cancelled or cut by a reload, the slot's work still stays on its branch, to read or apply by hand.
              if (!worktreeHandled && wtDir && wtBranch && wtBase) {
                const after = await workingTree(wtDir).catch(() => wtBase);
                if (after && after !== wtBase) {
                  slotTask.keptOnBranch = await keepLeftovers(wtDir, wtBranch, `chore(orchestrator): leftover sidekick ${requested}`).then(
                    () => true,
                    () => false,
                  );
                }
              }
              await archiveWorkspace(paseo, wtWorkspace.id);
              slotTask.worktreeWorkspaceId = null;
            }
          }
          await this.finishSidekickTask(slotTask, lead);
          resolveDone(slotTask.report ?? "");
          resolveTurnSettled();
        }
      });

      return {
        task: slotTask,
        immediateReply: text.delegatedTo(initialLabel, requested === "default" ? null : requested, queued),
        cancelledText: text.delegatesCancelled([requested]),
        stillRunningText: text.delegateStillRunning([requested]),
      };
    });

    if (!opts?.wait) return immediateReply;
    // Paseo's ten minutes count from the tool call: the setup above already spent some of them.
    await waitWithinBudget(task.done, Math.max(0, waitDeadline - Date.now()), opts.signal);
    if (task.cancelled) return cancelledText;
    if (opts.signal?.aborted) {
      await this.releaseWaited(leadId, task.lead, [task]);
      return stillRunningText;
    }
    if (task.report !== null && !task.claimed) {
      task.claimed = true;
      return task.report;
    }
    // A wait_delegates call running at the same time already handed this report over.
    if (task.claimed) return deliveredElsewhere(task.slot);
    task.consumedByWait = false;
    return stillRunningText;
  }

  /**
   * A wait the lead gave up (its turn was interrupted, so the tool result is dropped): the reports it took go back
   * to the queue and reach the lead as a message, and the slots still running report on their own.
   */
  private async releaseWaited(
    leadId: string,
    lead: AgentHandle,
    tasks: readonly ActiveSidekickTask[],
    taken: ReadonlyArray<{ taskId: string; slot: string; report: string }> = [],
  ): Promise<void> {
    const back = [...taken];
    const running = this.activeSidekickTasks.get(leadId);
    for (const task of tasks) {
      if (task.cancelled || task.claimed) continue;
      task.consumedByWait = false;
      // A finished slot was not queued while the wait held it: queue it now. A running one queues itself.
      if (task.report !== null && !running?.has(task.id)) back.push({ taskId: task.id, slot: task.slot, report: task.report });
    }
    if (back.length === 0) return;
    this.bufferedSidekickReports.set(leadId, [...(this.bufferedSidekickReports.get(leadId) ?? []), ...back]);
    await this.flushBufferedSidekickReports(leadId, lead);
  }

  /**
   * Waits for active sidekick slot(s) (plus any buffered wave reports) and returns one consolidated report
   * including inline diffs, avoiding separate wake-ups per slot.
   */
  async waitDelegates(
    leadId: string,
    paseo: PaseoApi,
    opts?: { slots?: readonly string[]; block?: boolean; signal?: AbortSignal },
  ): Promise<string> {
    // A lead that sends `delegate` calls and this wait in one batch: the briefs register in the lead's queue first.
    await this.sidekicks.run(leadId, async () => undefined);
    const lead = paseo.agents.ref(leadId);
    await lead.refresh().catch(() => null);
    const snapshot = lead.current();
    const locale = composerTeamOf(snapshot?.metadata)?.locale ?? "en";
    const text = SERVER_TEXT[locale];
    const wanted = opts?.slots && opts.slots.length > 0 ? new Set(opts.slots.map(normalizeSlot)) : null;

    const buffered = this.bufferedSidekickReports.get(leadId) ?? [];
    const active = [...(this.activeSidekickTasks.get(leadId)?.values() ?? [])].filter(
      (task) => !task.cancelled && (!wanted || wanted.has(task.slot)),
    );

    if (opts?.block === false) {
      const bufferedMatching = buffered.filter((entry) => !wanted || wanted.has(entry.slot));
      const storedMap = SidekicksMapSchema.safeParse(snapshot?.metadata?.[SIDEKICKS_KEY]).data ?? {};
      const activePoolKeys = new Set(active.map((task) => task.poolKey));
      const allActivePoolKeys = new Set(
        [...(this.activeSidekickTasks.get(leadId)?.values() ?? [])].filter((task) => !task.cancelled).map((task) => task.poolKey),
      );
      const affinity = this.slotAffinity.get(leadId);
      const cachedIdle = Object.keys(storedMap).filter((poolKey) => {
        if (allActivePoolKeys.has(poolKey) || activePoolKeys.has(poolKey)) return false;
        if (!wanted) return true;
        if (wanted.has(poolKey)) return true;
        return [...(affinity?.entries() ?? [])].some(([slot, bound]) => bound === poolKey && wanted.has(slot));
      });
      if (active.length === 0 && bufferedMatching.length === 0 && cachedIdle.length === 0) return text.noActiveDelegates();
      const lines = [
        ...active.map(
          (task) => `- Active [${task.slot}] (${task.modelLabel}): running ${Math.max(0, Math.round((Date.now() - task.startedAt) / 1000))}s`,
        ),
        ...bufferedMatching.map((entry) => `- Buffered [${entry.slot}]: finished report waiting`),
        ...cachedIdle.map((poolKey) => `- Cached [${poolKey}]: idle`),
      ];
      return `Sidekick slot status:\n${lines.join("\n")}`;
    }

    const taken = buffered.filter((entry) => !wanted || wanted.has(entry.slot));
    const kept = buffered.filter((entry) => wanted && !wanted.has(entry.slot));
    if (kept.length > 0) this.bufferedSidekickReports.set(leadId, kept);
    else {
      this.bufferedSidekickReports.delete(leadId);
      // Nothing left waiting: the next wave's hold starts from its own first report.
      this.clearReportHold(leadId);
    }

    const matching = active;
    if (taken.length === 0 && matching.length === 0) return text.noActiveDelegates();

    for (const task of matching) task.consumedByWait = true;
    // If a filtered wait just consumed the last remaining async slot(s), flush any earlier kept buffered reports now.
    if (kept.length > 0) await this.flushBufferedSidekickReports(leadId, lead);

    if (matching.length > 0) {
      await waitWithinBudget(Promise.all(matching.map((task) => task.done)), DELEGATE_WAIT_MAX_MS, opts?.signal);
    }
    if (opts?.signal?.aborted) {
      await this.releaseWaited(leadId, lead, matching, taken);
      return text.delegateStillRunning([...new Set(matching.map((task) => task.slot))]);
    }

    const reports = taken.map((entry) => entry.report);
    const pendingSlots: string[] = [];
    for (const task of matching) {
      if (task.cancelled || task.claimed) continue;
      if (task.report !== null) {
        task.claimed = true;
        reports.push(task.report);
      } else {
        task.consumedByWait = false;
        pendingSlots.push(task.slot);
      }
    }
    if (reports.length === 0 && pendingSlots.length === 0) return text.noActiveDelegates();
    const combined = consolidateSidekickReports(reports);
    if (pendingSlots.length === 0) return combined;
    const stillRunning = text.delegateStillRunning([...new Set(pendingSlots)]);
    return combined ? `${combined}\n\n${stillRunning}` : stillRunning;
  }

  /**
   * Cancels and archives running or stuck sidekick slot(s) for `leadId` (all active slots when `rawSlot` is omitted),
   * suppressing stale completion messages.
   */
  cancelDelegates(leadId: string, paseo: PaseoApi, rawSlot?: string): Promise<string> {
    return this.sidekicks.run(leadId, async () => {
      const lead = paseo.agents.ref(leadId);
      await lead.refresh().catch(() => null);
      const snapshot = lead.current();
      const locale = composerTeamOf(snapshot?.metadata)?.locale ?? "en";
      const text = SERVER_TEXT[locale];
      const wanted = rawSlot !== undefined ? normalizeSlot(rawSlot) : null;

      const taskMap = this.activeSidekickTasks.get(leadId);
      const matchingTasks = [...(taskMap?.values() ?? [])].filter((task) => !wanted || task.slot === wanted);
      const toArchive = new Set<AgentHandle>();
      const worktreesToArchive = new Set<string>();
      const cancelledSlots: string[] = [];
      const cancelledPoolKeys = new Set<string>();

      for (const task of matchingTasks) {
        task.cancelled = true;
        task.abortController.abort();
        taskMap?.delete(task.id);
        task.resolveDone("");
        if (task.agent) toArchive.add(task.agent);
        if (task.worktreeWorkspaceId) worktreesToArchive.add(task.worktreeWorkspaceId);
        if (!task.worktreeWorkspaceId) cancelledPoolKeys.add(task.poolKey);
        cancelledSlots.push(task.slot);
      }
      if (taskMap && taskMap.size === 0) this.activeSidekickTasks.delete(leadId);

      // Archive active agent handles immediately; wait for aborted worktree turns to finish git operations and archive their workspace.
      await Promise.all([...toArchive].map(archiveAgent));
      toArchive.clear();
      const activeWorktreeTasks = matchingTasks.filter((t) => t.worktreeWorkspaceId);
      if (activeWorktreeTasks.length > 0) {
        // The turn's cleanup commits the slot's work on its branch before archiving: give it time to finish.
        await Promise.all(activeWorktreeTasks.map((t) => waitWithinBudget(t.turnSettled, 60_000)));
        for (const t of activeWorktreeTasks) {
          // Turn `finally` clears `t.worktreeWorkspaceId` after archiving it; drop already-archived ids.
          if (!t.worktreeWorkspaceId) {
            for (const id of [...worktreesToArchive]) {
              if (!activeWorktreeTasks.some((other) => other.worktreeWorkspaceId === id)) worktreesToArchive.delete(id);
            }
          }
        }
      }

      const buffered = this.bufferedSidekickReports.get(leadId);
      if (buffered) {
        const remaining = wanted ? buffered.filter((entry) => entry.slot !== wanted) : [];
        if (remaining.length > 0) this.bufferedSidekickReports.set(leadId, remaining);
        else this.bufferedSidekickReports.delete(leadId);
      }

      const affinity = this.slotAffinity.get(leadId);
      const storedMap = SidekicksMapSchema.safeParse(snapshot?.metadata?.[SIDEKICKS_KEY]).data ?? {};
      const nextMap: Record<string, { id: string; choice: string }> = { ...storedMap };
      let metadataChanged = false;
      for (const [poolKey, entry] of Object.entries(storedMap)) {
        const matchesWanted =
          wanted === null ||
          ((cancelledPoolKeys.has(poolKey) || poolKey === wanted || affinity?.get(wanted) === poolKey) &&
            !this.isPoolKeyBusy(leadId, poolKey));
        if (matchesWanted) {
          toArchive.add(paseo.agents.ref(entry.id));
          delete nextMap[poolKey];
          metadataChanged = true;
          if (!wanted || wanted === poolKey || affinity?.get(wanted) === poolKey) {
            if (wanted) cancelledSlots.push(wanted);
          }
          if (affinity) {
            for (const [slotName, bound] of [...affinity.entries()]) {
              if (bound === poolKey) affinity.delete(slotName);
            }
          }
        }
      }
      if (wanted === null) this.slotAffinity.delete(leadId);
      else affinity?.delete(wanted);

      await Promise.all([
        ...[...toArchive].map(archiveAgent),
        ...[...worktreesToArchive].map((id) => archiveWorkspace(paseo, id)),
      ]);
      if (metadataChanged) {
        await saveSidekickPool(lead, nextMap);
      }

      await this.flushBufferedSidekickReports(leadId, lead);
      if (cancelledSlots.length === 0) return text.noActiveDelegates();
      // What a stopped slot left behind, so the lead neither builds on half an edit nor redoes a saved one.
      const leftovers = await Promise.all(
        matchingTasks.map(async (task) => {
          if (task.worktreeBranch) {
            return task.keptOnBranch
              ? `- [${task.slot}] its partial work is the last commit of branch ${task.worktreeBranch} (take only that commit)`
              : null;
          }
          if (!task.before) return null;
          const after = await workingTree(task.checkout).catch(() => null);
          if (!after || after === task.before) return null;
          const files = await changedFiles(task.checkout, task.before, after).catch(() => []);
          return files.length > 0
            ? `- [${task.slot}] left uncommitted edits in your checkout (with any other edits made meanwhile): ${files.slice(0, 20).join(", ")}`
            : null;
        }),
      );
      const left = leftovers.filter((line): line is string => line !== null);
      const cancelled = text.delegatesCancelled([...new Set(cancelledSlots)]);
      return left.length > 0 ? `${cancelled}\n${left.join("\n")}` : cancelled;
    });
  }

  hasSidekickState(agentId: string): boolean {
    return (this.activeSidekickTasks.get(agentId)?.size ?? 0) > 0 || (this.bufferedSidekickReports.get(agentId)?.length ?? 0) > 0;
  }

  private isWorktreeSlotBusy(leadId: string, slot: string): boolean {
    return [...(this.activeSidekickTasks.get(leadId)?.values() ?? [])].some(
      (task) => !task.cancelled && Boolean(task.worktreeWorkspaceId) && task.slot === slot,
    );
  }

  private isPoolKeyBusy(leadId: string, poolKey: string): boolean {
    return [...(this.activeSidekickTasks.get(leadId)?.values() ?? [])].some((task) => !task.cancelled && task.poolKey === poolKey);
  }

  private poolLoad(leadId: string, poolKey: string): number {
    let count = 0;
    for (const task of this.activeSidekickTasks.get(leadId)?.values() ?? []) {
      if (!task.cancelled && task.poolKey === poolKey) count += 1;
    }
    return count;
  }

  private registerSidekickTask(task: ActiveSidekickTask): void {
    let byLead = this.activeSidekickTasks.get(task.leadId);
    if (!byLead) {
      byLead = new Map();
      this.activeSidekickTasks.set(task.leadId, byLead);
    }
    byLead.set(task.id, task);
  }

  private removeSidekickTask(task: ActiveSidekickTask): void {
    const byLead = this.activeSidekickTasks.get(task.leadId);
    if (!byLead) return;
    byLead.delete(task.id);
    if (byLead.size === 0) this.activeSidekickTasks.delete(task.leadId);
  }

  private clearReportHold(leadId: string): void {
    const hold = this.reportHolds.get(leadId);
    if (hold?.timer) clearTimeout(hold.timer);
    this.reportHolds.delete(leadId);
  }

  private async flushBufferedSidekickReports(leadId: string, lead: AgentHandle, sourceAgentId?: string): Promise<void> {
    if (this.disposing) return;
    const ready = this.bufferedSidekickReports.get(leadId) ?? [];
    if (ready.length === 0) {
      this.clearReportHold(leadId);
      return;
    }
    // Hold buffered reports while other async slots of this wave run, so the lead wakes up once; but never longer
    // than REPORT_HOLD_MAX_MS: one slow slot must not keep finished work from the lead for its whole timeout.
    const pendingAsync = [...(this.activeSidekickTasks.get(leadId)?.values() ?? [])].filter(
      (entry) => !entry.cancelled && !entry.consumedByWait,
    );
    if (pendingAsync.length > 0) {
      const hold = this.reportHolds.get(leadId) ?? { since: Date.now(), timer: null };
      const left = hold.since + REPORT_HOLD_MAX_MS - Date.now();
      if (left > 0) {
        if (!hold.timer) {
          hold.timer = setTimeout(() => {
            hold.timer = null;
            void this.flushBufferedSidekickReports(leadId, lead);
          }, left);
          hold.timer.unref?.();
        }
        this.reportHolds.set(leadId, hold);
        return;
      }
    }

    this.bufferedSidekickReports.delete(leadId);
    this.clearReportHold(leadId);
    const consolidated = consolidateSidekickReports(ready.map((entry) => entry.report));
    const combined =
      pendingAsync.length > 0
        ? `${consolidated}

${stillRunningNote([...new Set(pendingAsync.map((entry) => entry.slot))])}`
        : consolidated;
    await lead
      .send(combined, { ...(sourceAgentId ? { sourceAgentId } : {}), activeTurnBehavior: "queue" })
      .catch((error: unknown) => console.error("Orchestrator: the sidekick's report did not reach its lead", errorMessage(error)));
  }

  private async finishSidekickTask(task: ActiveSidekickTask, lead: AgentHandle): Promise<void> {
    this.removeSidekickTask(task);
    if (!task.cancelled && !task.consumedByWait && task.report !== null) {
      const buffered = this.bufferedSidekickReports.get(task.leadId) ?? [];
      buffered.push({ taskId: task.id, slot: task.slot, report: task.report });
      this.bufferedSidekickReports.set(task.leadId, buffered);
    }
    await this.flushBufferedSidekickReports(task.leadId, lead, task.agent?.id);
  }

  /**
   * Has a sidekick's work for a brief reviewed before the lead reads its report: blocking findings go back to the
   * sidekick for at most `rounds` fixes. Returns what the review concluded, for the report.
   */
  private async reviewSidekick(
    paseo: PaseoApi,
    leadId: string,
    worker: AgentHandle,
    brief: string,
    before: string,
    rounds: number,
    turn: (begin: TurnStart) => Promise<TurnOutcome>,
    text: (typeof SERVER_TEXT)[keyof typeof SERVER_TEXT],
    files?: readonly string[],
    target?: { workspaceId: string; cwd: string },
  ): Promise<string> {
    const checkout = target?.cwd ?? ((await worker.refresh().then(() => worker.current()?.cwd, () => undefined)) ?? "");
    try {
      let previousTree: string | null = null;
      for (let round = 0; ; round += 1) {
        const after = await workingTree(checkout);
        if (round > 0 && previousTree !== null && after === previousTree) {
          return companionReviewNote(false, [
            { severity: "blocking", location: "", problem: text.fixLoopStagnation(), fix: "" },
          ]);
        }
        previousTree = after;
        const verdict = await this.reviewCompanion(paseo, leadId, {
          what: "The lead's brief",
          asked: brief,
          from: before,
          to: after,
          files,
          target,
        });
        if (!verdict) return "";
        const blocking = verdict.findings.filter((finding) => finding.severity === "blocking");
        if (!isBlocking(verdict)) return companionReviewNote(true, []);
        if (round >= rounds) return companionReviewNote(false, blocking);
        const fixed = await turn((ms) =>
          worker.run(companionFixPrompt(blocking), { timeoutMs: ms, sourceAgentId: leadId, activeTurnBehavior: "queue" }),
        );
        if (!fixed.ok) return companionReviewNote(false, blocking);
      }
    } catch (error) {
      return text.companionReviewFailed(errorMessage(error));
    }
  }

  /** The pattern a conversation that picks none works in: the settings'. */
  async defaultPattern(): Promise<Pattern> {
    return (await this.readSettings()).pattern;
  }

  /** Resolves the configured executor and reviewer labels for the delegate planner's system prompt. */
  async plannerPromptContext(team: ComposerTeam): Promise<{
    implementer: string | null;
    reviewer: string | null;
    reviewBy: "reviewer" | "planner";
    parallel: number;
  }> {
    const settings = await this.readSettings();
    const workflow = workflowOf(settings, team.workflow);
    const describe = (ref: string | undefined): string | null => {
      if (!ref) return null;
      const profile = resolveProfile(settings.profiles, ref);
      if (!profile) return ref;
      const full = modelRef(profile.provider, profile.model);
      return profile.label !== profile.model ? `${profile.label} (${full})` : full;
    };
    return {
      implementer: describe(team.implementer?.profile || settings.roles.implementer),
      reviewer: describe(team.reviewer?.profile || settings.roles.reviewer),
      reviewBy: workflow.reviewBy,
      parallel: workflow.parallel,
    };
  }

  /** Resolves the configured sidekick label and parallelism for the lead's system prompt. */
  async leadPromptContext(
    team: ComposerTeam,
    ownerConfig: { provider: string; model?: string | null },
  ): Promise<{ sidekick: string | null; parallel: number }> {
    const settings = await this.readSettings();
    const parallel = workflowOf(settings, team.workflow).parallel;
    const ref = team.sidekick?.profile || settings.roles.implementer;
    if (!ref) return { sidekick: null, parallel };
    const profile = resolveProfile(settings.profiles, ref);
    if (!profile) return { sidekick: null, parallel };
    const ownerRef = ownerConfig.model ? modelRef(ownerConfig.provider, ownerConfig.model) : null;
    const sidekickRef = modelRef(profile.provider, profile.model);
    if (ownerRef && ownerRef === sidekickRef && !team.sidekick) return { sidekick: null, parallel };
    const label = profile.label !== profile.model ? `${profile.label} (${sidekickRef})` : sidekickRef;
    return { sidekick: label, parallel };
  }

  /** Resolves the configured advisor label for the executor's system prompt. */
  async advisorLabel(team: ComposerTeam): Promise<string | null> {
    const settings = await this.readSettings();
    const pick = advisorPickOf(team, settings);
    if (!pick) return null;
    const profile = resolveProfile(settings.profiles, pick.profile);
    if (!profile) return pick.profile;
    const ref = modelRef(profile.provider, profile.model);
    return profile.label !== profile.model ? `${profile.label} (${ref})` : ref;
  }

  /** Picks `primary` unless it is currently cooling down after a 429/quota limit and a fallback is ready. */
  private async pickAvailableProfile(
    paseo: PaseoApi,
    settings: OrchestratorSettings,
    role: Role,
    primary: Profile,
    refs: readonly string[],
    accessRole: Role = role,
  ): Promise<{ profile: Profile; skippedFrom: Profile | null }> {
    const primaryKey = modelRef(primary.provider, primary.model);
    if (!this.cooldowns.isCoolingDown(primaryKey)) return { profile: primary, skippedFrom: null };
    const tried = new Set<string>([primaryKey]);
    const fallback = await this.nextFallback(paseo, settings, role, tried, accessRole, refs);
    return fallback ? { profile: fallback, skippedFrom: primary } : { profile: primary, skippedFrom: null };
  }

  /** Resolves the next available, untried, non-cooling fallback profile for `role`. */
  private async nextFallback(
    paseo: PaseoApi,
    settings: OrchestratorSettings,
    role: Role,
    tried: Set<string>,
    accessRole: Role = role,
    refs: readonly string[] = settings.fallbacks[role],
  ): Promise<Profile | null> {
    for (const ref of refs) {
      const profile = resolveProfile(settings.profiles, ref);
      if (!profile) continue;
      const key = modelRef(profile.provider, profile.model);
      if (tried.has(key) || this.cooldowns.isCoolingDown(key)) continue;
      tried.add(key);
      const prepared = await prepareRoles(paseo, { planner: profile, implementer: profile, reviewer: profile }, [accessRole]).catch(
        (error: unknown) => {
          console.warn(`Orchestrator: fallback ${key} for ${role} unavailable`, errorMessage(error));
          return null;
        },
      );
      if (prepared) return prepared[accessRole];
    }
    return null;
  }

  /** What the user wrote for the planner, for a composer planner started now: the conversation's, else the settings'. */
  plannerInstructions(team: { workflow: { instructions?: RoleInstructions } }): Promise<string | undefined> {
    return this.roleInstructions(team, "planner");
  }

  /** What the user wrote for one role of a composer conversation: the conversation's, else the settings'. */
  async roleInstructions(team: { workflow: { instructions?: RoleInstructions } }, role: keyof RoleInstructions): Promise<string | undefined> {
    return team.workflow.instructions?.[role] ?? (await this.readSettings()).instructions[role];
  }

  /**
   * The executor pattern with a review: after each turn of the executor that changed files, a reviewer reads what
   * changed since the last approved state. Blocking findings go back to the executor, at most `fixRounds` times in
   * a row; after that, it is asked to tell the user. Without a review, the approved state only follows the turns.
   */
  reviewExecutorTurn(paseo: PaseoApi, executorId: string, said: string): Promise<void> {
    return this.executorTurns.run(executorId, async () => {
      const executor = paseo.agents.ref(executorId);
      await executor.refresh();
      const snapshot = executor.current();
      const team = composerTeamOf(snapshot?.metadata);
      if (!team || !snapshot) return;
      const workflow = workflowOf(await this.readSettings(), team.workflow);
      const after = await workingTree(snapshot.cwd);
      const stored = snapshot.metadata?.[REVIEWED_TREE_KEY];
      // A conversation started before reviews tracked its state: its committed state is the reference.
      const before = typeof stored === "string" ? stored : await treeOf(snapshot.cwd).catch(() => after);
      if (!workflow.companionReview) {
        await executor.setMetadata({ [REVIEWED_TREE_KEY]: after, [REVIEW_ROUNDS_KEY]: 0 });
        return;
      }
      const rounds = Number(snapshot.metadata?.[REVIEW_ROUNDS_KEY] ?? 0) || 0;
      // The turn where the executor tells the user what is left is not reviewed again: no loop.
      if (rounds < 0) {
        await executor.setMetadata({ [REVIEWED_TREE_KEY]: after, [REVIEW_ROUNDS_KEY]: 0 });
        return;
      }
      const text = SERVER_TEXT[team.locale];
      let verdict: Verdict | null;
      try {
        verdict = await this.reviewCompanion(paseo, executorId, { what: "The executor's own account of its turn", asked: said, from: before, to: after });
      } catch (error) {
        await executor.setMetadata({ [REVIEWED_TREE_KEY]: after, [REVIEW_ROUNDS_KEY]: 0 });
        console.error("Orchestrator: reviewing an executor's turn failed", errorMessage(error));
        await executor.send(text.companionReviewFailed(errorMessage(error)), { activeTurnBehavior: "queue", sourceAgentId: executorId }).catch(() => undefined);
        return;
      }
      const reviewerId = AdvisorRefSchema.safeParse(executor.current()?.metadata?.[COMPANION_REVIEWER_KEY]).data?.id;
      const from = { activeTurnBehavior: "queue" as const, ...(reviewerId ? { sourceAgentId: reviewerId } : {}) };
      const blocking = verdict?.findings.filter((finding) => finding.severity === "blocking") ?? [];
      if (!verdict || !isBlocking(verdict)) {
        await executor.setMetadata({ [REVIEWED_TREE_KEY]: after, [REVIEW_ROUNDS_KEY]: 0 });
        return;
      }
      if (rounds < workflow.fixRounds) {
        // The approved state stays: the next review sees the whole change again, fixes included.
        await executor.setMetadata({ [REVIEW_ROUNDS_KEY]: rounds + 1 });
        await executor.send(companionFixPrompt(blocking), from);
        return;
      }
      await executor.setMetadata({ [REVIEWED_TREE_KEY]: after, [REVIEW_ROUNDS_KEY]: -1 });
      await executor.send(companionReviewLeft(blocking), from);
    });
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
    // Whether the plan started on its own was settled when it was proposed: turning it on now does not start it.
    const workflow = { ...workflowOf(settings, planner.team.workflow), autoStart: run.workflow?.autoStart ?? false };
    // An approval may have frozen the roles meanwhile; every card mount must not rewrite an unchanged run.
    if (waiting() !== run || JSON.stringify({ roles, workflow }) === JSON.stringify({ roles: run.roles, workflow: run.workflow })) {
      return run.id;
    }
    run.roles = roles;
    run.workflow = workflow;
    await this.save(run, paseo);
    return run.id;
  }

  /** Whether a composer planner already produced a plan, so it needs no reminder of its role. */
  async hasPlanFrom(paseo: PaseoApi, agentId: string, workspaceId: string | null): Promise<boolean> {
    // After a restart, a repository's history loads on first use; without it the answer is only less sure.
    if (workspaceId) {
      await this.repoOf(paseo, workspaceId).catch((error: unknown) =>
        console.error(`Orchestrator: loading the history of ${workspaceId} failed`, errorMessage(error)),
      );
    }
    return this.store.all().some((run) => run.plannerAgentId === agentId);
  }

  async cancel(runId: string, paseo: PaseoApi, workspaceId?: string): Promise<void> {
    const run = await this.runOf(runId, paseo, workspaceId);
    const active = this.active.get(runId);
    if (!active) {
      if (run.status !== "plan_ready") throw new UserError((t) => t.runNotActive());
      run.status = "cancelled";
      await this.save(run, paseo);
      return;
    }
    // A run that finished, delivering or not, is not turned into a cancelled one by a late tap.
    if (!isActive(run.status)) throw new UserError((t) => t.runNotActive());
    const wasPlanning = run.status === "planning";
    active.controller.abort();
    active.wakeDispatch?.();
    // Shown at once: an agent still being created cannot be interrupted, the run finishes stopping behind.
    run.status = "cancelled";
    run.dispatchPaused = false;
    await this.save(run, paseo);
    const agents = [...active.workers, ...(wasPlanning && active.planner ? [active.planner] : [])];
    await Promise.all(agents.map(archiveAgent));
  }

  /**
   * Starts the unfinished tasks of a stopped run again: merged tasks stay, the others restart from the
   * integration branch on a new branch, told why their last attempt failed. A composer run takes the team
   * its planner's composer holds now, so a model that failed can be swapped first.
   */
  async retry(runId: string, paseo: PaseoApi, workspaceId?: string, autoResumed = false): Promise<void> {
    const run = await this.runOf(runId, paseo, workspaceId);
    await this.serial.run(run.id, () => this.startRetry(run, paseo, autoResumed));
  }

  /** Wakes and auto-resumes an interrupted run when a preserved worker finishes its turn after reload. */
  async onWorkerTurnAfter(runId: string, workspaceId: string, paseo: PaseoApi): Promise<void> {
    if (this.disposing || this.active.has(runId)) return;
    await this.repoOf(paseo, workspaceId).catch(() => undefined);
    if (this.disposing || this.active.has(runId) || !this.store.has(runId)) return;
    const run = this.store.get(runId);
    if (run.status !== "interrupted" || !canRetry(toRunCard(run))) return;
    const adoptable = (await Promise.all(run.tasks.map((task) => this.probeAdoptableTask(run, task, paseo)))).some(Boolean);
    if (this.disposing || this.active.has(runId) || run.status !== "interrupted" || !adoptable) return;
    await this.retry(run.id, paseo, undefined, true).catch(() => undefined);
  }

  private async startRetry(run: Run, paseo: PaseoApi, autoResumed = false): Promise<void> {
    if (this.disposing) return;
    if (this.active.has(run.id)) throw new UserError((t) => t.runStillActive());
    if (autoResumed && run.status !== "interrupted") return;
    if (!canRetry(toRunCard(run))) throw new UserError((t) => t.nothingToRetry());
    const previous = run.status;
    // Flipped before any await, so a second tap cannot start the run twice.
    run.status = "running";
    const adopted = new Map<string, AdoptedTask>();
    try {
      await requireIdentity(run.repoDir);
      // A planner that left orchestration since keeps its run on the team it ran with.
      const planner = run.origin === "composer" ? await plannerSnapshot(paseo, requirePlanner(run)).catch(() => null) : null;
      if (planner) await this.prepareComposerTeam(run, paseo, planner);
      // A budget raised since applies to the retry: every run reads its budgets from the settings as they are now.
      const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
      if (!planner && run.workflow) {
        run.workflow = { ...run.workflow, maxTaskTokens: settings.maxTaskTokens, maxRunTokens: settings.maxRunTokens };
      }
      const { maxRunTokens } = limitsOf(settings, run.workflow);
      const used = runTotalTokens(run.usage);
      if (maxRunTokens > 0 && used >= maxRunTokens) {
        throw new UserError((t) => t.retryOverBudget(compactCount(used), compactCount(maxRunTokens)));
      }
      for (const task of run.tasks) {
        if (task.status === "done") continue;
        const entry = await this.probeAdoptableTask(run, task, paseo);
        if (!entry) continue;
        adopted.set(task.id, entry);
        // A finished worker whose turn was never recorded still counts that turn (in `runTask`); any other adopted
        // worker counts only the turns it takes from now on.
        if (entry.implementer && !(entry.mode === "finished" && task.tokens === 0)) await this.baselineUsage(entry.implementer);
      }
    } catch (error) {
      run.status = previous;
      throw error;
    }
    if (this.disposing) {
      run.status = previous;
      return;
    }
    run.error = null;
    run.cleanedAt = null;
    run.dispatchPaused = false;
    run.needsReconciliation = false;
    // A final review or post-merge verification that did not pass runs again; the tasks it judged stay merged.
    if (run.finalReview && run.finalReview.status !== "passed" && run.finalReview.status !== "fixed") run.finalReview = null;
    if (run.integrationVerify && run.integrationVerify.status !== "passed" && run.integrationVerify.status !== "fixed") {
      run.integrationVerify = null;
    }
    const freshCandidates = run.tasks.filter((t) => t.status !== "done" && !adopted.has(t.id));
    const orphanAgentIds = [
      ...freshCandidates.flatMap((t) => [...(t.implementerAgentId ? [t.implementerAgentId] : []), ...t.reviewerAgentIds]),
      ...run.tasks
        .filter((t) => t.status !== "done" && adopted.has(t.id))
        .flatMap((t) => [
          ...(adopted.get(t.id)?.implementer === null && t.implementerAgentId ? [t.implementerAgentId] : []),
          ...t.reviewerAgentIds,
        ]),
    ];
    // Capture prior branch names before `retryTasks` clears `task.branch = null` so `keepLeftovers` can commit edits.
    const priorBranches = new Map<string, string>(
      freshCandidates.flatMap((t) => (t.branch ? [[t.id, t.branch] as const] : [])),
    );
    const retried = retryTasks(freshCandidates);
    for (const task of run.tasks) {
      const entry = adopted.get(task.id);
      if (!entry) continue;
      task.status = "pending";
      task.round = 0;
      task.waitingPermission = false;
      task.reviewerAgentIds = [];
      task.verdict = null;
      task.error = null;
      task.implementerAgentId = entry.implementer?.id ?? null;
      run.notes.push(
        entry.mode === "running"
          ? textOf(run).noteTaskAdoptedRunning(task.title)
          : textOf(run).noteTaskAdoptedFinished(task.title),
      );
    }
    if (autoResumed && adopted.size > 0) run.notes.push(textOf(run).noteAutoResumed(adopted.size));
    this.launch(run, paseo, async () => {
      if (this.disposing) {
        stopUnfinishedTasks(run);
        run.status = "interrupted";
        run.needsReconciliation = true;
        await this.save(run, paseo);
        return;
      }
      const active = this.activeOf(run);
      for (const entry of adopted.values()) {
        if (entry.implementer) active.workers.add(entry.implementer);
      }
      await this.save(run, paseo);
      await Promise.all(orphanAgentIds.map((id) => archiveAgent(paseo.agents.ref(id)).catch(() => undefined)));
      await Promise.all(retried.map((task) => this.archiveTaskWorkspace(run, task, paseo, priorBranches.get(task.id))));
      if (run.integration && existsSync(run.integration.directory)) {
        await discardUncommitted(run.integration.directory).catch(() => undefined);
      }
      const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
      await this.execute(run, paseo, limitsOf(settings, run.workflow), adopted);
    });
  }

  /** Pauses dispatching new pending tasks on an active run while allowing in-flight tasks to finish and merge. */
  async pauseDispatch(runId: string, paseo: PaseoApi, workspaceId?: string): Promise<void> {
    const run = await this.runOf(runId, paseo, workspaceId);
    if (!this.active.has(run.id) || run.status !== "running") throw new UserError((t) => t.runNotRunning());
    if (run.dispatchPaused) return;
    run.dispatchPaused = true;
    run.notes.push(textOf(run).noteDispatchPaused());
    await this.save(run, paseo);
  }

  /** Resumes dispatching pending tasks on a paused active run. */
  async resumeDispatch(runId: string, paseo: PaseoApi, workspaceId?: string): Promise<void> {
    const run = await this.runOf(runId, paseo, workspaceId);
    const active = this.active.get(run.id);
    if (!active || run.status !== "running") throw new UserError((t) => t.runNotRunning());
    if (!run.dispatchPaused) return;
    run.dispatchPaused = false;
    run.notes.push(textOf(run).noteDispatchResumed());
    await this.save(run, paseo);
    active.wakeDispatch?.();
  }

  /** Injects a live steering instruction for upcoming/retried tasks, or updates one editable task's instructions. */
  async steer(runId: string, instruction: string, paseo: PaseoApi, workspaceId?: string, taskId?: string): Promise<void> {
    const clean = instruction.trim();
    if (!clean) throw new UserError((t) => t.steerInstructionRequired());
    const run = await this.runOf(runId, paseo, workspaceId);
    const canSteerRun = (candidate: Run) =>
      candidate.status === "planning" ||
      candidate.status === "plan_ready" ||
      candidate.status === "running" ||
      canRetry(toRunCard(candidate));
    if (!canSteerRun(run)) throw new UserError((t) => t.runCannotSteer());
    await this.serial.run(run.id, async () => {
      if (!canSteerRun(run)) throw new UserError((t) => t.runCannotSteer());
      const capped = clean.slice(0, 1_000);
      if (taskId) {
        const taskState = run.tasks.find((entry) => entry.id === taskId);
        const planTask = run.plan?.tasks.find((entry) => entry.id === taskId);
        if (!taskState || !planTask) throw new UserError((t) => t.steerTaskNotFound(taskId));
        if (taskState.status !== "pending" && taskState.status !== "failed" && taskState.status !== "blocked" && taskState.status !== "cancelled") {
          throw new UserError((t) => t.steerTaskNotEditable(taskId));
        }
        if (planTask.instructions.length + capped.length > 10_000) throw new UserError((t) => t.steeringLimitReached());
        planTask.instructions = `${planTask.instructions}\n\nAdditional steering:\n${capped}`;
        run.notes.push(textOf(run).noteTaskSteered(taskState.title, shorten(capped, 80)));
      } else {
        if (run.steering.length >= 20) throw new UserError((t) => t.steeringLimitReached());
        run.steering.push(capped);
        run.notes.push(textOf(run).noteRunSteered(shorten(capped, 80)));
      }
      await this.save(run, paseo);
    });
  }

  /** Pushes the integration branch and opens a pull request into the branch the run started from. */
  async openPullRequest(runId: string, paseo: PaseoApi, workspaceId?: string): Promise<string> {
    const run = await this.runOf(runId, paseo, workspaceId);
    const integration = shippable(run);
    return this.serial.run(run.id, async () => {
      if (run.pullRequestUrl) return run.pullRequestUrl;
      await requireReviewedTip(run, integration);
      const remote = await remoteFor(run.repoDir, run.baseRef);
      if (!remote) throw new UserError((t) => t.noRemote());
      await requireGitHubCli(run.repoDir);
      await pushBranch(run.repoDir, integration.branch, remote);
      run.pullRequestUrl = await openGitHubPullRequest(run.repoDir, {
        repo: githubRepoOf(await remoteUrl(run.repoDir, remote).catch(() => "")),
        base: run.baseRef,
        head: integration.branch,
        title: shorten(run.plan?.goal ?? run.request, 72),
        body: pullRequestBody(run),
        // A workflow that delivers drafts opens one by hand too.
        draft: run.workflow?.delivery === "draft_pull_request",
      });
      await this.save(run, paseo);
      return run.pullRequestUrl;
    });
  }

  /**
   * Merges the integration branch into the branch the run started from, in the run's checkout. The
   * checkout must still be on that branch with no tracked change, since an aborted merge might lose them.
   */
  async mergeIntoBase(runId: string, paseo: PaseoApi, workspaceId?: string): Promise<void> {
    const run = await this.runOf(runId, paseo, workspaceId);
    const integration = shippable(run);
    // One merge at a time per checkout, whatever the run: two runs merging into it at once would collide.
    await this.serial.run(run.id, () => this.checkouts.run(run.repoDir, async () => {
      if (run.mergedAt) throw new UserError((t) => t.alreadyMerged(run.baseRef));
      await requireReviewedTip(run, integration);
      const branch = await currentBranch(run.repoDir);
      if (branch !== run.baseRef) throw new UserError((t) => t.checkoutMoved(run.baseRef, branch));
      if (await hasTrackedChanges(run.repoDir)) throw new UserError((t) => t.checkoutDirty(run.baseRef));
      const message = `Merge ${integration.branch} (orchestrator: ${shorten(run.request, 60)})`;
      const conflicts = await mergeBranch(run.repoDir, integration.branch, message);
      if (conflicts.length > 0) throw new UserError((t) => t.mergeConflict(integration.branch, conflicts));
      run.mergedAt = new Date().toISOString();
      await this.save(run, paseo);
    }));
  }

  /** Archives the workspaces a finished run left behind (failed tasks, integration); branches stay. */
  async cleanup(runId: string, paseo: PaseoApi, workspaceId?: string): Promise<number> {
    const run = await this.runOf(runId, paseo, workspaceId);
    return this.serial.run(run.id, () => this.archiveLeftovers(run, paseo));
  }

  private async archiveLeftovers(run: Run, paseo: PaseoApi): Promise<number> {
    if (this.active.has(run.id) || !TERMINAL_RUN_STATUSES.includes(run.status)) {
      throw new UserError((t) => t.onlyFinishedCleanup());
    }
    if (run.cleanedAt) throw new UserError((t) => t.alreadyCleaned());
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
      .slice(0, RECENT_RUNS_LIMIT);
  }

  /** Stops orchestrating; agents keep their history and the runs read as interrupted on next load. */
  dispose(): void {
    // The plugin stops, not the user: runs in progress become interrupted, to retry, and keep their worktrees.
    this.disposing = true;
    for (const active of this.active.values()) {
      active.controller.abort();
      active.wakeDispatch?.();
    }
    // Sidekicks are not adopted after a reload: the ones in the lead's checkout stop (their edits stay on disk)
    // and the lead hears it, instead of waiting for reports nobody will send. Worktree slots keep their work on
    // their branch when their turn unwinds.
    const stopped = new Map<string, { lead: AgentHandle; slots: string[]; agents: AgentHandle[] }>();
    for (const tasks of this.activeSidekickTasks.values()) {
      for (const task of tasks.values()) {
        if (task.cancelled) continue;
        task.cancelled = true;
        task.abortController.abort();
        task.resolveDone("");
        const entry = stopped.get(task.leadId) ?? { lead: task.lead, slots: [], agents: [] };
        entry.slots.push(task.slot);
        if (task.agent && !task.worktreeWorkspaceId) entry.agents.push(task.agent);
        stopped.set(task.leadId, entry);
      }
    }
    for (const { lead, slots, agents } of stopped.values()) {
      void Promise.all(agents.map((agent) => archiveAgent(agent).catch(() => undefined)))
        .then(() => lead.send(sidekicksStoppedByReload([...new Set(slots)]), { activeTurnBehavior: "queue" }))
        .catch((error: unknown) => console.error("Orchestrator: telling the lead its sidekicks stopped failed", errorMessage(error)));
    }
    this.bufferedSidekickReports.clear();
    for (const leadId of [...this.reportHolds.keys()]) this.clearReportHold(leadId);
  }

  /** Lists runs created by `plannerAgentId` in this workspace's repository, newest first. */
  private async plannerRuns(agentId: string, workspaceId: string, paseo: PaseoApi): Promise<Run[]> {
    const { gitDir } = await this.repoOf(paseo, workspaceId);
    return this.store.list(gitDir).filter((run) => run.plannerAgentId === agentId);
  }

  private resolveOwnedRun(runs: readonly Run[], runId: string): Run {
    const exact = runs.find((r) => r.id === runId);
    if (exact) return exact;
    if (runId.length >= 6) {
      const matches = runs.filter((r) => r.id.startsWith(runId));
      if (matches.length === 1) return matches[0];
    }
    throw new UserError((t) => t.runNotOwned(runId));
  }

  /** Returns structured status for this planner conversation's orchestrator run(s). */
  async plannerRunStatus(
    agentId: string,
    workspaceId: string,
    paseo: PaseoApi,
    runId?: string,
    locale: Locale = "en",
  ): Promise<string> {
    const runs = await this.plannerRuns(agentId, workspaceId, paseo);
    if (runs.length === 0) return SERVER_TEXT[locale].noRunsForConversation();
    if (runId) return formatRunStatus([this.resolveOwnedRun(runs, runId)]);
    return formatRunStatus(runs);
  }

  /** Returns the first active run owned by `plannerAgentId` in `gitDir` (excluding `excludeRunId`). */
  activeRunId(plannerAgentId: string, gitDir: string, excludeRunId?: string): string | undefined {
    return this.store
      .list(gitDir)
      .find((run) => run.plannerAgentId === plannerAgentId && run.id !== excludeRunId && isActive(run.status))?.id;
  }

  /** Controls active or stopped runs owned by `agentId` via `manage_run`. */
  async managePlannerRun(
    agentId: string,
    workspaceId: string,
    action: "cancel" | "retry" | "cleanup" | "pause" | "resume" | "steer",
    paseo: PaseoApi,
    runId?: string,
    steerOpts?: { instruction?: string; taskId?: string },
  ): Promise<string> {
    const runs = await this.plannerRuns(agentId, workspaceId, paseo);
    let target: Run | undefined;
    if (runId) {
      target = this.resolveOwnedRun(runs, runId);
    } else if (action === "cancel") {
      target = runs.find((r) => isActive(r.status) || r.status === "plan_ready");
    } else if (action === "pause") {
      target = runs.find((r) => this.active.has(r.id) && r.status === "running" && !r.dispatchPaused);
    } else if (action === "resume") {
      target = runs.find((r) => this.active.has(r.id) && r.status === "running" && r.dispatchPaused);
    } else if (action === "steer") {
      target = runs.find((r) => r.status !== "done" && r.status !== "superseded");
    } else if (action === "retry") {
      target = runs.find((r) => canRetry(toRunCard(r)));
    } else {
      target = runs.find(
        (r) =>
          !this.active.has(r.id) &&
          TERMINAL_RUN_STATUSES.includes(r.status) &&
          !r.cleanedAt &&
          (r.integration !== null || r.tasks.some((task) => task.workspaceId !== null)),
      );
    }
    if (!target) throw new UserError((t) => t.noRunToManage(action));
    if (action === "cancel") {
      await this.cancel(target.id, paseo, workspaceId);
      return SERVER_TEXT[target.locale].runCancelledByPlanner(target.id.slice(0, 8));
    }
    if (action === "pause") {
      await this.pauseDispatch(target.id, paseo, workspaceId);
      return SERVER_TEXT[target.locale].runPausedByPlanner(target.id.slice(0, 8));
    }
    if (action === "resume") {
      await this.resumeDispatch(target.id, paseo, workspaceId);
      return SERVER_TEXT[target.locale].runResumedByPlanner(target.id.slice(0, 8));
    }
    if (action === "steer") {
      if (!steerOpts?.instruction?.trim()) throw new UserError((t) => t.steerInstructionRequired());
      await this.steer(target.id, steerOpts.instruction, paseo, workspaceId, steerOpts.taskId);
      return SERVER_TEXT[target.locale].runSteeredByPlanner(target.id.slice(0, 8));
    }
    if (action === "retry") {
      await this.retry(target.id, paseo, workspaceId);
      return SERVER_TEXT[target.locale].runRetriedByPlanner(target.id.slice(0, 8));
    }
    const archived = await this.cleanup(target.id, paseo, workspaceId);
    return SERVER_TEXT[target.locale].runCleanedByPlanner(target.id.slice(0, 8), archived);
  }

  /** Sends a single closed-loop summary to a composer planner when a run finishes, fails, or is found interrupted. */
  private async notifyPlannerOfRun(run: Run, paseo: PaseoApi): Promise<void> {
    if (this.disposing || run.origin !== "composer" || !run.plannerAgentId) return;
    const newest = this.store.list(run.gitDir).find((entry) => entry.plannerAgentId === run.plannerAgentId);
    if (newest && newest.id !== run.id) return;
    const planner = await liveDelegatePlanner(paseo, run.plannerAgentId);
    if (!planner) return;
    await planner
      .send(runOutcomeReport(run), { activeTurnBehavior: "queue" })
      .catch((error: unknown) => console.error("Orchestrator: notifying planner of run outcome failed", errorMessage(error)));
  }

  /**
   * Tells a composer planner that tasks failed while its run goes on, so it can steer or pause the coming tasks
   * instead of learning it at the end. Failures close together go in one message, a few seconds after the first;
   * none once no other task is left or the run ended, since the run's own report follows.
   */
  private notifyPlannerOfTask(run: Run, task: TaskState, paseo: PaseoApi): void {
    if (this.disposing || run.origin !== "composer" || !run.plannerAgentId) return;
    const pending = this.failureReports.get(run.id);
    if (pending) {
      pending.add(task.id);
      return;
    }
    this.failureReports.set(run.id, new Set([task.id]));
    // Only the run's id is held while waiting: the run is read again when the message goes.
    const runId = run.id;
    setTimeout(() => void this.flushFailureReport(runId, paseo), FAILURE_REPORT_DELAY_MS);
  }

  private async flushFailureReport(runId: string, paseo: PaseoApi): Promise<void> {
    const ids = this.failureReports.get(runId);
    this.failureReports.delete(runId);
    if (!ids || this.disposing) return;
    let run: Run;
    try {
      run = this.store.get(runId);
    } catch {
      return;
    }
    if (!run.plannerAgentId || !isActive(run.status)) return;
    const failed = run.tasks.filter((entry) => ids.has(entry.id) && entry.status === "failed");
    const pending = run.tasks.filter((entry) => !TERMINAL_TASK_STATUSES.includes(entry.status)).length;
    if (failed.length === 0 || pending === 0) return;
    const planner = await liveDelegatePlanner(paseo, run.plannerAgentId);
    if (!planner) return;
    await planner
      .send(taskFailedReport(run, failed, pending), { activeTurnBehavior: "queue" })
      .catch((error: unknown) => console.error("Orchestrator: notifying planner of failed tasks failed", errorMessage(error)));
  }

  /** A run by id; verifies ownership against the caller's repository when a workspace is given. */
  private async runOf(runId: string, paseo: PaseoApi, workspaceId: string | undefined): Promise<Run> {
    const expectedGitDir = workspaceId ? (await this.repoOf(paseo, workspaceId)).gitDir : undefined;
    const run = this.store.get(runId);
    if (expectedGitDir && run.gitDir !== expectedGitDir) throw new UserError((t) => t.runUnknown(runId));
    return run;
  }

  /** Checks the team the planner's composer holds right now, as a run started from the panel would be. */
  private async prepareComposerTeam(run: Run, paseo: PaseoApi, planner: PlannerSnapshot): Promise<void> {
    const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
    const workflow = { ...workflowOf(settings, planner.team.workflow), autoStart: run.workflow?.autoStart ?? false };
    run.roles = await prepareRoles(paseo, await composerRoles(paseo, settings, planner), rolesAtWork(workflow, ["implementer", "reviewer"]));
    run.workflow = workflow;
  }

  private launch(run: Run, paseo: PaseoApi, work: () => Promise<void>): void {
    const entry: ActiveRun = {
      controller: new AbortController(),
      workers: new Set(),
      planner: null,
      critic: null,
      wakeDispatch: null,
    };
    this.active.set(run.id, entry);
    const { signal } = entry.controller;
    void work()
      .catch(async (error: unknown) => {
        run.status = this.disposing ? "interrupted" : signal.aborted ? "cancelled" : "failed";
        if (this.disposing) run.needsReconciliation = true;
        run.error = this.disposing ? textOf(run).pluginStopped() : signal.aborted ? null : messageIn(run.locale, error);
        run.dispatchPaused = false;
        stopUnfinishedTasks(run);
        await this.save(run, paseo);
      })
      .finally(async () => {
        // The critic works in the planner's workspace, which no task cleanup archives; skip during reload so live workers survive.
        if (entry.critic && !this.disposing) await archiveAgent(entry.critic);
        if (this.active.get(run.id) !== entry) return;
        this.active.delete(run.id);
        if (!this.disposing && (run.status === "done" || run.status === "failed")) {
          void this.notifyPlannerOfRun(run, paseo);
        }
      });
  }

  private async plan(run: Run, paseo: PaseoApi, settings: OrchestratorSettings): Promise<void> {
    const planner = await paseo.workspaces.ref(run.workspaceId).agents.create({
      config: agentConfig(run.roles.planner, "planner"),
      title: textOf(run).planTitle(shorten(run.request, 60)),
      prompt: plannerPrompt(run.request, run.workflow?.instructions.planner),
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
    await this.execute(run, paseo, limitsOf(settings, run.workflow));
  }

  private async execute(run: Run, paseo: PaseoApi, asked: Limits, adopted?: Map<string, AdoptedTask>): Promise<void> {
    // The settings' reviews, and those the plan asks for while reviews are on.
    let limits = { ...asked, ...runReviews(asked, run.plan) };
    // The plan's and the whole change's reviews need a read-only model: without one, said at the start, not the end.
    if ((limits.planReview || limits.finalReview) && run.planReview === null && run.finalReview === null) {
      const critic = await criticProfile(paseo, run).catch((error: unknown) => messageIn(run.locale, error));
      if (typeof critic === "string") {
        // A review that was asked for and could not run is recorded as such: the change is not delivered unreviewed.
        if (limits.planReview) run.planReview = { status: "failed", findings: [] };
        if (limits.finalReview) run.finalReview = { status: "failed", findings: [] };
        run.notes.push(textOf(run).noteReviewsSkipped(critic));
        limits = { ...limits, planReview: false, finalReview: false };
      }
    }
    // Only before any task started: a retry, even one switched to a careful workflow, keeps the work merged.
    const untouched = run.integration === null && run.tasks.every((task) => task.status === "pending");
    if (limits.planReview && untouched && (run.planReview === null || run.planReview.status === "running")) {
      await this.reviewPlan(run, paseo, limits);
      this.checkpoint(run);
    }
    await this.ensureIntegration(run, paseo);
    this.checkpoint(run);

    const signal = this.signalOf(run);
    const active = this.activeOf(run);
    const budgetState: BudgetState = { exceeded: false, pausedNoted: false };
    const running = new Map<string, Promise<void>>();
    // Tasks of a run share the start of their prompt (rules, the plan): the first one goes alone for a moment, so the
    // provider has that start in its cache when the others read it, instead of every task writing it at once.
    let warmed = adopted !== undefined && adopted.size > 0;
    for (;;) {
      for (let blocked = blockedTasks(run.tasks); blocked.length > 0; blocked = blockedTasks(run.tasks)) {
        for (const task of blocked) {
          task.status = "blocked";
          task.error = textOf(run).dependencyFailed();
        }
      }
      const budgetPaused = this.noteRunBudgetExceeded(run, limits, budgetState);
      const ready = signal.aborted || budgetPaused || run.dispatchPaused ? [] : readyTasks(run.tasks);
      if (adopted && ready.length > 1) {
        ready.sort((a, b) => Number(adopted.has(b.id)) - Number(adopted.has(a.id)));
      }
      for (const task of ready) {
        if (running.size >= effectiveParallel(limits.parallel, run.plan?.parallelism)) break;
        if (!warmed && running.size > 0) {
          warmed = true;
          await new Promise((resolve) => setTimeout(resolve, PREFIX_WARMUP_MS));
          if (signal.aborted || run.dispatchPaused) break;
        }
        task.status = "implementing";
        const index = run.tasks.indexOf(task);
        const adoptedTask = adopted?.get(task.id);
        adopted?.delete(task.id);
        running.set(
          task.id,
          this.runTask(run, task, index, paseo, limits, budgetState, adoptedTask)
            .catch(async (error: unknown) => {
              task.status = signal.aborted ? "cancelled" : "failed";
              task.error = signal.aborted ? null : messageIn(run.locale, error);
              task.waitingPermission = false;
              await this.save(run, paseo);
              if (task.status === "failed") this.notifyPlannerOfTask(run, task, paseo);
            })
            .finally(() => running.delete(task.id)),
        );
      }
      await this.save(run, paseo);
      if (running.size === 0) {
        if (!signal.aborted && !budgetPaused) {
          if (run.dispatchPaused && run.tasks.some((task) => task.status === "pending")) {
            await awaitDispatchWake(active, signal);
            continue;
          }
          if (!run.dispatchPaused && readyTasks(run.tasks).length > 0) continue;
        }
        break;
      }
      if (run.dispatchPaused && !signal.aborted && !budgetPaused) {
        await awaitDispatchWake(active, signal, running.values());
      } else {
        await Promise.race(running.values());
      }
    }

    run.dispatchPaused = false;

    if (signal.aborted && this.disposing) {
      // Stopped with the plugin: everything stays as it is (live workers untouched), to reconcile/adopt on startup.
      stopUnfinishedTasks(run);
      run.status = "interrupted";
      run.needsReconciliation = true;
      run.error = textOf(run).pluginStopped();
    } else if (signal.aborted) {
      for (const task of run.tasks) if (task.status === "pending") task.status = "cancelled";
      run.status = "cancelled";
      const remainingAdopted = [...(adopted?.values() ?? [])].flatMap((e) => (e.implementer ? [e.implementer] : []));
      adopted?.clear();
      // Stopped first: an adopted worker still writing would add to the leftovers being committed under it.
      await Promise.all(remainingAdopted.map((agent) => archiveAgent(agent)));
      await Promise.all(
        run.tasks.filter((task) => task.status === "cancelled").map((task) => this.archiveTaskWorkspace(run, task, paseo)),
      );
    } else {
      const budgetExceeded = this.noteRunBudgetExceeded(run, limits, budgetState) || budgetState.exceeded;
      if (budgetExceeded) {
        for (const task of run.tasks) {
          if (task.status === "pending" || task.status === "blocked") {
            task.status = "cancelled";
          }
        }
        const remainingAdopted = [...(adopted?.values() ?? [])].flatMap((e) => (e.implementer ? [e.implementer] : []));
        adopted?.clear();
        await Promise.all(remainingAdopted.map((agent) => archiveAgent(agent)));
      }
      const unfinished = run.tasks.filter((task) => task.status !== "done").length;
      let integrationOk = true;
      if (unfinished === 0 && limits.integrationVerifyCommand.trim() !== "") {
        if (budgetExceeded) {
          run.integrationVerify = { status: "failed", findings: [] };
          integrationOk = false;
        } else {
          integrationOk = await this.verifyIntegration(run, paseo, limits);
        }
      }
      const budgetAfterVerify = budgetExceeded || this.noteRunBudgetExceeded(run, limits, budgetState);
      if (unfinished === 0 && integrationOk && limits.finalReview) {
        if (budgetAfterVerify) {
          run.finalReview = { status: "failed", findings: [] };
        } else {
          await this.reviewWhole(run, paseo, limits);
        }
      }
      const finalBudgetExceeded = budgetAfterVerify || this.noteRunBudgetExceeded(run, limits, budgetState);
      const budgetBlockedCheck =
        finalBudgetExceeded && (run.integrationVerify?.status === "failed" || run.finalReview?.status === "failed");
      const allCompletedCleanly = unfinished === 0 && integrationOk && !budgetBlockedCheck;
      run.status = allCompletedCleanly ? "done" : "failed";
      // The commit everything was reviewed up to: delivery ships exactly this, never what was added after.
      if (run.status === "done" && run.integration) {
        run.integration.reviewedTip = await headOf(run.integration.directory).catch(() => undefined);
      }
      run.error =
        run.status === "done"
          ? null
          : finalBudgetExceeded
            ? textOf(run).runBudgetExceeded(compactCount(runTotalTokens(run.usage)), compactCount(limits.maxRunTokens))
            : unfinished > 0
              ? textOf(run).tasksUnfinished(unfinished)
              : textOf(run).integrationVerifyFailed(limits.integrationVerifyCommand.trim());
      // Whether a pull request can be offered: a repository with no remote has nowhere to push.
      if (run.status === "done") run.remote = await remoteFor(run.repoDir, run.baseRef).catch(() => undefined);
    }
    run.dispatchPaused = false;
    await this.save(run, paseo);
    // A change the final review or post-merge verification did not clear waits for the user on the card.
    const integrationCleared =
      run.integrationVerify === null ||
      run.integrationVerify.status === "passed" ||
      run.integrationVerify.status === "fixed";
    const finalCleared = run.finalReview?.status === "passed" || run.finalReview?.status === "fixed";
    const cleared =
      run.planReview?.status !== "failed" &&
      integrationCleared &&
      (finalCleared || (run.finalReview === null && !run.hookRewrote));
    if (run.status === "done" && cleared) await this.deliver(run, paseo, limits.delivery);
  }

  /**
   * The careful workflow's first check: a reviewer reads the plan and the code before any task starts. When it
   * asks for changes, the planner gets them once and its corrected plan replaces this one. A review or a
   * correction that fails leaves the plan as it was, with a note: it never stops the run.
   */
  private async reviewPlan(run: Run, paseo: PaseoApi, limits: Limits): Promise<void> {
    const plan = requirePlan(run);
    run.planReview = { status: "running", findings: [] };
    await this.save(run, paseo);
    try {
      const critic = await this.createWorker(
        run,
        paseo.workspaces.ref(run.workspaceId),
        "reviewer",
        { title: textOf(run).planReviewTitle(), prompt: planReviewPrompt(run.request, plan) },
        await criticProfile(paseo, run),
      );
      this.activeOf(run).critic = critic;
      const answer = { timeoutMs: limits.reviewMs, onPermission: IGNORE_PERMISSION };
      const verdict = await this.askJson(run, critic, "reviewer", (ms) => critic.waitForFinish(ms), parseVerdict, answer);
      const blocking = verdict.findings.filter((finding) => finding.severity === "blocking");
      if (!isBlocking(verdict) || blocking.length === 0) {
        run.planReview = { status: "passed", findings: verdict.findings };
        return;
      }
      run.planReview = { status: "running", findings: blocking };
      await this.save(run, paseo);
      const revised = await this.revisePlan(run, paseo, blocking, limits);
      run.plan = revised;
      run.tasks = revised.tasks.map(initialTask);
      run.planReview = { status: "revised", findings: blocking };
      run.notes.push(textOf(run).notePlanRevised(revised.tasks.length));
    } catch (error) {
      run.planReview = { status: "failed", findings: run.planReview?.findings ?? [] };
      // The final review starts a reviewer of its own; this critic stops, whether its turn or the correction failed.
      const active = this.active.get(run.id);
      if (active?.critic && !this.disposing) await archiveAgent(active.critic);
      if (active) active.critic = null;
      this.checkpoint(run);
      run.notes.push(textOf(run).notePlanReviewFailed(messageIn(run.locale, error)));
    } finally {
      if (!limits.finalReview) {
        const active = this.active.get(run.id);
        if (active?.critic) {
          if (!this.disposing) await archiveAgent(active.critic);
          this.active.get(run.id)?.workers.delete(active.critic);
          active.critic = null;
        }
      }
      await this.save(run, paseo);
    }
  }

  /** The planner's corrected plan: asked of the plugin's own planner, or of the composer's through its tool. */
  private async revisePlan(run: Run, paseo: PaseoApi, findings: Finding[], limits: Limits): Promise<Plan> {
    const plannerId = requirePlanner(run);
    if (run.origin === "orchestrator") {
      // The run's own handle on its planner: its usage counts from where it was, and a failed turn is not archived.
      const active = this.activeOf(run);
      const known = active.planner?.id === plannerId ? active.planner : null;
      const planner = known ?? paseo.agents.ref(plannerId);
      if (!known) await this.baselineUsage(planner);
      active.planner = planner;
      const answer = { timeoutMs: limits.planMs, onPermission: IGNORE_PERMISSION };
      const prompt = planRevisionPrompt(findings, false);
      return this.askJson(run, planner, "planner", (ms) => planner.run(prompt, { timeoutMs: ms }), parsePlan, answer);
    }
    // The composer's planner is the user's conversation: never archived, its plan intercepted on the way in,
    // whether by its tool, by a json block, or after a correction of that block, until the plan's timeout.
    // Never into the user's turn: the request waits until the conversation is free, and the revision's own time
    // only starts then.
    await this.idle(run, paseo.agents.ref(plannerId), limits.planMs);
    const revised = new Promise<Plan>((resolve) => this.revisions.set(plannerId, { run, resolve }));
    const signal = this.signalOf(run);
    let stop = () => {};
    const stopped = new Promise<null>((resolve) => {
      const timer = setTimeout(() => resolve(null), limits.planMs);
      const onAbort = () => resolve(null);
      signal.addEventListener("abort", onAbort, { once: true });
      stop = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      };
    });
    try {
      await paseo.agents.ref(plannerId).send(planRevisionPrompt(findings, true));
      const plan = await Promise.race([revised, stopped]);
      this.checkpoint(run);
      if (!plan) throw new UserError((t) => t.planNotRevised());
      return plan;
    } finally {
      stop();
      // Only this run's request: another run of the same planner may be waiting for its own corrected plan.
      if (this.revisions.get(plannerId)?.run === run) this.revisions.delete(plannerId);
    }
  }

  /**
   * The careful workflow's last check, once every task merged: a reviewer judges the whole change, the plan's
   * critic going on when there is one. Blocking findings get one fix round on the integration branch; what
   * then still blocks stays uncommitted, and the run waits for the user instead of delivering.
   */
  private async reviewWhole(run: Run, paseo: PaseoApi, limits: Limits): Promise<void> {
    const plan = requirePlan(run);
    const integration = run.integration;
    // Set once the fixer starts: whatever it commits after this is undone unless its fix is reviewed and kept.
    let before: string | null = null;
    let critic: AgentHandle | null = null;
    let fixer: AgentHandle | null = null;
    try {
      if (!integration?.base) throw new UserError((t) => t.finalReviewNoBase());
      const { stat, diff } = await treeChanges(integration.directory, integration.base, "HEAD");
      if (diff.length > MAX_DIFF_CHARS) throw new UserError((t) => t.diffTooLarge(MAX_DIFF_CHARS));
      run.finalReview = { status: "running", findings: [] };
      await this.save(run, paseo);
      const workspace = paseo.workspaces.ref(integration.workspaceId);
      const answer = { timeoutMs: limits.reviewMs, onPermission: IGNORE_PERMISSION };
      const active = this.activeOf(run);
      critic = active.critic;
      let verdict: Verdict;
      if (critic) {
        const reviewer = critic;
        const prompt = finalReviewFollowUpPrompt(stat, diff, [...run.steering]);
        verdict = await this.askJson(run, reviewer, "reviewer", (ms) => reviewer.run(prompt, { timeoutMs: ms }), parseVerdict, answer);
      } else {
        const reviewer = await this.createWorker(
          run,
          workspace,
          "reviewer",
          { title: textOf(run).finalReviewTitle(), prompt: finalReviewPrompt(plan, stat, diff, [...run.steering]) },
          await criticProfile(paseo, run),
        );
        critic = reviewer;
        verdict = await this.askJson(run, reviewer, "reviewer", (ms) => reviewer.waitForFinish(ms), parseVerdict, answer);
      }
      if (!isBlocking(verdict)) {
        run.finalReview = { status: "passed", findings: verdict.findings };
        return;
      }
      run.finalReview = { status: "running", findings: verdict.findings };
      await this.save(run, paseo);
      this.checkpoint(run);
      // Everything after this commit is the fixer's, commits it makes on its own included.
      before = await headOf(integration.directory);
      const start = before;
      fixer = await this.createWorker(run, workspace, "implementer", {
        title: textOf(run).finalFixTitle(),
        prompt: finalFixPrompt(plan, verdict, [...run.steering]),
      });
      const options = { timeoutMs: limits.implementMs, access: ROLE_ACCESS.implementer, onPermission: IGNORE_PERMISSION };
      const summary = await this.turn(run, fixer, "implementer", (ms) => fixer!.waitForFinish(ms), options, (t) => t.finalFix());
      const fixed = await stagedChanges(integration.directory, start);
      const reviewer = critic;
      const followUp = reviewFollowUpPrompt("fix", summary, { ...fixed, whole: false });
      const second =
        fixed.diff === ""
          ? verdict
          : await this.askJson(run, reviewer, "reviewer", (ms) => reviewer.run(followUp, { timeoutMs: ms }), parseVerdict, answer);
      if (isBlocking(second)) {
        // The branch goes back to what was reviewed; the fixes stay in the worktree, uncommitted, to read.
        await uncommitSince(integration.directory, integration.branch, start);
        before = null;
        run.finalReview = { status: "remaining", findings: second.findings };
        run.notes.push(textOf(run).noteFinalRemaining());
        return;
      }
      await requireBranch(integration.directory, integration.branch);
      await commitReviewed(integration.directory, "chore(orchestrator): final review fixes");
      before = null;
      run.finalReview = { status: "fixed", findings: verdict.findings };
    } catch (error) {
      // A fix round that did not end in a reviewed commit leaves nothing of the fixer on the branch.
      if (before && integration) await uncommitSince(integration.directory, integration.branch, before).catch(() => undefined);
      run.finalReview = { status: "failed", findings: run.finalReview?.findings ?? [] };
      this.checkpoint(run);
      run.notes.push(textOf(run).noteFinalReviewFailed(messageIn(run.locale, error)));
    } finally {
      if (fixer) {
        await archiveAgent(fixer);
        this.active.get(run.id)?.workers.delete(fixer);
      }
      if (critic) {
        await archiveAgent(critic);
        this.active.get(run.id)?.workers.delete(critic);
        const active = this.active.get(run.id);
        if (active?.critic === critic) active.critic = null;
      }
      await this.save(run, paseo);
    }
  }

  /**
   * Runs `limits.integrationVerifyCommand` on the integration branch once every task merged. If it fails,
   * grants one bounded fixer turn on the integration branch and re-verifies before allowing delivery.
   */
  private async verifyIntegration(run: Run, paseo: PaseoApi, limits: Limits): Promise<boolean> {
    const plan = requirePlan(run);
    const integration = run.integration;
    const cmd = limits.integrationVerifyCommand.trim();
    if (!integration || !cmd) return true;
    run.integrationVerify = { status: "running", findings: [] };
    await this.save(run, paseo);
    let before: string | null = null;
    let fixer: AgentHandle | null = null;
    try {
      const cleanState = await reviewedState(integration.directory);
      const first = await runVerifyCommand(integration.directory, cmd, {
        timeoutMs: limits.reviewMs,
        signal: this.signalOf(run),
      });
      await restoreReviewedState(integration.directory, cleanState, "verification");
      this.checkpoint(run);
      if (first.ok) {
        run.integrationVerify = { status: "passed", findings: [] };
        await this.save(run, paseo);
        return true;
      }

      const initialVerdict = verifyFailedVerdict(first);
      run.integrationVerify = { status: "running", findings: initialVerdict.findings };
      await this.save(run, paseo);

      before = await headOf(integration.directory);
      const workspace = paseo.workspaces.ref(integration.workspaceId);
      fixer = await this.createWorker(run, workspace, "implementer", {
        title: textOf(run).integrationVerifyFixTitle(),
        prompt: integrationVerifyFixPrompt(plan, first, [...run.steering]),
      });
      const options = { timeoutMs: limits.implementMs, access: ROLE_ACCESS.implementer, onPermission: IGNORE_PERMISSION };
      await this.turn(run, fixer, "implementer", (ms) => fixer!.waitForFinish(ms), options, (t) => t.finalFix());
      const fixed = await stagedChanges(integration.directory, before);
      if (fixed.diff === "") {
        run.integrationVerify = { status: "remaining", findings: initialVerdict.findings };
        run.notes.push(textOf(run).noteIntegrationVerifyFailed(first.command));
        await this.save(run, paseo);
        return false;
      }
      const fixedState = await reviewedState(integration.directory);
      const second = await runVerifyCommand(integration.directory, cmd, {
        timeoutMs: limits.reviewMs,
        signal: this.signalOf(run),
      });
      await restoreReviewedState(integration.directory, fixedState, "verification");
      this.checkpoint(run);
      if (second.ok) {
        await requireBranch(integration.directory, integration.branch);
        await commitReviewed(integration.directory, "chore(orchestrator): integration verification fixes");
        before = null;
        run.integrationVerify = { status: "fixed", findings: initialVerdict.findings };
        await this.save(run, paseo);
        return true;
      }
      await uncommitSince(integration.directory, integration.branch, before);
      before = null;
      run.integrationVerify = { status: "remaining", findings: verifyFailedVerdict(second).findings };
      run.notes.push(textOf(run).noteIntegrationVerifyFailed(second.command));
      await this.save(run, paseo);
      return false;
    } catch (error) {
      if (before && integration) await uncommitSince(integration.directory, integration.branch, before).catch(() => undefined);
      this.checkpoint(run);
      run.integrationVerify = { status: "failed", findings: run.integrationVerify?.findings ?? [] };
      run.notes.push(textOf(run).noteIntegrationVerifyFailed(messageIn(run.locale, error)));
      await this.save(run, paseo);
      return false;
    } finally {
      if (fixer) {
        await archiveAgent(fixer);
        this.active.get(run.id)?.workers.delete(fixer);
      }
    }
  }

  /** Ships a finished run as its workflow asks; when that fails, the run card still offers both ways by hand. */
  private async deliver(run: Run, paseo: PaseoApi, delivery: Delivery): Promise<void> {
    if (delivery === "manual") return;
    try {
      if (delivery === "pull_request" || delivery === "draft_pull_request") await this.openPullRequest(run.id, paseo);
      else await this.mergeIntoBase(run.id, paseo);
    } catch (error) {
      run.notes.push(textOf(run).deliveryFailed(messageIn(run.locale, error)));
      await this.save(run, paseo);
    }
  }

  /**
   * The worktree tasks merge into. A retried run keeps its branch, and gets a new worktree on it when a
   * cleanup archived the old one.
   */
  private async ensureIntegration(run: Run, paseo: PaseoApi): Promise<void> {
    const existing = run.integration;
    if (existing) {
      const workspace = await paseo.workspaces.ref(existing.workspaceId).refresh().catch(() => null);
      if (workspace && !workspace.archivingAt && existsSync(existing.directory)) return;
    }
    const wanted = existing?.branch ?? `orchestrator/${slugify(run.request)}-${run.id.slice(0, 6)}`;
    const worktreeSlug = worktreeSlugOf(run);
    // A new integration branch starts from the freshest base: the local branch, or the one it tracks when
    // the local one only lags behind.
    let start = run.baseRef;
    if (!existing) {
      const base = await freshestBase(run.repoDir, run.baseRef);
      start = base.ref;
      if (base.lagged) run.notes.push(textOf(run).noteBaseLagged(run.baseRef, base.ref));
      if (base.unpushed) run.notes.push(textOf(run).noteBaseUnpushed(run.baseRef));
      if (base.fetchError) run.notes.push(textOf(run).noteFetchFailed(run.baseRef, base.fetchError));
    }
    const integration = await paseo.workspaces.create({
      source: existing
        ? { kind: "worktree", cwd: run.repoDir, action: "checkout", refName: wanted, worktreeSlug }
        : { kind: "worktree", cwd: run.repoDir, action: "branch-off", refName: start, branchName: wanted, worktreeSlug },
      title: textOf(run).integrationTitle(shorten(run.request, 40)),
      background: run.workflow?.backgroundWorkers ?? false,
    });
    const directory = await directoryOf(integration);
    // A worktree made again for a retried run keeps where the branch started, not where it is now.
    const base = existing ? existing.base : await headOf(directory);
    run.integration = { workspaceId: integration.id, branch: await currentBranch(directory), directory, base };
    await this.save(run, paseo);
  }

  private async runTask(
    run: Run,
    task: TaskState,
    index: number,
    paseo: PaseoApi,
    limits: Limits,
    budgetState: BudgetState,
    adopted?: AdoptedTask,
  ): Promise<void> {
    const plan = requirePlan(run);
    const planTask = plan.tasks[index];
    const integration = run.integration;
    if (!integration) throw new UserError((t) => t.integrationMissing());
    let workspace: WorkspaceHandle;
    let directory: string;
    let branch: string;
    let base: string;
    if (adopted) {
      workspace = adopted.workspace;
      directory = adopted.directory;
      branch = adopted.branch;
      base = adopted.baseSha;
      task.workspaceId = workspace.id;
      task.branch = branch;
      task.baseSha = base;
    } else {
      // A retry works on a new branch: the failed attempt's branch stays as it was, for reading.
      const part = `${index + 1}${task.attempt > 1 ? `-${task.attempt}` : ""}`;
      workspace = await paseo.workspaces.create({
        source: {
          kind: "worktree",
          cwd: run.repoDir,
          action: "branch-off",
          refName: integration.branch,
          branchName: `${integration.branch}--${part}`,
          worktreeSlug: worktreeSlugOf(run, part),
        },
        title: textOf(run).taskTitle(shorten(task.title, 50)),
        background: limits.backgroundWorkers,
      });
      task.workspaceId = workspace.id;
      await this.save(run, paseo);
      this.checkpoint(run);
      directory = await directoryOf(workspace);
      // Paseo may rename a branch whose name is taken: the merge must take the branch the task works on.
      branch = await currentBranch(directory);
      task.branch = branch;
      await this.save(run, paseo);
      // Everything after this commit is the task's work, commits the implementer makes on its own included.
      // Read before the implementer starts, which its creation does.
      base = await headOf(directory);
      task.baseSha = base;
      await this.save(run, paseo);
    }

    const turn = {
      access: ROLE_ACCESS.implementer,
      timeoutMs: limits.implementMs,
      onPermission: async (waiting: boolean) => {
        task.waitingPermission = waiting;
        await this.save(run, paseo);
      },
    };
    let replayed: string[] = adopted ? [...task.replayedFiles] : [];
    let currentImplementerProfile = run.roles.implementer;
    const primaryImplKey = modelRef(currentImplementerProfile.provider, currentImplementerProfile.model);
    const triedImplementers = new Set<string>([primaryImplKey]);
    if (this.cooldowns.isCoolingDown(primaryImplKey)) {
      const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
      const avail = await this.pickAvailableProfile(
        paseo,
        settings,
        "implementer",
        currentImplementerProfile,
        run.workflow?.fallbacks.implementer ?? settings.fallbacks.implementer,
      );
      if (avail.skippedFrom) {
        run.notes.push(textOf(run).noteCooldownSkipped(textOf(run).role.implementer, avail.skippedFrom.label, avail.profile.label));
        currentImplementerProfile = avail.profile;
        triedImplementers.add(modelRef(avail.profile.provider, avail.profile.model));
      }
    }
    const startImplementer = async (prompt: string, title: string): Promise<AgentHandle> => {
      for (;;) {
        try {
          const worker = await this.createWorker(run, workspace, "implementer", { title, prompt }, currentImplementerProfile);
          task.implementerAgentId = worker.id;
          await this.save(run, paseo);
          return worker;
        } catch (error) {
          const msg = messageIn("en", error);
          if (!isQuotaOrRateLimitError(msg)) throw error;
          this.cooldowns.mark(modelRef(currentImplementerProfile.provider, currentImplementerProfile.model), msg);
          const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
          const fallback = await this.nextFallback(
            paseo,
            settings,
            "implementer",
            triedImplementers,
            "implementer",
            run.workflow?.fallbacks.implementer ?? settings.fallbacks.implementer,
          );
          if (!fallback) throw error;
          const fromLabel = currentImplementerProfile.label;
          currentImplementerProfile = fallback;
          run.notes.push(textOf(run).noteFallback(textOf(run).role.implementer, fromLabel, fallback.label));
        }
      }
    };
    const handoffs = collectUpstreamHandoffs(run, planTask);
    const initialPrompt = implementerPrompt(
      plan,
      planTask,
      task.previousAttempt,
      run.workflow?.instructions.implementer,
      handoffs,
      [...run.steering],
    );
    let implementer: AgentHandle | null = adopted
      ? adopted.implementer
      : await startImplementer(initialPrompt, textOf(run).implementationTitle(task.id));
    if (implementer && adopted) {
      this.activeOf(run).workers.add(implementer);
    }
    let initialReviewerProfile = run.roles.reviewer;
    const primaryRevKey = modelRef(initialReviewerProfile.provider, initialReviewerProfile.model);
    const triedReviewers = new Set<string>([primaryRevKey]);
    if (limits.review && limits.reviewBy !== "planner" && this.cooldowns.isCoolingDown(primaryRevKey)) {
      const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
      const avail = await this.pickAvailableProfile(
        paseo,
        settings,
        "reviewer",
        initialReviewerProfile,
        run.workflow?.fallbacks.reviewer ?? settings.fallbacks.reviewer,
      );
      if (avail.skippedFrom) {
        run.notes.push(textOf(run).noteCooldownSkipped(textOf(run).role.reviewer, avail.skippedFrom.label, avail.profile.label));
        initialReviewerProfile = avail.profile;
        triedReviewers.add(modelRef(avail.profile.provider, avail.profile.model));
      }
    }
    const thread: ReviewThread = {
      reviewer: null,
      since: null,
      verdict: null,
      tried: triedReviewers,
      profile: initialReviewerProfile,
    };
    const checkTaskBudget = () => {
      if (limits.maxTaskTokens > 0 && task.tokens >= limits.maxTaskTokens) {
        throw new UserError((t) => t.taskBudgetExceeded(compactCount(task.tokens), compactCount(limits.maxTaskTokens)));
      }
    };
    const checkRunBudget = () => {
      if (this.noteRunBudgetExceeded(run, limits, budgetState)) {
        throw new UserError((t) => t.runBudgetExceeded(compactCount(runTotalTokens(run.usage)), compactCount(limits.maxRunTokens)));
      }
    };
    const checkBudgets = () => {
      checkTaskBudget();
      checkRunBudget();
    };
    const runImplementerTurn = async (
      startTurn: TurnStart,
      fallbackPrompt: string,
      step: Message,
      quotaNeeded = true,
    ): Promise<string> => {
      for (;;) {
        let outcome: TurnOutcome;
        try {
          if (!implementer) {
            const next = quotaNeeded
              ? quotaContinuationPrompt(fallbackPrompt)
              : `A previous worker stopped after leaving partial work in this worktree. Continue from the files as they are:\n\n${fallbackPrompt}`;
            implementer = await startImplementer(next, textOf(run).implementationTitle(task.id));
            startTurn = (ms) => implementer!.waitForFinish(ms);
          }
          outcome = await this.runWorkerTurn(run, implementer, "implementer", startTurn, turn, currentImplementerProfile.provider, task);
        } catch (error) {
          const msg = messageIn("en", error);
          if (!isQuotaOrRateLimitError(msg)) throw error;
          if (implementer && !this.disposing) await archiveAgent(implementer);
          outcome = { ok: false, rawError: msg, error: () => messageIn(run.locale, error) };
        }
        if (outcome.ok) return outcome.text;
        const raw = outcome.rawError ?? outcome.error(SERVER_TEXT.en);
        if (implementer) this.activeOf(run).workers.delete(implementer);
        if (!isQuotaOrRateLimitError(raw)) {
          throw new UserError((t) => t.stepFailed(step(t), outcome.error(t)));
        }
        this.cooldowns.mark(modelRef(currentImplementerProfile.provider, currentImplementerProfile.model), raw);
        checkBudgets();
        const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
        const fallback = await this.nextFallback(
          paseo,
          settings,
          "implementer",
          triedImplementers,
          "implementer",
          run.workflow?.fallbacks.implementer ?? settings.fallbacks.implementer,
        );
        if (!fallback) {
          throw new UserError((t) => t.stepFailed(step(t), outcome.error(t)));
        }
        const fromLabel = currentImplementerProfile.label;
        currentImplementerProfile = fallback;
        run.notes.push(textOf(run).noteFallback(textOf(run).role.implementer, fromLabel, fallback.label));
        const nextPrompt = quotaContinuationPrompt(fallbackPrompt);
        implementer = await startImplementer(nextPrompt, textOf(run).implementationTitle(task.id));
        startTurn = (ms) => implementer!.waitForFinish(ms);
      }
    };

    const runFollowUpTurn = (followUp: string, fallbackPrompt: string, step: Message) => {
      this.checkpoint(run);
      return runImplementerTurn(
        (ms) => (implementer ? implementer.run(followUp, { timeoutMs: ms }) : Promise.reject(new Error("missing"))),
        fallbackPrompt,
        step,
        false,
      );
    };

    try {
      // What the implementer last said: when it changed nothing, the task fails with its reason.
      let said: string;
      if (adopted?.mode === "finished") {
        said = adopted.summary;
        if (adopted.implementer && task.tokens === 0) {
          this.recordUsage(run, "implementer", adopted.implementer, currentImplementerProfile.provider, task);
        }
      } else {
        said = await runImplementerTurn((ms) => implementer!.waitForFinish(ms), initialPrompt, (t) => t.implementation());
      }
      checkTaskBudget();
      // An implementer that stopped on a question gets the planner's answer and goes on, instead of a review of
      // half-done work. Without a planner, or past the bound, the review reads what it said.
      for (let question = blockedQuestion(said); question && implementer; question = blockedQuestion(said)) {
        let answer: string;
        try {
          answer = await this.askPlannerFor(run, task, question, paseo, this.signalOf(run));
        } catch (error) {
          this.checkpoint(run);
          said = await runFollowUpTurn(messageIn("en", error), initialPrompt, (t) => t.clarification());
          checkTaskBudget();
          break;
        }
        said = await runFollowUpTurn(plannerAnswerPrompt(answer), initialPrompt, (t) => t.clarification());
        checkTaskBudget();
      }

      // Once per attempt, a task its implementer could not get through review goes to the planner's model.
      let escalated = false;
      let scopeNoted = false;
      const loopTracker = new FixLoopTracker();
      let lastStagedFiles: string[] = [];
      // A review can end without a reviewer (markers left, nothing changed): summaries add up until one reads them.
      const changed = (summary: string) => {
        thread.since = { summary: [thread.since?.summary, summary].filter(Boolean).join("\n") };
      };
      for (let replays = 0; ; replays += 1) {
        for (;;) {
          this.checkpoint(run);
          thread.shownTree = undefined;
          // The verification and review must judge the branch that merges.
          await requireBranch(directory, branch);
          const staged = await stagedChanges(directory, base, { alwaysInclude: replayed });
          lastStagedFiles = staged.files;
          let verdict: Verdict;
          let failedVerify: VerifyResult | null = null;
          let failedScope: ScopeCheckResult | null = null;
          if (staged.diff === "") {
            verdict = NO_CHANGES_VERDICT;
          } else {
            const marked = filesWithConflictMarkers(staged.diff).filter((file) => replayed.includes(file));
            if (marked.length > 0) {
              verdict = conflictMarkersVerdict(marked);
            } else {
              const scopeCheck =
                limits.scopeEnforcement === "off"
                  ? null
                  : checkScope(staged.files, planTask.files, plan.outOfScope);
              const scopeViolated =
                scopeCheck !== null && (scopeCheck.outOfScope.length > 0 || scopeCheck.undeclared.length > 0);
              if (scopeViolated && limits.scopeEnforcement === "block") {
                verdict = scopeViolationVerdict(scopeCheck, planTask.files);
                failedScope = scopeCheck;
              } else {
                const scopeWarning = scopeViolated && limits.scopeEnforcement === "warn" ? scopeCheck : null;
                if (scopeWarning && !scopeNoted) {
                  // Said once per attempt, review or not: without a review, this note is the warning's only trace.
                  scopeNoted = true;
                  const files = [...scopeWarning.outOfScope.map((entry) => entry.file), ...scopeWarning.undeclared];
                  run.notes.push(
                    textOf(run).noteScopeWarning(
                      task.title,
                      files.slice(0, MAX_SCOPE_NOTE_FILES).join(", "),
                      Math.max(0, files.length - MAX_SCOPE_NOTE_FILES),
                    ),
                  );
                }
                let verifyEvidence: VerifyEvidence | null = null;
                if (limits.runVerifyCommand && planTask.verify.trim() !== "") {
                  const shownBeforeVerify = await reviewedState(directory);
                  thread.shownTree = shownBeforeVerify.tree;
                  task.status = "verifying";
                  await this.save(run, paseo);
                  const verifyResult = await runVerifyCommand(directory, planTask.verify, {
                    timeoutMs: limits.reviewMs,
                    signal: this.signalOf(run),
                  });
                  await restoreReviewedState(directory, shownBeforeVerify, "verification");
                  this.checkpoint(run);
                  if (!verifyResult.ok) {
                    verdict = verifyFailedVerdict(verifyResult);
                    failedVerify = verifyResult;
                  } else {
                    verifyEvidence = {
                      command: verifyResult.command,
                      durationMs: verifyResult.durationMs,
                      output: verifyResult.output,
                    };
                  }
                }
                if (!failedVerify) {
                  if (!limits.review) {
                    verdict = { verdict: "OK", findings: [] };
                  } else {
                    checkBudgets();
                    task.status = "reviewing";
                    await this.save(run, paseo);
                    verdict = await this.review(
                      run,
                      task,
                      planTask,
                      workspace,
                      directory,
                      limits,
                      { base, replayed },
                      thread,
                      paseo,
                      staged,
                      verifyEvidence,
                      scopeWarning,
                    );
                    checkTaskBudget();
                  }
                }
              }
            }
          }
          task.verdict = verdict!;
          if (!isBlocking(verdict!)) break;

          const currentTree = thread.shownTree ?? (await reviewedState(directory)).tree;
          const loopBreak = loopTracker.record(currentTree, failureFingerprint(verdict!, failedVerify), task.round);
          const triggerEscalate = async (earlyNote: boolean) => {
            checkBudgets();
            escalated = true;
            loopTracker.reset();
            const takeover = await this.escalationProfile(run, paseo);
            this.checkpoint(run);
            if (implementer && !this.disposing) {
              await archiveAgent(implementer);
              this.activeOf(run).workers.delete(implementer);
            }
            implementer = await this.createWorker(
              run,
              workspace,
              "implementer",
              {
                title: textOf(run).escalationTitle(task.id),
                prompt: escalationPrompt(
                  plan,
                  planTask,
                  verdict!,
                  said,
                  run.workflow?.instructions.implementer,
                  handoffs,
                  [...run.steering],
                ),
              },
              takeover,
            );
            // Its later fix turns count with its provider, and a rate limit on it falls back from its model.
            currentImplementerProfile = takeover;
            triedImplementers.add(modelRef(takeover.provider, takeover.model));
            task.implementerAgentId = implementer.id;
            task.status = "fixing";
            run.notes.push(
              earlyNote ? textOf(run).noteCircuitBreakerEscalated(task.title) : textOf(run).noteEscalated(task.title),
            );
            await this.save(run, paseo);
            const escalation = implementer;
            said = await this.turn(
              run,
              escalation,
              "implementer",
              (ms) => escalation.waitForFinish(ms),
              turn,
              (t) => t.escalation(),
              takeover.provider,
              task,
            );
            checkTaskBudget();
            changed(said);
          };

          if (loopBreak && task.round < limits.fixRounds) {
            if (limits.escalate && !escalated) {
              await triggerEscalate(true);
              continue;
            }
            throw new UserError(
              loopBreak.kind === "oscillation"
                ? (t) => t.fixLoopOscillation(loopBreak.firstRound)
                : (t) => t.fixLoopStagnation(),
            );
          }

          if (task.round >= limits.fixRounds && limits.escalate && !escalated) {
            await triggerEscalate(false);
            continue;
          }
          if (task.round >= limits.fixRounds) {
            // An implementer that changed nothing has said why, as its rules ask: that is the task's failure.
            const reason = said.trim().slice(0, 1_000);
            if (verdict! === NO_CHANGES_VERDICT && reason) throw new UserError((t) => t.implementerStopped(reason));
            if (failedScope) {
              const badFiles = [...failedScope.outOfScope.map((e) => e.file), ...failedScope.undeclared];
              throw new UserError((t) => t.scopeViolation(badFiles.join(", ")));
            }
            if (failedVerify) throw new UserError((t) => t.verificationFailed(failedVerify!.command, failedVerify!.output.slice(0, 500)));
            throw new UserError((t) => t.findingsRemain());
          }
          checkBudgets();
          task.round += 1;
          task.status = "fixing";
          await this.save(run, paseo);
          const fix = failedScope
            ? scopeFixPrompt(failedScope, planTask.files, [...run.steering])
            : failedVerify
              ? verifyFixPrompt(failedVerify, [...run.steering])
              : fixPrompt(verdict!, [...run.steering]);
          said = await runFollowUpTurn(
            fix,
            implementerPrompt(
              plan,
              planTask,
              { error: null, findings: verdict!.findings },
              run.workflow?.instructions.implementer,
              handoffs,
              [...run.steering],
            ),
            (t) => t.fix(),
          );
          checkTaskBudget();
          changed(said);
        }

        this.checkpoint(run);
        task.status = "merging";
        await this.save(run, paseo);
        await requireBranch(directory, branch);
        await commitReviewed(directory, `chore(orchestrator): ${task.title}`);
        // A commit hook that rewrote files (a formatter, an end-of-file fixer) is the repository's own: its changes go
        // in, and the run says which files it touched, since nobody reviewed them.
        const committed = await treeOf(directory);
        if (thread.shownTree && committed !== thread.shownTree) {
          const touched = await treeChanges(directory, thread.shownTree, committed).catch(() => null);
          const files = touched?.stat.split(/\r?\n/).slice(0, -1).map((line) => line.split("|")[0].trim()) ?? [];
          run.notes.push(textOf(run).noteHookChanged(task.title, files.join(", ")));
          run.hookRewrote = true;
        }
        const conflicts = await this.serial.run(run.id, () => {
          // Queued behind another merge: a run stopped meanwhile (or the plugin) merges nothing more.
          this.checkpoint(run);
          return mergeBranch(integration.directory, branch, `Merge ${branch} (orchestrator: ${task.title})`);
        });
        if (conflicts.length === 0) break;
        if (replays >= MAX_REPLAYS) throw new UserError((t) => t.mergeConflict(integration.branch, conflicts));
        checkBudgets();
        // Another task merged first and changed the same lines: the implementer reconciles, then a fresh review.
        this.checkpoint(run);
        task.status = "resolving";
        // Clear baseSha while replay resets the task branch onto integration so reload recovery cannot mistake it for merged.
        task.baseSha = null;
        await this.save(run, paseo);
        const replay = await replayOnto(directory, integration.branch);
        base = await headOf(directory);
        task.baseSha = base;
        await this.save(run, paseo);
        // The replayed task is new work to review: it gets its own fix rounds.
        task.round = 0;
        loopTracker.reset();
        replayed = replay.redo ? [] : replay.conflicts;
        task.replayedFiles = replayed;
        await this.save(run, paseo);
        const prompt = replay.redo
          ? redoPrompt(integration.branch, replay.files)
          : replay.conflicts.length > 0
            ? conflictPrompt(integration.branch, replay.conflicts)
            : null;
        changed(
          prompt
            ? await runFollowUpTurn(
                prompt,
                `${implementerPrompt(plan, planTask, null, run.workflow?.instructions.implementer, handoffs, [...run.steering])}\n\n${prompt}`,
                (t) => t.conflictResolution(),
              )
            : "",
        );
        checkTaskBudget();
      }
      task.handoff = {
        files: lastStagedFiles.slice(0, MAX_HANDOFF_FILES),
        summary: buildHandoffSummary(said, task.verdict),
      };
      task.status = "done";
      task.replayedFiles = [];
      await this.save(run, paseo);
      // Archiving takes a few seconds; the next task should not wait for it to get this slot. A stopping plugin
      // touches nothing more: the worktree stays until the run's cleanup.
      if (!this.disposing) void this.archiveTaskWorkspace(run, task, paseo);
    } finally {
      if (implementer) {
        if (!this.disposing) await archiveAgent(implementer);
        this.active.get(run.id)?.workers.delete(implementer);
      }
      if (thread.reviewer) {
        if (!this.disposing) await archiveAgent(thread.reviewer.agent);
        this.active.get(run.id)?.workers.delete(thread.reviewer.agent);
        thread.reviewer = null;
      }
    }
  }

  /** Waits until an agent has no turn in progress, or gives up after `timeoutMs`; a cancelled run stops waiting. */
  private async idle(run: Run, agent: AgentHandle, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      this.checkpoint(run);
      const status = await agent.refresh().then(() => agent.current()?.status, () => undefined);
      if (status === undefined || status === "idle" || status === "error" || status === "closed") return;
      if (Date.now() > deadline) throw new UserError((t) => t.plannerBusy());
      await new Promise((resolve) => setTimeout(resolve, IDLE_POLL_MS));
    }
  }

  /** One handle per planner, so its usage counts on from its last turn instead of from its whole conversation. */
  private plannerHandle(paseo: PaseoApi, run: Run, plannerId: string): AgentHandle {
    const active = this.active.get(run.id);
    if (active?.planner?.id === plannerId) return active.planner;
    const known = this.plannerHandles.get(plannerId);
    if (known) return known;
    const handle = paseo.agents.ref(plannerId);
    this.plannerHandles.set(plannerId, handle);
    return handle;
  }

  /** The planner's model as an implementer, for a task escalated to it: its own provider's writing mode. */
  private async escalationProfile(run: Run, paseo: PaseoApi): Promise<Profile> {
    const { readMode: _read, ...planner } = run.roles.planner;
    const prepared = await prepareRoles(paseo, { planner, implementer: planner, reviewer: planner }, ["implementer"]);
    return prepared.implementer;
  }

  /**
   * Asks for a verdict on everything the task changed since `base`. The task's reviewer goes on from one
   * round to the next, shown only what changed since its last verdict, unless the settings want a fresh
   * one per round. While a file a replay left in conflict still holds markers, the implementer gets it
   * back without a review.
   */
  private async review(
    run: Run,
    task: TaskState,
    planTask: PlanTask,
    workspace: WorkspaceHandle,
    directory: string,
    limits: Limits,
    scope: { base: string; replayed: string[] },
    thread: ReviewThread,
    paseo: PaseoApi,
    preStaged?: { stat: string; diff: string },
    verifyEvidence?: VerifyEvidence | null,
    scopeWarning?: ScopeCheckResult | null,
  ): Promise<Verdict> {
    const { stat, diff } = preStaged ?? (await stagedChanges(directory, scope.base, { alwaysInclude: scope.replayed }));
    if (diff === "") return NO_CHANGES_VERDICT;
    // Elsewhere, a line that looks like a marker may be the task's content, such as docs about git.
    const marked = filesWithConflictMarkers(diff).filter((file) => scope.replayed.includes(file));
    if (marked.length > 0) return conflictMarkersVerdict(marked);
    // Review turned off: a task that changed something and holds no conflict marker merges as it is.
    if (!limits.review) return { verdict: "OK", findings: [] };
    if (diff.length > MAX_DIFF_CHARS) {
      throw new UserError((t) => t.diffTooLarge(MAX_DIFF_CHARS));
    }
    const shown = await reviewedState(directory);
    thread.shownTree = shown.tree;
    const answer = { timeoutMs: limits.reviewMs, onPermission: IGNORE_PERMISSION };
    const { since } = thread;
    let verdict: Verdict;
    let freshAgentToArchive: AgentHandle | null = null;
    const plannerId = run.plannerAgentId;
    if (limits.reviewBy === "planner" && plannerId) {
      // The planner reviews, as Devin Fusion's lead: the plan and the code it read are in its cache, and it knows
      // what it meant. One review at a time in its conversation, sent as the implementer's message so it waits
      // for the planner's current turn instead of cutting it off.
      const asked = thread.verdict && isBlocking(thread.verdict) ? thread.verdict.findings : [];
      const prompt = plannerReviewPrompt(requirePlan(run), planTask, stat, diff, asked, since?.summary ?? "", verifyEvidence, scopeWarning, [...run.steering]);
      const send = { sourceAgentId: task.implementerAgentId ?? undefined, activeTurnBehavior: "queue" as const };
      verdict = await this.plannerReviews.run(plannerId, async () => {
        // A review still queued when the run was cancelled is not posted into the planner's conversation.
        this.checkpoint(run);
        const planner = this.plannerHandle(paseo, run, plannerId);
        // Sent only once the conversation is free: a permission the user is answering is never the review's to refuse.
        await this.idle(run, planner, limits.reviewMs);
        // A planner this process did not create is the user's conversation: whatever was said in it since the last
        // review (the user's own turns included) is not this review's, so the count restarts from now every time.
        if (planner !== this.active.get(run.id)?.planner) await this.baselineUsage(planner, true);
        return this.askJson(run, planner, "planner", (ms) => planner.run(prompt, { timeoutMs: ms, ...send }), parseVerdict, answer, send, undefined, task);
      });
    } else {
      for (;;) {
        if (!thread.reviewer && this.cooldowns.isCoolingDown(modelRef(thread.profile.provider, thread.profile.model))) {
          const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
          const avail = await this.pickAvailableProfile(
            paseo,
            settings,
            "reviewer",
            thread.profile,
            run.workflow?.fallbacks.reviewer ?? settings.fallbacks.reviewer,
          );
          if (avail.skippedFrom) {
            run.notes.push(textOf(run).noteCooldownSkipped(textOf(run).role.reviewer, avail.skippedFrom.label, avail.profile.label));
            thread.profile = avail.profile;
            thread.tried.add(modelRef(avail.profile.provider, avail.profile.model));
          }
        }
        const currentReviewer = thread.reviewer;
        let createdReviewer: AgentHandle | null = null;
        try {
          if (currentReviewer && since) {
            // On the same base, the trees it judged and is shown now: what changed since its verdict, unless that is
            // no smaller than the whole change. A replay moved the base: the whole change again.
            const replayed = currentReviewer.base !== scope.base;
            const delta = replayed ? null : await treeChanges(directory, currentReviewer.tree, shown.tree).catch(() => null);
            const changes = delta && delta.diff.length < diff.length ? { ...delta, whole: false } : { stat, diff, whole: true };
            const prompt = reviewFollowUpPrompt(replayed ? "replay" : "fix", since.summary, changes, verifyEvidence, scopeWarning, [...run.steering]);
            verdict = await this.askJson(
              run,
              currentReviewer.agent,
              "reviewer",
              (ms) => currentReviewer.agent.run(prompt, { timeoutMs: ms }),
              parseVerdict,
              answer,
              {},
              thread.profile.provider,
              task,
            );
            Object.assign(currentReviewer, { tree: shown.tree, base: scope.base });
          } else {
            // A fresh reviewer after fixes is told what the last reviewer asked for, so it checks that first.
            const asked = thread.verdict && isBlocking(thread.verdict) ? thread.verdict : null;
            const earlier = since && asked ? { findings: asked.findings, summary: since.summary } : null;
            const agent = await this.createWorker(
              run,
              workspace,
              "reviewer",
              {
                title: textOf(run).reviewTitle(task.id, task.reviewerAgentIds.length + 1),
                prompt: reviewerPrompt(
                  requirePlan(run),
                  planTask,
                  stat,
                  diff,
                  earlier,
                  run.workflow?.instructions.reviewer,
                  verifyEvidence,
                  scopeWarning,
                  [...run.steering],
                ),
              },
              thread.profile,
            );
            createdReviewer = agent;
            task.reviewerAgentIds.push(agent.id);
            await this.persist(run);
            verdict = await this.askJson(
              run,
              agent,
              "reviewer",
              (ms) => agent.waitForFinish(ms),
              parseVerdict,
              answer,
              {},
              thread.profile.provider,
              task,
            );
            if (limits.freshReviewer) {
              thread.reviewer = null;
              freshAgentToArchive = agent;
            } else {
              thread.reviewer = { agent, tree: shown.tree, base: scope.base };
            }
          }
          break;
        } catch (error) {
          const msg = messageIn("en", error);
          if (!isQuotaOrRateLimitError(msg)) {
            if (createdReviewer) {
              await archiveAgent(createdReviewer);
              this.active.get(run.id)?.workers.delete(createdReviewer);
            }
            throw error;
          }
          this.cooldowns.mark(modelRef(thread.profile.provider, thread.profile.model), msg);
          const failedReviewer = createdReviewer ?? currentReviewer?.agent ?? null;
          if (failedReviewer) {
            await archiveAgent(failedReviewer);
            this.activeOf(run).workers.delete(failedReviewer);
          }
          if (currentReviewer) thread.reviewer = null;
          await restoreReviewedState(directory, shown);
          const { settings } = await effectiveSettings(await this.readSettings(), run.repoDir);
          const fallback = await this.nextFallback(
            paseo,
            settings,
            "reviewer",
            thread.tried,
            "reviewer",
            run.workflow?.fallbacks.reviewer ?? settings.fallbacks.reviewer,
          );
          if (!fallback) throw error;
          run.notes.push(textOf(run).noteFallback(textOf(run).role.reviewer, thread.profile.label, fallback.label));
          thread.profile = fallback;
        }
      }
    }
    thread.since = null;
    thread.verdict = verdict;
    // A reviewer given a mode that runs commands may have changed the worktree; only what it judged is kept.
    try {
      await restoreReviewedState(directory, shown);
    } finally {
      if (freshAgentToArchive) {
        await archiveAgent(freshAgentToArchive);
        this.active.get(run.id)?.workers.delete(freshAgentToArchive);
      }
    }
    return verdict;
  }

  private async createWorker(
    run: Run,
    workspace: WorkspaceHandle,
    role: Extract<Role, "implementer" | "reviewer">,
    options: { title: string; prompt: string },
    profile: Profile = run.roles[role],
  ): Promise<AgentHandle> {
    const agent = await workspace.agents.create({
      config: agentConfig(profile, role),
      parent: run.plannerAgentId ?? undefined,
      background: run.workflow?.backgroundWorkers ?? false,
      labels: labels(run, role),
      metadata: { [WORKER_KEY]: run.id },
      ...options,
    });
    const active = this.activeOf(run);
    // Unrecorded agents cannot be adopted on reload, so always clean up if creation raced with stop/dispose.
    if (active.controller.signal.aborted) {
      await archiveAgent(agent);
      throw new UserError((t) => t.runCancelled());
    }
    active.workers.add(agent);
    return agent;
  }

  /** Runs one worker turn, records usage, and returns the raw outcome (archiving failed workers). */
  private async runWorkerTurn(
    run: Run,
    agent: AgentHandle,
    role: Role,
    start: TurnStart,
    options: Omit<TurnOptions, "signal">,
    provider?: string,
    task?: TaskState,
  ): Promise<TurnOutcome> {
    const outcome = await finishTurn(agent, start, { ...options, signal: this.signalOf(run) });
    this.recordUsage(run, role, agent, provider, task);
    // The planner is never archived by a failed turn or a plugin reload.
    if (!outcome.ok && !this.disposing && agent !== this.active.get(run.id)?.planner && agent.id !== run.plannerAgentId) {
      await archiveAgent(agent);
    }
    return outcome;
  }

  /** Runs one worker turn; a worker whose turn fails (timeout, error) is archived so it stops working. */
  private async turn(
    run: Run,
    agent: AgentHandle,
    role: Role,
    start: TurnStart,
    options: Omit<TurnOptions, "signal">,
    step: Message,
    provider?: string,
    task?: TaskState,
  ): Promise<string> {
    const outcome = await this.runWorkerTurn(run, agent, role, start, options, provider, task);
    if (outcome.ok) return outcome.text;
    throw new UserError((t) => t.stepFailed(step(t), outcome.error(t)));
  }

  /** Adds what the agent's last turn sent to its role's total (and task total when given); the next save keeps it. */
  private recordUsage(run: Run, role: Role, agent: AgentHandle, provider = run.roles[role].provider, task?: TaskState): void {
    const current = agent.lastUsage;
    const turn = turnUsage(provider, this.usageSeen.get(agent) ?? null, current);
    if (current) this.usageSeen.set(agent, current);
    if (turn) {
      run.usage[role] = addUsage(run.usage[role], turn);
      if (task) task.tokens = (task.tokens ?? 0) + Math.round(roleTotalTokens(turn));
    }
  }

  /**
   * Takes an agent this process did not create where it stands now, so a provider counting whole conversations
   * charges its next turn alone, not every turn it took before (another process's, or the user's).
   */
  private async baselineUsage(agent: AgentHandle, fromNow = false): Promise<void> {
    if (!fromNow && this.usageSeen.has(agent)) return;
    await agent.refresh().catch(() => undefined);
    if (agent.lastUsage) this.usageSeen.set(agent, agent.lastUsage);
  }

  private noteRunBudgetExceeded(run: Run, limits: Limits, budgetState: BudgetState): boolean {
    if (limits.maxRunTokens <= 0) return false;
    const used = runTotalTokens(run.usage);
    if (used < limits.maxRunTokens) return false;
    budgetState.exceeded = true;
    if (!budgetState.pausedNoted) {
      budgetState.pausedNoted = true;
      run.notes.push(textOf(run).noteRunBudgetPaused(compactCount(used), compactCount(limits.maxRunTokens)));
    }
    return true;
  }

  /** Runs a turn that must answer with JSON, and gives the agent one chance to fix an unreadable answer. */
  private async askJson<T>(
    run: Run,
    agent: AgentHandle,
    role: Extract<Role, "planner" | "reviewer">,
    firstTurn: TurnStart,
    parse: (text: string) => ParseResult<T>,
    options: Omit<TurnOptions, "signal" | "access">,
    send: { sourceAgentId?: string; activeTurnBehavior?: "queue" } = {},
    provider?: string,
    task?: TaskState,
  ): Promise<T> {
    const turn = { ...options, access: ROLE_ACCESS[role] };
    const first = parse(await this.turn(run, agent, role, firstTurn, turn, (t) => t.answer(), provider, task));
    if (first.ok) return first.value;
    const correction = jsonCorrectionPrompt(first.error);
    const second = parse(
      await this.turn(run, agent, role, (ms) => agent.run(correction, { timeoutMs: ms, ...send }), turn, (t) => t.correctedAnswer(), provider, task),
    );
    if (!second.ok) throw new UserError((t) => t.unusableAnswer(second.error));
    return second.value;
  }

  /** Archives a task's worktree workspace (its branch stays) and forgets it once Paseo confirms. */
  private async archiveTaskWorkspace(
    run: Run,
    task: TaskState,
    paseo: PaseoApi,
    branchOverride?: string | null,
  ): Promise<boolean> {
    if (task.workspaceId === null) return false;
    const branch = branchOverride ?? task.branch;
    // An attempt that did not merge keeps its work on its own branch, to read or to start again from.
    if (task.status !== "done") {
      const workspace = await paseo.workspaces.ref(task.workspaceId).refresh().catch(() => null);
      const directory = workspace?.workspaceDirectory;
      if (directory && existsSync(directory) && branch) {
        await keepLeftovers(directory, branch, `chore(orchestrator): unfinished ${task.title}`).catch((error: unknown) =>
          console.error(`Orchestrator: keeping the work of ${task.id} failed`, errorMessage(error)),
        );
      }
    }
    const archived = await archiveWorkspace(paseo, task.workspaceId);
    if (archived) {
      task.workspaceId = null;
      await this.persist(run);
    }
    return archived;
  }

  /**
   * Saves the run and refreshes its live card in the planner's timeline. The card first appears once
   * the planner has answered, so it sits below the plan rather than above it.
   */
  private async save(run: Run, paseo: PaseoApi): Promise<void> {
    await this.persist(run);
    await this.refreshTimelineCard(run, paseo);
  }

  private async refreshTimelineCard(run: Run, paseo: PaseoApi): Promise<void> {
    if (!run.plannerAgentId || run.status === "planning") return;
    const card = paseo.agents
      .ref(run.plannerAgentId)
      .timeline.append({
        type: "plugin",
        id: `run-${run.id}`,
        kind: RUN_CARD_KIND,
        version: RUN_CARD_VERSION,
        data: toRunCard(run),
      })
      .catch((error: unknown) => console.error("Orchestrator: timeline card update failed", errorMessage(error)));
    await Promise.all([this.refreshLiveRun(run, paseo), card]);
  }

  /**
   * Keeps on the planner what its run is doing now, which its composer shows live: the card scrolls away as the
   * conversation goes on. Written only when it changed, since a run saves often.
   */
  private async refreshLiveRun(run: Run, paseo: PaseoApi): Promise<void> {
    if (!run.plannerAgentId) return;
    const live = liveRunOf(run);
    const key = JSON.stringify(live);
    if (this.liveRuns.get(run.id) === key) return;
    this.liveRuns.set(run.id, key);
    if (TERMINAL_RUN_STATUSES.includes(run.status)) this.liveRuns.delete(run.id);
    await paseo.agents
      .ref(run.plannerAgentId)
      .setMetadata({ [LIVE_RUN_KEY]: live })
      .catch((error: unknown) => {
        this.liveRuns.delete(run.id);
        console.error("Orchestrator: live run update failed", errorMessage(error));
      });
  }

  /** A failed write must not fail a task: the state stays in memory and the next save retries. */
  private async persist(run: Run): Promise<void> {
    await this.store.save(run).catch((error: unknown) => console.error("Orchestrator: saving run failed", errorMessage(error)));
  }

  /** Stops the run's own flow once it has been cancelled. */
  private checkpoint(run: Run): void {
    if (this.signalOf(run).aborted) throw new UserError((t) => t.runCancelled());
  }

  private signalOf(run: Run): AbortSignal {
    return this.activeOf(run).controller.signal;
  }

  private activeOf(run: Run): ActiveRun {
    const active = this.active.get(run.id);
    if (!active) throw new UserError((t) => t.runNotActive());
    return active;
  }

  private async readSettings(): Promise<OrchestratorSettings> {
    const state = await this.settings.read();
    if (state.status !== "ready") throw new UserError((t) => t.invalidSettings(state.error));
    return state.values;
  }
}

function saveSidekickPool(lead: AgentHandle, pool: Record<string, SidekickPoolEntry>): Promise<void> {
  return saveSidekickPoolOrThrow(lead, pool).catch(() => undefined);
}

function saveSidekickPoolOrThrow(lead: AgentHandle, pool: Record<string, SidekickPoolEntry>): Promise<void> {
  return lead.setMetadata({ [SIDEKICKS_KEY]: pool, [SIDEKICK_KEY]: null });
}

/** Stops an agent. One that could not be archived keeps working, so the failure is logged. */
function archiveAgent(agent: AgentHandle): Promise<void> {
  if (agent.current()?.archivedAt) return Promise.resolve();
  return agent.archive().then(
    () => undefined,
    (error: unknown) => console.error(`Orchestrator: archiving agent ${agent.id} failed`, errorMessage(error)),
  );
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
    | "workflow"
    | "plannerAgentId"
    | "plan"
    | "locale"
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
      ...(dirty ? [SERVER_TEXT[fields.locale].noteDirty()] : []),
    ],
    cleanedAt: null,
    pullRequestUrl: null,
    mergedAt: null,
    planReview: null,
    finalReview: null,
    integrationVerify: null,
    usage: {},
    dispatchPaused: false,
    needsReconciliation: false,
    steering: [],
    createdAt: now,
    updatedAt: now,
  };
}

/** How often a busy conversation is checked again before the orchestrator speaks into it. */
const IDLE_POLL_MS = 2_000;

/** Below the ten minutes Paseo gives a tool call. */
const ADVISOR_MAX_MS = 9 * 60_000;
/** A run's planner when it is still a live composer planner of the delegate way of working, else null. */
async function liveDelegatePlanner(paseo: PaseoApi, plannerAgentId: string): Promise<AgentHandle | null> {
  const planner = paseo.agents.ref(plannerAgentId);
  const current = await planner.refresh().then(() => planner.current(), () => null);
  if (!current || current.archivedAt || current.status === "closed") return null;
  return isDelegatePlanner(current.metadata) ? planner : null;
}

/** How long a failed task waits for others before its planner is told: one message for failures close together. */
const FAILURE_REPORT_DELAY_MS = 15_000;
/** How long the first task of a run goes alone before the others, so they read its prompt's start from the cache. */
const PREFIX_WARMUP_MS = 3_000;
const DELEGATE_WAIT_MAX_MS = 9 * 60_000;
/** How long finished sidekick reports wait for the rest of their wave before reaching the lead anyway. */
const REPORT_HOLD_MAX_MS = 2 * 60_000;
const RECENT_INTERRUPTED_MS = 24 * 60 * 60_000;

function normalizeSlot(rawSlot?: string): string {
  return (rawSlot?.trim() || "default").replace(/[^\w.-]+/g, "-").slice(0, 40) || "default";
}

function waitWithinBudget(promise: Promise<unknown>, timeoutMs: number, signal?: AbortSignal): Promise<"settled" | "timeout"> {
  if (signal?.aborted) return Promise.resolve("timeout");
  return new Promise((resolve) => {
    const finish = (outcome: "settled" | "timeout") => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const onAbort = () => finish("timeout");
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      () => finish("settled"),
      () => finish("settled"),
    );
  });
}

/** What an executor keeps of its advisor: its id, and the model it was started with. */
const AdvisorRefSchema = z.object({ id: z.string(), choice: z.string(), fallback: z.boolean().optional() });
type SidekickPoolEntry = z.infer<typeof AdvisorRefSchema>;
const SidekicksMapSchema = z.record(z.string(), AdvisorRefSchema);

/** Internal signal used by `reviewCompanion` so quota errors can trigger a fallback reviewer. */
class QuotaError extends UserError {
  constructor(readonly raw: string, describe: Message) {
    super(describe);
  }
}

/** The roles a run will start agents for: a workflow without any review never needs its reviewer. */
function rolesAtWork(workflow: Workflow, roles: readonly Role[]): Role[] {
  // Reviews on cover a final review the plan may ask for.
  const reviewing = workflow.review || workflow.planReview || workflow.finalReview;
  return roles.filter((role) => role !== "reviewer" || reviewing);
}

/**
 * The reviewer that judges the plan and the whole change, always read-only: nothing undoes what it would change,
 * in the planner's checkout or on the integration branch. The run's reviewer in its provider's read-only mode,
 * or, when that provider has none, the planner, which always has one.
 */
async function criticProfile(paseo: PaseoApi, run: Run): Promise<Profile> {
  for (const profile of [run.roles.reviewer, run.roles.planner]) {
    const modes = (await paseo.providers.listModes(profile.provider).catch(() => ({ modes: [] }))).modes ?? [];
    const readOnly = pickReadOnlyMode(modes, profile.provider);
    if (readOnly) return { ...profile, readMode: readOnly };
  }
  // Nothing undoes what this review would change: without a read-only model, it does not run.
  throw new UserError((t) => t.noReadOnlyCritic());
}

/** Refuses to ship an integration branch that moved since the run finished: those commits were never reviewed. */
async function requireReviewedTip(run: Run, integration: NonNullable<Run["integration"]>): Promise<void> {
  if (!integration.reviewedTip) return;
  const tip = await tipOf(run.repoDir, integration.branch);
  if (tip !== integration.reviewedTip) throw new UserError((t) => t.branchMoved(integration.branch));
}

/** The integration branch of a run that can ship. */
function shippable(run: Run): NonNullable<Run["integration"]> {
  if (!canShip(toRunCard(run)) || !run.integration) throw new UserError((t) => t.notShippable());
  return run.integration;
}

/** The pull request's description, in the run's language: the plan's goal, decisions, tasks and acceptance. */
export function pullRequestBody(run: Run): string {
  const plan = run.plan;
  if (!plan) return run.request;
  const text = textOf(run);
  const section = (title: string, items: string[]) =>
    items.length === 0 ? [] : [`## ${title}`, "", ...items.map((item) => `- ${item}`), ""];
  const tasks = plan.tasks.map((task) => `${task.title} (${task.files.map((file) => `\`${file}\``).join(", ")})`);
  return [
    plan.goal,
    "",
    ...section(text.pullRequestDecisions(), plan.decisions),
    ...section(text.pullRequestTasks(), tasks),
    ...section(text.pullRequestAcceptance(), plan.acceptance),
  ]
    .join("\n")
    .trim();
}

function requirePlanner(run: Run): string {
  if (!run.plannerAgentId) throw new UserError((t) => t.plannerMissing());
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
    attempt: 1,
    previousAttempt: null,
    tokens: 0,
    handoff: null,
    baseSha: null,
    replayedFiles: [],
    questions: 0,
  };
}

function collectUpstreamHandoffs(run: Run, planTask: PlanTask): UpstreamHandoff[] {
  const byId = new Map(run.tasks.map((entry) => [entry.id, entry]));
  const handoffs: UpstreamHandoff[] = [];
  for (const depId of planTask.dependsOn) {
    const dep = byId.get(depId);
    if (!dep || dep.status !== "done" || !dep.handoff) continue;
    handoffs.push({
      id: dep.id,
      title: dep.title,
      files: dep.handoff.files,
      summary: dep.handoff.summary,
    });
  }
  return handoffs;
}

/** Whether the latest run that started among these used up its token budget. */
export function lastRunOverBudget(runs: readonly Run[]): boolean {
  const started = runs.filter((entry) => entry.integration !== null);
  const last = started.reduce<Run | null>((latest, entry) => (!latest || entry.createdAt > latest.createdAt ? entry : latest), null);
  const budget = last?.workflow?.maxRunTokens ?? 0;
  return budget > 0 && runTotalTokens(last?.usage) >= budget;
}

function buildHandoffSummary(said: string, verdict: Verdict | null): string {
  const clean = said.trim();
  if (clean) return clean.slice(0, MAX_HANDOFF_SUMMARY_CHARS);
  const minors = verdict?.findings.map((f) => `${f.location}: ${f.problem}`).join("; ").trim();
  return minors ? minors.slice(0, MAX_HANDOFF_SUMMARY_CHARS) : "Completed.";
}

async function awaitDispatchWake(
  active: ActiveRun,
  signal: AbortSignal,
  running?: Iterable<Promise<void>>,
): Promise<void> {
  const wake = waitForDispatchWake(active, signal);
  try {
    await (running ? Promise.race([...running, wake.promise]) : wake.promise);
  } finally {
    wake.cleanup();
  }
}

function waitForDispatchWake(
  active: ActiveRun,
  signal: AbortSignal,
): { promise: Promise<void>; cleanup(): void } {
  if (signal.aborted) return { promise: Promise.resolve(), cleanup: () => undefined };
  let resolved = false;
  let resolvePromise!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = () => {
      if (resolved) return;
      resolved = true;
      resolve();
    };
  });
  const onWake = () => resolvePromise();
  active.wakeDispatch = onWake;
  signal.addEventListener("abort", onWake, { once: true });
  return {
    promise,
    cleanup() {
      if (active.wakeDispatch === onWake) active.wakeDispatch = null;
      signal.removeEventListener("abort", onWake);
      resolvePromise();
    },
  };
}

/** A run's workflow, or the settings' for a run started before runs had one; the timeouts stay the settings'. */
/** Files a sidekick changed outside the ones its lead gave it, at most a screenful. */
async function changedOutside(
  dir: string,
  from: string,
  to: string,
  files: readonly string[] | undefined,
  othersFiles: readonly string[] = [],
): Promise<string[]> {
  if (!files) return [];
  const changed = await changedFiles(dir, from, to).catch(() => []);
  return checkScope(changed, [...files, ...othersFiles], []).undeclared.slice(0, 30);
}

/** The advisor of an executor: the one picked in the dialog, else the settings' planner. */
function advisorPickOf(team: ComposerTeam, settings: OrchestratorSettings): { profile: string; thinking: string | null } | null {
  if (team.advisor?.profile) return { profile: team.advisor.profile, thinking: team.advisor.thinking ?? null };
  return settings.roles.planner ? { profile: settings.roles.planner, thinking: null } : null;
}

function limitsOf(settings: OrchestratorSettings, workflow: Workflow = workflowOf(settings)): Limits {
  return {
    parallel: workflow.parallel,
    fixRounds: workflow.fixRounds,
    freshReviewer: workflow.freshReviewer,
    delivery: workflow.delivery,
    review: workflow.review,
    planReview: workflow.planReview,
    finalReview: workflow.finalReview,
    escalate: workflow.escalate,
    reviewBy: workflow.reviewBy,
    backgroundWorkers: workflow.backgroundWorkers,
    runVerifyCommand: workflow.runVerifyCommand,
    integrationVerifyCommand: workflow.integrationVerifyCommand,
    scopeEnforcement: workflow.scopeEnforcement,
    maxTaskTokens: workflow.maxTaskTokens,
    maxRunTokens: workflow.maxRunTokens,
    planMs: minutes(settings.timeoutMinutes.plan),
    implementMs: minutes(settings.timeoutMinutes.implement),
    reviewMs: minutes(settings.timeoutMinutes.review),
  };
}

function requirePlan(run: Run): Plan {
  if (!run.plan) throw new UserError((t) => t.planMissing());
  return run.plan;
}

async function directoryOf(workspace: WorkspaceHandle): Promise<string> {
  const directory = workspace.directory ?? (await workspace.refresh())?.workspaceDirectory;
  if (!directory) throw new UserError((t) => t.noDirectory(workspace.id));
  return directory;
}

/** What the run tells people, in the language it was started in. */
function textOf(run: Run): ServerText {
  return SERVER_TEXT[run.locale];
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

/**
 * The folder name of a run's worktree. Paseo otherwise derives it from the branch, cut short: the branches
 * of a long request then share one folder, and parallel tasks collide on it.
 */
function worktreeSlugOf(run: Run, task?: string): string {
  return `orchestrator-${run.id.slice(0, 8)}${task ? `-${task}` : ""}`;
}

function slugify(text: string): string {
  const slug = stripAccents(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return slug || "run";
}
