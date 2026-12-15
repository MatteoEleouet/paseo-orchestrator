import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { errorMessage } from "../shared/format";
import { jsonCandidates } from "../shared/json";
import { parsePlan, PlanSchema } from "../shared/plan";
import { z } from "zod";
import { pickWritingMode, plannerModeOf, plannerRefuses } from "../shared/provider";
import { forkConversation, switchPattern } from "../shared/run";
import {
  COMPOSER_TEAM_KEY,
  composerTeamOf,
  CREATED_PATTERN_KEY,
  modelRef,
  PATTERN_KEY,
  PatternSchema,
  patternOf,
  SELF_KEY,
  SWITCH_KEY,
  helpersOf,
  isDelegatePlanner,
  type ComposerTeam,
} from "../shared/settings";
import { ADVISOR_KEY, COMPANION_REVIEWER_KEY, SIDEKICK_KEY, SIDEKICKS_KEY, turnOutput, WORKER_KEY, type PaseoApi } from "./agents";
import type { Engine } from "./engine";
import {
  ASK_ADVISOR_DESCRIPTION,
  ASK_ADVISOR_TOOL,
  ASK_PLANNER_DESCRIPTION,
  ASK_PLANNER_TOOL,
  CANCEL_DELEGATE_DESCRIPTION,
  CANCEL_DELEGATE_TOOL,
  DELEGATE_DESCRIPTION,
  DELEGATE_TOOL,
  executorInstructions,
  jsonCorrectionPrompt,
  leadInstructions,
  MANAGE_RUN_DESCRIPTION,
  MANAGE_RUN_TOOL,
  orchestratorInstructions,
  ORCHESTRATOR_REMINDER,
  userInstructions,
  planReceivedMessage,
  PROPOSE_PLAN_DESCRIPTION,
  PROPOSE_PLAN_TOOL,
  PLANNING_GUIDE_DESCRIPTION,
  PLANNING_GUIDE_TOOL,
  planningGuide,
  RUN_STATUS_DESCRIPTION,
  RUN_STATUS_TOOL,
  teamStatusLine,
  WAIT_DELEGATES_DESCRIPTION,
  WAIT_DELEGATES_TOOL,
} from "./prompts";
import { readOnlyModeOf } from "./roles";
import { PlannerGuard, plannerEditsNotice } from "./planner-guard";
import { inLocale, messageIn, UserError } from "./text";

/**
 * A conversation whose composer model works itself, with an advisor or a sidekick, instead of planning for a
 * team: no plan to catch, no reminder, and the helpers it starts are its own.
 */
function advises(metadata: Readonly<Record<string, unknown>> | null | undefined): boolean {
  return patternOf(metadata) !== "delegate";
}

const SUBAGENT_TOOL = /^(invoke_subagent|define_subagent|create_agent|mcp_paseo_create_agent|spawn_agent|agent|task|swarm)$/i;
const PLANNER_WRITE_DENIAL = "You are the planner: you do not modify files. Put this change in the plan instead.";
const PLANNER_SUBAGENT_DENIAL = "You are the planner: do not start subagents yourself. Put the work in propose_plan instead.";
const LEAD_SUBAGENT_DENIAL = "Do not start native subagents or create_agent directly: use the delegate tool so work runs on the configured sidekick model.";

/** The created pattern of a conversation that turned orchestration on only after it started. */
const STARTED_WITHOUT = "none" as const;

/**
 * The way of working a conversation's saved instructions are for: the one it was created with, `STARTED_WITHOUT`
 * when it turned orchestration on only later, undefined when it never switched.
 */
function createdPatternOf(metadata: Readonly<Record<string, unknown>>): ReturnType<typeof patternOf> | typeof STARTED_WITHOUT | undefined {
  const created = metadata[CREATED_PATTERN_KEY];
  return created === STARTED_WITHOUT ? STARTED_WITHOUT : PatternSchema.safeParse(created).data;
}

