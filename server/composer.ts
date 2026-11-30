import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { errorMessage } from "../shared/format";
import { jsonCandidates } from "../shared/json";
import { parsePlan, PlanSchema } from "../shared/plan";
import { z } from "zod";
import { composerTeamOf, PATTERN_KEY, patternOf } from "../shared/settings";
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
import { inLocale, messageIn } from "./text";

/**
 * A conversation whose composer model works itself, with an advisor or a sidekick, instead of planning for a
 * team: no plan to catch, no reminder, and the helpers it starts are its own.
 */
function advises(metadata: Readonly<Record<string, unknown>> | null | undefined): boolean {
  return patternOf(metadata) !== "delegate";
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
    // The pattern is set for good here, with the instructions and the mode that go with it.
    const metadata = { ...request.metadata, [PATTERN_KEY]: team.workflow.pattern ?? "delegate" };
    if (team.workflow.pattern === "advisor" || team.workflow.pattern === "lead") {
      // The executor or the lead works in the mode the user picked; it only learns about its helper.
      const instructions = team.workflow.pattern === "lead" ? LEAD_INSTRUCTIONS : EXECUTOR_INSTRUCTIONS;
      const systemPrompt = [request.config.systemPrompt, instructions].filter(Boolean).join("\n\n");
      return { ...request, metadata, config: { ...request.config, systemPrompt } };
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

  server.addHook("agent.open.before", async ({ request }) => {
    const team = composerTeamOf(request.metadata);
    if (!team) return undefined;
    const pattern = patternOf(request.metadata);
    const tool = pattern === "advisor" ? askAdvisor : pattern === "lead" ? delegateTask : proposePlan;
    return { ...request, tools: [...request.tools, tool] };
  });

  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    const team = composerTeamOf(agent.metadata);
    // An executor of the advisor pattern hands no plan over: nothing to catch or to remind.
    if (outcome.kind !== "completed" || !team || advises(agent.metadata)) return;
    const handle = paseo.agents.ref(agent.id);
    const output = await turnOutput(handle, turnId);
    if (output.tools.some((name) => name.endsWith(PROPOSE_PLAN_TOOL))) {
      corrected.delete(agent.id);
      return;
    }
    // A provider without plugin tools answers with the plan as a json block instead.
    if (jsonCandidates(output.text).length > 0 && PLAN_JSON.test(output.text)) {
      const parsed = parsePlan(output.text);
      if (parsed.ok) {
        corrected.delete(agent.id);
        const locale = composerTeamOf(agent.metadata)?.locale ?? "en";
        await inLocale(locale, () => engine.proposePlan(agent.id, parsed.value, paseo));
      } else if (!corrected.has(agent.id)) {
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
    await handle.setMetadata({ [REMINDED_KEY]: true });
    await handle.send(ORCHESTRATOR_REMINDER);
  });
}
