import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { errorMessage } from "../shared/format";
import { jsonCandidates } from "../shared/json";
import { parsePlan, PlanSchema } from "../shared/plan";
import { z } from "zod";
import { isReadOnlyMode, pickMode } from "../shared/provider";
import { forkConversation, switchPattern } from "../shared/run";
import { COMPOSER_TEAM_KEY, composerTeamOf, CREATED_PATTERN_KEY, modelRef, PATTERN_KEY, PatternSchema, patternOf, SWITCH_KEY } from "../shared/settings";
import { ADVISOR_KEY, SIDEKICK_KEY, turnOutput, WORKER_KEY, type PaseoApi } from "./agents";
import type { Engine } from "./engine";
import {
  ASK_ADVISOR_DESCRIPTION,
  ASK_ADVISOR_TOOL,
  DELEGATE_DESCRIPTION,
  DELEGATE_TOOL,
  EXECUTOR_INSTRUCTIONS,
  LEAD_INSTRUCTIONS,
  jsonCorrectionPrompt,
  ORCHESTRATOR_INSTRUCTIONS,
  ORCHESTRATOR_REMINDER,
  userInstructions,
  planReceivedMessage,
  PROPOSE_PLAN_DESCRIPTION,
  PROPOSE_PLAN_TOOL,
} from "./prompts";
import { readOnlyModeOf } from "./roles";
import { inLocale, messageIn, UserError } from "./text";

/**
 * A conversation whose composer model works itself, with an advisor or a sidekick, instead of planning for a
 * team: no plan to catch, no reminder, and the helpers it starts are its own.
 */
function advises(metadata: Readonly<Record<string, unknown>> | null | undefined): boolean {
  return patternOf(metadata) !== "delegate";
}

/** Tools that change files, which a planner is refused whatever its mode. */
const WRITING_TOOL =
  /^(write|edit|multiedit|multi_edit|notebookedit|notebook_edit|str_replace|str_replace_editor|apply_patch|apply_diff|patch|create_file|write_file|edit_file|delete_file)$/i;
const PLANNER_WRITE_DENIAL = "You are the planner: you do not modify files. Put this change in the plan instead.";