/** Opens the instructions of a conversation switched to another way of working. */
const SWITCHED_PREFACE =
  "The user switched this conversation to another way of working, or turned the orchestrator on in it. The orchestrator instructions below replace " +
  "any earlier ones in this prompt about planning, delegating or asking an advisor; follow only these.\n\n";

/** How many pages of active agents a switch looks through for the one the composer marked. */
const SWITCH_PAGES = 5;

/** The active agent the composer marked with `nonce`, or null; it was just updated, so it is near the top. */
async function agentMarked(paseo: PaseoApi, nonce: string) {
  let cursor: string | undefined;
  for (let page = 0; page < SWITCH_PAGES; page += 1) {
    const result = await paseo.agents.list({
      scope: "active",
      includeBackground: false,
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    const found = result.entries.find((entry) => entry.agent.metadata?.[SWITCH_KEY] === nonce);
    if (found) return found.agent;
    if (!result.pageInfo.hasMore || !result.pageInfo.nextCursor) return null;
    cursor = result.pageInfo.nextCursor;
  }
  return null;
}

/** Set once the orchestrator reminded a planner of its role, so it never repeats it. */
const REMINDED_KEY = "orchestrator.reminded";
/** Providers whose harness keeps the system instructions the plugin appends: they never need the reminder. */
const KEEPS_SYSTEM_PROMPT = new Set(["claude", "codex"]);

/** A reply that writes a plan in json, as opposed to showing some other json from the code. */
const PLAN_JSON = /"tasks"\s*:/;

/**
 * Makes an agent started from the composer with orchestration turned on the planner of a run: it keeps the
 * model and reasoning picked in the composer, runs read-only with the orchestrator's instructions, and hands its
 * plan over with a tool. The plan becomes a run waiting for approval, shown as a card in the chat.
 */
export function registerComposerPlanner(server: PluginServerContext, engine: Engine): void {
  // Planners whose last json plan was sent back for correction: one correction, then the user decides.
  const corrected = new Set<string>();
  // A planner in a mode that asks nothing (bypass) cannot be refused a write: what its turn changes is put aside.
  const guard = new PlannerGuard();
  const guarded = (metadata: Readonly<Record<string, unknown>> | null | undefined) =>
    metadata?.[WORKER_KEY] === undefined && isDelegatePlanner(metadata);

  server.addHook("agent.turn.before", async ({ agent }) => {
    if (guarded(agent.metadata)) void guard.begin(agent.id, agent.cwd);
  });

  const proposePlan = defineAgentTool({
    name: PROPOSE_PLAN_TOOL,
    title: "Propose the plan",
    description: PROPOSE_PLAN_DESCRIPTION,
    input: PlanSchema,
    async execute(plan, { agent, paseo }) {
      const locale = composerTeamOf(agent.metadata)?.locale ?? "en";
      const run = await inLocale(locale, () => engine.proposePlan(agent.id, plan, paseo));
      const heldByRunId = run.status === "plan_ready" ? engine.activeRunId(agent.id, run.gitDir, run.id)?.slice(0, 8) : undefined;
      return { text: planReceivedMessage(run.tasks.length, run.status === "running", heldByRunId) };
    },
  });

  const delegateTask = defineAgentTool({
    name: DELEGATE_TOOL,
    title: "Delegate to the sidekick",
    description: DELEGATE_DESCRIPTION,
    input: z.object({
      brief: z.string().trim().min(1),
      slot: z.string().trim().min(1).max(40).optional(),
      wait: z.boolean().optional(),
      files: z.array(z.string().trim().min(1)).max(50).optional(),
      worktree: z.boolean().optional(),
    }),
    async execute({ brief, slot, wait, files, worktree }, { agent, paseo, signal }) {
      const locale = composerTeamOf(agent.metadata)?.locale ?? "en";
      try {
        return { text: await engine.delegate(agent.id, brief, paseo, { slot, wait, files, worktree, signal }) };
      } catch (error) {
        return { text: messageIn(locale, error), isError: true };
      }
    },
  });

  const waitDelegates = defineAgentTool({
    name: WAIT_DELEGATES_TOOL,
    title: "Wait for delegated sidekicks",
    description: WAIT_DELEGATES_DESCRIPTION,
    input: z.object({
      slots: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
      block: z.boolean().optional(),
    }),
    async execute({ slots, block }, { agent, paseo, signal }) {
      const locale = composerTeamOf(agent.metadata)?.locale ?? "en";
      try {
        return { text: await engine.waitDelegates(agent.id, paseo, { slots, block, signal }) };
      } catch (error) {
        return { text: messageIn(locale, error), isError: true };
      }
    },
  });

  const cancelDelegate = defineAgentTool({
    name: CANCEL_DELEGATE_TOOL,
    title: "Cancel delegated sidekick",
    description: CANCEL_DELEGATE_DESCRIPTION,
    input: z.object({
      slot: z.string().trim().min(1).max(40).optional(),
    }),
    async execute({ slot }, { agent, paseo }) {
      const locale = composerTeamOf(agent.metadata)?.locale ?? "en";
      try {
        return { text: await engine.cancelDelegates(agent.id, paseo, slot) };
      } catch (error) {
        return { text: messageIn(locale, error), isError: true };
      }
    },
  });

  const runStatus = defineAgentTool({
    name: RUN_STATUS_TOOL,
    title: "Orchestrator run status",
    description: RUN_STATUS_DESCRIPTION,
    input: z.object({
      runId: z.string().trim().min(1).optional(),
    }),
    async execute({ runId }, { agent, paseo }) {
      const locale = composerTeamOf(agent.metadata)?.locale ?? "en";
      try {
        if (!agent.workspaceId) throw new UserError((t) => t.plannerWithoutWorkspace());
        const team = composerTeamOf(agent.metadata);
        const [status, ctx] = await Promise.all([
          engine.plannerRunStatus(agent.id, agent.workspaceId, paseo, runId, locale),
          team ? engine.plannerPromptContext(team).catch(() => null) : Promise.resolve(null),
        ]);
        return { text: ctx ? `${teamStatusLine(ctx)}\n\n${status}` : status };
      } catch (error) {
        return { text: messageIn(locale, error), isError: true };
      }
    },
  });

  // The guide to writing a plan, loaded when a plan is due rather than carried by every turn: a skill for any provider.
  const planningGuideTool = defineAgentTool({
    name: PLANNING_GUIDE_TOOL,
    title: "Planning guide",
    description: PLANNING_GUIDE_DESCRIPTION,
    input: z.object({}),
    async execute(_input, { agent }) {
      const team = composerTeamOf(agent.metadata);
      const ctx = team ? await engine.plannerPromptContext(team).catch(() => null) : null;
      return { text: planningGuide(ctx ? teamStatusLine(ctx) : null) };
    },
  });

  const manageRun = defineAgentTool({
    name: MANAGE_RUN_TOOL,
    title: "Manage orchestrator run",
    description: MANAGE_RUN_DESCRIPTION,
    input: z.object({
      action: z.enum(["cancel", "retry", "cleanup", "pause", "resume", "steer"]),
      runId: z.string().trim().min(1).optional(),
      instruction: z.string().trim().min(1).max(1_000).optional(),
      taskId: z.string().trim().min(1).optional(),
    }),
    async execute({ action, runId, instruction, taskId }, { agent, paseo }) {
      const locale = composerTeamOf(agent.metadata)?.locale ?? "en";
      try {
        if (!agent.workspaceId) throw new UserError((t) => t.plannerWithoutWorkspace());
        return { text: await engine.managePlannerRun(agent.id, agent.workspaceId, action, paseo, runId, { instruction, taskId }) };
      } catch (error) {
        return { text: messageIn(locale, error), isError: true };
      }
    },
  });

  const askAdvisor = defineAgentTool({
    name: ASK_ADVISOR_TOOL,
    title: "Ask the advisor",
    description: ASK_ADVISOR_DESCRIPTION,
    input: z.object({ question: z.string().trim().min(1) }),
    async execute({ question }, { agent, paseo, signal }) {
      const locale = composerTeamOf(agent.metadata)?.locale ?? "en";
      try {
        return { text: await engine.askAdvisor(agent.id, question, paseo, signal) };
      } catch (error) {
        // The executor carries on alone; it reads why in its own language.
        return { text: messageIn(locale, error), isError: true };
      }
    },
  });

  // An implementer of a run asks its planner: the run is the one its worker mark names.
  const askPlanner = defineAgentTool({
    name: ASK_PLANNER_TOOL,
    title: "Ask the planner",
    description: ASK_PLANNER_DESCRIPTION,
    input: z.object({ question: z.string().trim().min(1).max(4_000) }),
    async execute({ question }, { agent, paseo, signal }) {
      const runId = typeof agent.metadata?.[WORKER_KEY] === "string" ? agent.metadata[WORKER_KEY] : "";
      const locale = engine.runLocale(runId);
      try {
        return { text: await inLocale(locale, () => engine.askPlanner(agent.id, runId, question, paseo, signal)) };
      } catch (error) {
        // The implementer decides alone, told why.
        return { text: messageIn(locale, error), isError: true };
      }
    },
  });

  const instructionsForPattern = async (
    team: ComposerTeam,
    pattern: ReturnType<typeof patternOf>,
    ownerConfig: { provider: string; model?: string | null },
  ): Promise<string> => {
    if (pattern === "lead") {
      const [{ sidekick, parallel }, own] = await Promise.all([
        engine.leadPromptContext(team, ownerConfig).catch(() => ({ sidekick: null, parallel: 0 })),
        engine.roleInstructions(team, "lead").catch(() => undefined),
      ]);
      return leadInstructions(sidekick, parallel) + userInstructions(own);
    }
    if (pattern === "advisor") {
      const [advisor, own] = await Promise.all([
        engine.advisorLabel(team).catch(() => null),
        engine.roleInstructions(team, "executor").catch(() => undefined),
      ]);
      return executorInstructions(advisor) + userInstructions(own);
    }
    const planner = await engine.plannerInstructions(team).catch(() => undefined);
    return orchestratorInstructions() + userInstructions(planner);
  };

  server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    const team = composerTeamOf(request.metadata);
    if (!team) return request;
    // The pattern is set for good here, with the instructions and the mode that go with it: the conversation's,
    // else the settings'.
    const pattern = team.workflow.pattern ?? (await engine.defaultPattern().catch(() => "delegate" as const));
    const metadata = { ...request.metadata, [PATTERN_KEY]: pattern };
    if (pattern === "advisor" || pattern === "lead") {
      // The executor or the lead works in a writing mode; a read-only mode (including `previousMode === "plan"`)
      // gives way to the provider's writing mode so it is never stuck read-only.
      const instructions = await instructionsForPattern(team, pattern, {
        provider: request.config.provider,
        model: (request.config as { model?: string | null }).model ?? null,
      });
      const systemPrompt = [request.config.systemPrompt, instructions].filter(Boolean).join("\n\n");
      const modes = (await paseo.providers.listModes(request.config.provider).catch(() => ({ modes: [] }))).modes ?? [];
      const modeId = pickWritingMode(modes, request.config.modeId, team.previousMode) ?? request.config.modeId;
      return { ...request, metadata, config: { ...request.config, modeId, systemPrompt } };
    }
    const modes = (await paseo.providers.listModes(request.config.provider).catch(() => ({ modes: [] }))).modes ?? [];
    // The user's mode when it asks before acting (its writes are refused below, in agent.permission.before), not
    // plan mode imposed on every conversation.
    const modeId =
      plannerModeOf(modes, request.config.provider, request.config.modeId) ??
      (await inLocale(team.locale, () => readOnlyModeOf(paseo, request.config.provider)));
    const instructions = await instructionsForPattern(team, "delegate", {
      provider: request.config.provider,
      model: (request.config as { model?: string | null }).model ?? null,
    });
    const systemPrompt = [request.config.systemPrompt, instructions].filter(Boolean).join("\n\n");
    return { ...request, metadata, config: { ...request.config, modeId, systemPrompt } };
  });

  // The team picked for the conversation implements the plan. An agent the planner starts on its own, as
  // some providers do through Paseo's tools, would work outside the plan and its review: it is stopped.
  // A lead or an executor that ends takes its sidekick(s), advisor, and companion reviewer with it.
  const stopHelpers = async ({ agent }: { agent: { id: string; metadata: Readonly<Record<string, unknown>> } }, { paseo }: { paseo: PaseoApi }) => {
    const ids = new Set(helpersOf(agent.metadata).map((helper) => helper.agentId));
    if (!engine.hasSidekickState(agent.id) && ids.size === 0) return;
    if (engine.hasSidekickState(agent.id)) await engine.cancelDelegates(agent.id, paseo).catch(() => undefined);
    for (const id of ids) {
      await paseo.agents
        .ref(id)
        .archive()
        .catch((error: unknown) => console.error(`Orchestrator: stopping helper ${id} failed`, errorMessage(error)));
    }
  };
  server.addHook("agent.archive.after", stopHelpers);
  server.addHook("agent.close.after", stopHelpers);
  server.addHook("agent.archive.after", async ({ agent }) => guard.forget(agent.id));
  server.addHook("agent.close.after", async ({ agent }) => guard.forget(agent.id));

  server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    // An orchestrated conversation's composer opens its team beside it: it needs the conversation's id.
    if (composerTeamOf(agent.metadata) && agent.metadata[SELF_KEY] !== agent.id) {
      await paseo.agents
        .ref(agent.id)
        .setMetadata({ [SELF_KEY]: agent.id })
        .catch((error: unknown) => console.error("Orchestrator: marking a conversation failed", errorMessage(error)));
    }
    if (!agent.parentAgentId || agent.metadata[WORKER_KEY] !== undefined) return;
    try {
      const parent = paseo.agents.ref(agent.parentAgentId);
      await parent.refresh();
      // Neither a planner nor a lead may spawn unmanaged child agents outside the orchestrator's tools.
      const parentMetadata = parent.current()?.metadata;
      const parentPattern = patternOf(parentMetadata);
      if (!composerTeamOf(parentMetadata) || (parentPattern !== "delegate" && parentPattern !== "lead")) return;
      await paseo.agents.ref(agent.id).archive();
      console.warn(`Orchestrator: stopped agent ${agent.id}, started by ${parentPattern} ${agent.parentAgentId} outside the orchestrator`);
    } catch (error) {
      console.error(`Orchestrator: checking agent ${agent.id} started by a parent failed`, errorMessage(error));
    }
  });

  // A planner never writes, and neither a planner nor a lead spawns unmanaged subagents: Paseo asks the plugin before
  // the user, and those tool requests are refused at once. Commands that only read still reach the user.
  server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
    if (!composerTeamOf(agent.metadata)) return;
    const pattern = patternOf(agent.metadata);
    if (pattern !== "delegate" && pattern !== "lead") return;
    // Paseo's own reading of the request first, then the tool's own name, never its title: a read such as
    // `grep createUser` must not read as a write.
    if (request.kind !== "tool") return;
    const detail = (request as { detail?: { type?: unknown } }).detail?.type;
    const name = request.name.split(/[.:/]|__/).at(-1) ?? "";
    let denial: string | null = null;
    if (detail === "sub_agent" || SUBAGENT_TOOL.test(name)) {
      denial = pattern === "delegate" ? PLANNER_SUBAGENT_DENIAL : LEAD_SUBAGENT_DENIAL;
    } else if (pattern === "delegate" && plannerRefuses(detail, request.name)) {
      denial = PLANNER_WRITE_DENIAL;
    }
    if (!denial) return;
    await paseo.agents
      .ref(agent.id)
      .respondToPermission({ requestId: request.id, response: { behavior: "deny", message: denial } })
      .catch((error: unknown) => console.error("Orchestrator: refusing a disallowed tool failed", errorMessage(error)));
  });

  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    // A run's implementer, and only it, may ask the run's planner.
    if (typeof request.metadata[WORKER_KEY] === "string" && request.labels["orchestrator.role"] === "implementer") {
      return { ...request, tools: [...request.tools, askPlanner] };
    }
    const team = composerTeamOf(request.metadata);
    if (!team) return undefined;
    const pattern = patternOf(request.metadata);
    const tools =
      pattern === "advisor"
        ? [askAdvisor]
        : pattern === "lead"
          ? [delegateTask, waitDelegates, cancelDelegate]
          : [planningGuideTool, proposePlan, runStatus, manageRun];
    // A conversation switched to another way of working: its saved system prompt holds the first one's
    // instructions, so the new ones come with each open and say they replace them.
    const created = createdPatternOf(request.metadata);
    // Paseo lets this hook change only env, tools, MCP servers, instructions and wrap: a conversation opened before it
    // knew its own id gets it through its metadata, written beside the open, never in the hook's answer.
    if (request.metadata[SELF_KEY] !== request.agentId) {
      void paseo.agents
        .ref(request.agentId)
        .setMetadata({ [SELF_KEY]: request.agentId })
        .catch((error: unknown) => console.error("Orchestrator: marking a conversation failed", errorMessage(error)));
    }
    if (!created || created === pattern) return { ...request, tools: [...request.tools, ...tools] };
    const instructions = await instructionsForPattern(team, pattern, { provider: request.provider });
    const appendSystemPrompt = [...(request.appendSystemPrompt ?? []), SWITCHED_PREFACE + instructions];
    return { ...request, tools: [...request.tools, ...tools], appendSystemPrompt };
  });

  // A model of another provider for a started conversation: Paseo keeps its provider, so a new conversation opens
  // beside it in the same workspace, with the same team and way of working, ready for the user's first message.
  server.handle(forkConversation, ({ nonce, provider, model, thinking, locale }, { paseo }) =>
    inLocale(locale, async () => {
      const source = await agentMarked(paseo, nonce);
      if (!source?.workspaceId) throw new UserError((t) => t.switchNotFound());
      await paseo.agents.ref(source.id).setMetadata({ [SWITCH_KEY]: null }).catch(() => undefined);
      const team = composerTeamOf(source.metadata);
      if (!team) throw new UserError((t) => t.switchNotFound());
      const title = source.title ?? "";
      const created = await paseo.workspaces.ref(source.workspaceId).agents.create({
        config: { provider: modelRef(provider, model), ...(thinking ? { thinkingOptionId: thinking } : {}) },
        ...(title ? { title } : {}),
        // The way of working goes along: the new conversation is set up for it when it is created.
        metadata: { [COMPOSER_TEAM_KEY]: { ...team, workflow: { ...team.workflow, pattern: patternOf(source.metadata) } } },
      });
      return { agentId: created.id, title };
    }),
  );

  // A switch to another way of working: the composer marked its agent, which is found by that mark, given its new
  // pattern and reloaded, so it opens again with that pattern's tools and instructions.
  server.handle(switchPattern, ({ nonce, pattern, locale }, { paseo }) =>
    inLocale(locale, async () => {
      const agent = await agentMarked(paseo, nonce);
      if (!agent) throw new UserError((t) => t.switchNotFound());
      const handle = paseo.agents.ref(agent.id);
      // A conversation that never had a way of working was created without the orchestrator's instructions: it is
      // marked so, and gets them with each open from now on, as a switched one does.
      const created =
        createdPatternOf(agent.metadata ?? {}) ?? (agent.metadata?.[PATTERN_KEY] === undefined ? STARTED_WITHOUT : patternOf(agent.metadata));
      await handle.setMetadata({ [PATTERN_KEY]: pattern, [CREATED_PATTERN_KEY]: created, [SWITCH_KEY]: null, [SELF_KEY]: agent.id });
      await handle.reload();
      return { agentId: agent.id };
    }),
  );

  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    const workerRunId = typeof agent.metadata?.[WORKER_KEY] === "string" ? agent.metadata[WORKER_KEY] : null;
    if (workerRunId) {
      if (workerRunId !== "advisor" && workerRunId !== "reviewer" && workerRunId !== "sidekick" && agent.workspaceId) {
        void engine
          .onWorkerTurnAfter(workerRunId, agent.workspaceId, paseo)
          .catch((error: unknown) => console.error("Orchestrator: worker recovery after turn failed", errorMessage(error)));
      }
      return;
    }
    // Whatever the turn's outcome, a planner's edits do not stay in the user's checkout.
    if (guarded(agent.metadata)) {
      const edits = await guard.end(agent.id, agent.cwd).catch((error: unknown) => {
        console.error("Orchestrator: checking a planner's edits failed", errorMessage(error));
        return null;
      });
      if (edits) {
        await paseo.agents
          .ref(agent.id)
          .send(plannerEditsNotice(edits), { activeTurnBehavior: "queue" })
          .catch((error: unknown) => console.error("Orchestrator: telling a planner about its edits failed", errorMessage(error)));
        return;
      }
    }
    const team = composerTeamOf(agent.metadata);
    if (outcome.kind !== "completed" || !team) return;
    // An executor hands no plan over: its turn may only be reviewed, beside the conversation.
    if (patternOf(agent.metadata) === "advisor") {
      const said = await turnOutput(paseo.agents.ref(agent.id), turnId).catch(() => ({ text: "", tools: [] }));
      void engine
        .reviewExecutorTurn(paseo, agent.id, said.text)
        .catch((error: unknown) => console.error("Orchestrator: reviewing an executor's turn failed", errorMessage(error)));
      return;
    }
    // A lead hands no plan over either: nothing to catch or to remind.
    if (advises(agent.metadata)) return;
    const handle = paseo.agents.ref(agent.id);
    const output = await turnOutput(handle, turnId);
    // An empty answer means a newer turn already started: nothing to read, and nothing to send into it.
    if (output.text.trim() === "" && output.tools.length === 0) return;
    // The orchestrator speaks only to an idle conversation: a message sent now would cut the user's new turn off.
    const idle = async () => (await handle.refresh().then(() => handle.current()?.status, () => undefined)) === "idle";
    if (output.tools.some((name) => name.endsWith(PROPOSE_PLAN_TOOL))) {
      corrected.delete(agent.id);
      return;
    }
    // A provider without plugin tools answers with the plan as a json block instead.
    if (jsonCandidates(output.text).length > 0 && PLAN_JSON.test(output.text)) {
      const parsed = parsePlan(output.text);
      if (parsed.ok) {
        const locale = composerTeamOf(agent.metadata)?.locale ?? "en";
        // A plan found in a json block may be a draft the planner was only showing: it waits for the user.
        try {
          await inLocale(locale, () => engine.proposePlan(agent.id, parsed.value, paseo, false));
          corrected.delete(agent.id);
        } catch (error) {
          // Thrown in a hook, nobody would read it: the planner hears why, once, when it is free.
          if (!corrected.has(agent.id) && (await idle())) {
            corrected.add(agent.id);
            await handle.send(jsonCorrectionPrompt(errorMessage(error)));
          }
        }
      } else if (!corrected.has(agent.id) && (await idle())) {
        corrected.add(agent.id);
        await handle.send(jsonCorrectionPrompt(parsed.error));
      }
      return;
    }
    // Some providers drop system instructions: one reminder, the first time a turn ends without a plan.
    // A turn that ends on a question waits for the user, as the instructions ask; a turn that used tools
    // was working on something, and a reminder would only interrupt it.
    if (output.text.trim().endsWith("?") || output.tools.length > 0) return;
    // Claude and Codex keep the instructions given at the start: a reminder would only repeat them in the context.
    if (KEEPS_SYSTEM_PROMPT.has(agent.provider.split("/")[0] ?? "")) return;
    if (agent.metadata[REMINDED_KEY] === true || (await engine.hasPlanFrom(paseo, agent.id, agent.workspaceId))) return;
    if (!(await idle())) return;
    await handle.setMetadata({ [REMINDED_KEY]: true });
    await handle.send(ORCHESTRATOR_REMINDER);
  });
}
