import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { Access } from "../shared/modes";
import { ROLE_ACCESS, type Profile, type Role } from "../shared/settings";

export type PaseoApi = PluginHandlerContext["paseo"];
export type AgentHandle = Awaited<ReturnType<PaseoApi["agents"]["create"]>>;
export type WorkspaceHandle = Awaited<ReturnType<PaseoApi["workspaces"]["create"]>>;
type TurnResult = Awaited<ReturnType<AgentHandle["waitForFinish"]>>;

export type TurnOutcome = { ok: true; text: string } | { ok: false; error: string };

const PERMISSION_POLL_MS = 3_000;

/** The agent configuration of a role whose profile `prepareRoles` already checked and froze. */
export function agentConfig(profile: Profile, role: Role) {
  return {
    provider: `${profile.provider}/${profile.model}`,
    modeId: ROLE_ACCESS[role] === "read" ? profile.readMode : profile.writeMode,
    thinkingOptionId: profile.thinking,
  };
}

export interface TurnOptions {
  timeoutMs: number;
  signal: AbortSignal;
  /** Read-only roles never need a permission: Neon refuses their requests instead of waiting. */
  access: Access;
  /** Called when a writing role starts and stops waiting on someone's answer in Paseo. */
  onPermission(waiting: boolean): Promise<void>;
}

const READ_ONLY_DENIAL =
  "Tu es en lecture seule pour Neon : ne modifie rien et réponds directement avec le bloc json demandé.";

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

  let result = await Promise.race([start(timeoutMs), cancelled]);
  while (result?.status === "permission" && Date.now() < deadline) {
    if (access === "read") {
      await denyPendingPermissions(agent);
    } else {
      await setWaiting(true);
      await Promise.race([new Promise((resolve) => setTimeout(resolve, PERMISSION_POLL_MS)), cancelled]);
      await agent.refresh().catch(() => null);
      if (!agent.pendingPermissions?.length) await setWaiting(false);
    }
    result = await Promise.race([agent.waitForFinish(Math.max(deadline - Date.now(), 1)), cancelled]);
  }
  await setWaiting(false);
  if (!result || signal.aborted) return { ok: false, error: "Exécution annulée." };
  switch (result.status) {
    case "idle":
      return { ok: true, text: result.lastMessage ?? "" };
    case "permission":
    case "timeout":
      return { ok: false, error: `délai de ${Math.round(timeoutMs / 60_000)} min dépassé` };
    case "error":
      return { ok: false, error: result.error ?? "l'agent s'est arrêté sur une erreur" };
  }
}

async function denyPendingPermissions(agent: AgentHandle): Promise<void> {
  await agent.refresh().catch(() => null);
  for (const request of agent.pendingPermissions ?? []) {
    await agent
      .respondToPermission({ requestId: request.id, response: { behavior: "deny", message: READ_ONLY_DENIAL } })
      .catch(() => undefined);
  }
}