/** Opens the instructions of a conversation switched to another way of working. */
const SWITCHED_PREFACE =
  "The user switched this conversation to another way of working. The orchestrator instructions below replace " +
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

  const proposePlan = defineAgentTool({
    name: PROPOSE_PLAN_TOOL,
    title: "Propose the plan",
    description: PROPOSE_PLAN_DESCRIPTION,
    input: PlanSchema,
    async execute(plan, { agent, paseo }) {
      const locale = composerTeamOf(agent.metadata)?.locale ?? "en";
      const run = await inLocale(locale, () => engine.proposePlan(agent.id, plan, paseo));
      return { text: planReceivedMessage(run.tasks.length, run.status === "running") };
    },
  });

  const delegateTask = defineAgentTool({
    name: DELEGATE_TOOL,
    title: "Delegate to the sidekick",
    description: DELEGATE_DESCRIPTION,
    input: z.object({ brief: z.string().trim().min(1) }),
    async execute({ brief }, { agent, paseo }) {
      const locale = composerTeamOf(agent.metadata)?.locale ?? "en";
      try {
        return { text: await engine.delegate(agent.id, brief, paseo) };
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

  server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    const team = composerTeamOf(request.metadata);
    if (!team) return request;
    // The pattern is set for good here, with the instructions and the mode that go with it: the conversation's,
    // else the settings'.
    const pattern = team.workflow.pattern ?? (await engine.defaultPattern().catch(() => "delegate" as const));
    const metadata = { ...request.metadata, [PATTERN_KEY]: pattern };
    if (pattern === "advisor" || pattern === "lead") {
      // The executor or the lead works in the mode the user picked; it only learns about its helper. A read-only
      // mode left by the toggle would keep it from working: it gets its previous mode, or a writing one.
      const own = await engine.roleInstructions(team, pattern === "lead" ? "lead" : "executor").catch(() => undefined);
      const instructions = (pattern === "lead" ? LEAD_INSTRUCTIONS : EXECUTOR_INSTRUCTIONS) + userInstructions(own);
      const systemPrompt = [request.config.systemPrompt, instructions].filter(Boolean).join("\n\n");
      const modes = (await paseo.providers.listModes(request.config.provider).catch(() => ({ modes: [] }))).modes ?? [];
      const current = modes.find((mode) => mode.id === request.config.modeId);
      const previous = modes.some((mode) => mode.id === team.previousMode) ? team.previousMode : null;
      const modeId =
        current && isReadOnlyMode(current) ? (previous ?? pickMode(modes, "write") ?? request.config.modeId) : request.config.modeId;
      return { ...request, metadata, config: { ...request.config, modeId, systemPrompt } };
    }
    const modeId = await inLocale(team.locale, () => readOnlyModeOf(paseo, request.config.provider));
    const planner = userInstructions(await engine.plannerInstructions(team).catch(() => undefined));
    const systemPrompt = [request.config.systemPrompt, ORCHESTRATOR_INSTRUCTIONS + planner].filter(Boolean).join("\n\n");
    return { ...request, metadata, config: { ...request.config, modeId, systemPrompt } };
  });

  // The team picked for the conversation implements the plan. An agent the planner starts on its own, as
  // some providers do through Paseo's tools, would work outside the plan and its review: it is stopped.
  // A lead or an executor that ends takes its sidekick or advisor with it: nobody would read their work.
  const stopHelpers = async ({ agent }: { agent: { metadata: Readonly<Record<string, unknown>> } }, { paseo }: { paseo: PaseoApi }) => {
    for (const key of [SIDEKICK_KEY, ADVISOR_KEY]) {
      const helper = agent.metadata[key] as { id?: unknown } | undefined;
      if (typeof helper?.id !== "string") continue;
      await paseo.agents
        .ref(helper.id)
        .archive()
        .catch((error: unknown) => console.error(`Orchestrator: stopping helper ${String(helper.id)} failed`, errorMessage(error)));
    }
  };
  server.addHook("agent.archive.after", stopHelpers);
  server.addHook("agent.close.after", stopHelpers);

  server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    if (!agent.parentAgentId || agent.metadata[WORKER_KEY] !== undefined) return;
    try {
      const parent = paseo.agents.ref(agent.parentAgentId);
      await parent.refresh();
      // An executor of the advisor pattern works on its own and may start helpers; a planner may not.
      const parentMetadata = parent.current()?.metadata;
      if (!composerTeamOf(parentMetadata) || advises(parentMetadata)) return;
      await paseo.agents.ref(agent.id).archive();
      console.warn(`Orchestrator: stopped agent ${agent.id}, started by planner ${agent.parentAgentId} outside the plan`);
    } catch (error) {
      console.error(`Orchestrator: checking agent ${agent.id} started by a planner failed`, errorMessage(error));
    }
  });

  // A planner never writes, whatever mode it ended up in: Paseo asks the plugin before the user, and a request to
  // change files is refused at once. Commands that only read still reach the user.
  server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
    if (!composerTeamOf(agent.metadata) || patternOf(agent.metadata) !== "delegate") return;
    // Paseo's own reading of the request first, then the tool's own name, never its title: a read such as
    // `grep createUser` must not read as a write.
    if (request.kind !== "tool") return;
    const detail = (request as { detail?: { type?: unknown } }).detail?.type;
    const name = request.name.split(/[.:/]|__/).at(-1) ?? "";
    if (detail !== "edit" && detail !== "write" && !WRITING_TOOL.test(name)) return;
    await paseo.agents
      .ref(agent.id)
      .respondToPermission({ requestId: request.id, response: { behavior: "deny", message: PLANNER_WRITE_DENIAL } })
      .catch((error: unknown) => console.error("Orchestrator: refusing a planner's write failed", errorMessage(error)));
  });

  server.addHook("agent.open.before", async ({ request }) => {
    const team = composerTeamOf(request.metadata);
    if (!team) return undefined;
    const pattern = patternOf(request.metadata);
    const tool = pattern === "advisor" ? askAdvisor : pattern === "lead" ? delegateTask : proposePlan;
    // A conversation switched to another way of working: its saved system prompt holds the first one's
    // instructions, so the new ones come with each open and say they replace them.
    const created = PatternSchema.safeParse(request.metadata[CREATED_PATTERN_KEY]).data;
    if (!created || created === pattern) return { ...request, tools: [...request.tools, tool] };
    const role = pattern === "advisor" ? "executor" : pattern === "lead" ? "lead" : "planner";
    const standing = pattern === "advisor" ? EXECUTOR_INSTRUCTIONS : pattern === "lead" ? LEAD_INSTRUCTIONS : ORCHESTRATOR_INSTRUCTIONS;
    const instructions = standing + userInstructions(await engine.roleInstructions(team, role).catch(() => undefined));
    const appendSystemPrompt = [...(request.appendSystemPrompt ?? []), SWITCHED_PREFACE + instructions];
    return { ...request, tools: [...request.tools, tool], appendSystemPrompt };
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
      const created = PatternSchema.safeParse(agent.metadata?.[CREATED_PATTERN_KEY]).data ?? patternOf(agent.metadata);
      await handle.setMetadata({ [PATTERN_KEY]: pattern, [CREATED_PATTERN_KEY]: created, [SWITCH_KEY]: null });
      await handle.reload();
      return { agentId: agent.id };
    }),
  );

  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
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
    if (agent.metadata[REMINDED_KEY] === true || (await engine.hasPlanFrom(paseo, agent.id, agent.workspaceId))) return;
    if (!(await idle())) return;
    await handle.setMetadata({ [REMINDED_KEY]: true });
    await handle.send(ORCHESTRATOR_REMINDER);
  });
}
