import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { errorMessage } from "../shared/format";
import type { Access } from "../shared/provider";
import { modelRef, ROLE_ACCESS, type Profile, type Role } from "../shared/settings";
import type { Message } from "./text";

export type PaseoApi = PluginHandlerContext["paseo"];
export type AgentHandle = Awaited<ReturnType<PaseoApi["agents"]["create"]>>;
export type WorkspaceHandle = Awaited<ReturnType<PaseoApi["workspaces"]["create"]>>;
type TurnResult = Awaited<ReturnType<AgentHandle["waitForFinish"]>>;

export type TurnOutcome = { ok: true; text: string } | { ok: false; error: Message; rawError?: string };

const PERMISSION_POLL_MS = 3_000;

/**
 * Metadata key on the implementers and reviewers the orchestrator creates, holding their run id. It tells
 * them apart from agents a planner would start on its own, which the orchestrator stops.
 */
export const WORKER_KEY = "orchestrator.worker";
/** Set on an executor of the advisor pattern: the id of its advisor, continued from one question to the next. */
export const ADVISOR_KEY = "orchestrator.advisor";
/** Set on a lead of the lead pattern: its sidekick, continued from one brief to the next. */
export const SIDEKICK_KEY = "orchestrator.sidekick";
/** Set on a lead of the lead pattern: map of slot name to its sidekick `{ id, choice }` for parallel briefs. */
export const SIDEKICKS_KEY = "orchestrator.sidekicks";
/** Set on a lead or an executor whose work is reviewed: its reviewer, continued from one review to the next. */
export const COMPANION_REVIEWER_KEY = "orchestrator.reviewer";
/** Set on a reviewed executor: the tree its reviewer last approved, and the fix rounds asked since. */
export const REVIEWED_TREE_KEY = "orchestrator.reviewedTree";
export const REVIEW_ROUNDS_KEY = "orchestrator.reviewRounds";

export interface AgentConfig {
  /** `provider/model`, as Paseo names a model. */
  provider: string;
  modeId: string | undefined;
  thinkingOptionId: string | undefined;
}

/** The agent configuration of a role whose profile `prepareRoles` already checked and froze. */
export function agentConfig(profile: Profile, role: Role): AgentConfig {
  return {
    provider: modelRef(profile.provider, profile.model),
    modeId: ROLE_ACCESS[role] === "read" ? profile.readMode : profile.writeMode,
    thinkingOptionId: profile.thinking,
  };
}

export interface TurnOptions {
  timeoutMs: number;
  signal: AbortSignal;
  /** Read-only roles never need a permission: the orchestrator refuses their requests instead of waiting. */
  access: Access;
  /** Called when a writing role starts and stops waiting on someone's answer in Paseo. */
  onPermission(waiting: boolean): Promise<void>;
}

const READ_ONLY_DENIAL =
  "You are read-only: do not modify anything, and answer directly with what you were asked for.";

/**
 * Waits for a turn to end, or for the run to be cancelled. A permission request does not end a turn:
 * a writing role's run reports the wait until someone answers in Paseo; a read-only role's request
 * is refused, since the planner and the reviewer must not edit anything.
 */
export async function finishTurn(
  agent: AgentHandle,
  start: (timeoutMs: number) => Promise<TurnResult>,
  { timeoutMs, signal, access, onPermission }: TurnOptions,
): Promise<TurnOutcome> {
  const deadline = Date.now() + timeoutMs;
  const cancelled = new Promise<null>((resolve) => {
    if (signal.aborted) resolve(null);
    signal.addEventListener("abort", () => resolve(null), { once: true });
  });
  let waiting = false;
  const setWaiting = async (next: boolean) => {
    if (waiting === next) return;
    waiting = next;
    await onPermission(next);
  };

  if (signal.aborted) return { ok: false, error: (t) => t.runCancelled() };
  let result = await Promise.race([start(timeoutMs), cancelled]);
  while (result?.status === "permission" && Date.now() < deadline) {
    if (access === "read") {
      await denyPendingPermissions(agent);
    } else {
      await setWaiting(true);
      await Promise.race([new Promise((resolve) => setTimeout(resolve, PERMISSION_POLL_MS)), cancelled]);
      // A failed refresh keeps the last known state; the next poll tries again.
      await agent.refresh().catch(() => null);
      if (!agent.pendingPermissions?.length) await setWaiting(false);
    }
    result = await Promise.race([agent.waitForFinish(Math.max(deadline - Date.now(), 1)), cancelled]);
  }
  await setWaiting(false);
  if (!result || signal.aborted) return { ok: false, error: (t) => t.runCancelled() };
  switch (result.status) {
    case "idle":
      return { ok: true, text: result.lastMessage ?? "" };
    case "permission":
    case "timeout":
      return { ok: false, error: (t) => t.timedOut(Math.round(timeoutMs / 60_000)) };
    case "error":
      return { ok: false, rawError: result.error ?? undefined, error: (t) => result.error ?? t.agentFailed() };
  }
}

type TimelineItem = Awaited<ReturnType<AgentHandle["timeline"]["refetch"]>>["entries"][number]["item"];

/** The conversation's opening request, which names a composer run; null when the history does not reach it. */
export async function firstUserMessage(agent: AgentHandle): Promise<string | null> {
  // Only a label: the plan's goal stands in when the history cannot be read.
  const page = await agent.timeline.refetch({ direction: "after", limit: 20 }).catch(() => null);
  const first = page?.entries.find(({ item }) => item.type === "user_message")?.item;
  return first?.type === "user_message" && first.text.trim() !== "" ? first.text.trim() : null;
}

/** What one turn produced: the agent's text after the turn's prompt, and the tools it called. */
export async function turnOutput(agent: AgentHandle, turnId: string | null): Promise<{ text: string; tools: string[] }> {
  const page = await agent.timeline.refetch({ direction: "tail", limit: turnId === null ? 50 : 1, wholeTurns: true });
  // Without a provider turn id, the latest turn is the best guess; with one, a newer turn yields nothing.
  const items: TimelineItem[] = page.entries
    .filter((entry) => turnId === null || entry.turnId === turnId)
    .map(({ item }) => item);
  const lastPrompt = items.map((item) => item.type).lastIndexOf("user_message");
  const output = items.slice(lastPrompt + 1);
  return {
    text: output.flatMap((item) => (item.type === "assistant_message" ? [item.text] : [])).join(""),
    tools: output.flatMap((item) => (item.type === "tool_call" ? [item.name] : [])),
  };
}

/** Refuses a read-only agent's requests; one left pending holds the agent until its turn times out. */
async function denyPendingPermissions(agent: AgentHandle): Promise<void> {
  // A failed refresh keeps the last known requests; the turn loop comes back here on the next pause.
  await agent.refresh().catch(() => null);
  for (const request of agent.pendingPermissions ?? []) {
    await agent
      .respondToPermission({ requestId: request.id, response: { behavior: "deny", message: READ_ONLY_DENIAL } })
      .catch((error: unknown) =>
        console.error(`Orchestrator: denying request ${request.id} of agent ${agent.id} failed`, errorMessage(error)),
      );
  }
}
