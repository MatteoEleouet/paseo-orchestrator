import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { modeFor, type Access } from "../shared/modes";
import { ROLE_LABELS, ROLES, type NeonSettings, type Profile, type Role, type RoleAssignment } from "../shared/settings";

export type PaseoApi = PluginHandlerContext["paseo"];
export type AgentHandle = Awaited<ReturnType<PaseoApi["agents"]["create"]>>;
export type WorkspaceHandle = Awaited<ReturnType<PaseoApi["workspaces"]["create"]>>;
type TurnResult = Awaited<ReturnType<AgentHandle["waitForFinish"]>>;

export type TurnOutcome = { ok: true; text: string } | { ok: false; error: string };

const ROLE_ACCESS: Record<Role, Access> = { planner: "read", implementer: "write", reviewer: "read" };
const PERMISSION_POLL_MS = 3_000;

/** Picks each role's profile, applying this run's overrides, and refuses a role that cannot run safely. */
export function resolveRoles(settings: NeonSettings, overrides: Partial<RoleAssignment>): Record<Role, Profile> {
  const resolved = {} as Record<Role, Profile>;
  for (const role of ROLES) {
    const profileId = overrides[role] ?? settings.roles[role];
    const profile = settings.profiles.find((candidate) => candidate.id === profileId);
    if (!profile) throw new Error(`${ROLE_LABELS[role]} : le profil « ${profileId} » n'existe pas.`);
    if (ROLE_ACCESS[role] === "read" && !modeFor(profile, "read")) {
      throw new Error(
        `${ROLE_LABELS[role]} : Neon ne connaît pas de mode lecture seule pour ${profile.provider}. Renseigne « readMode » dans le profil « ${profile.label} ».`,
      );
    }
    resolved[role] = profile;
  }
  return resolved;
}

export function agentConfig(profile: Profile, role: Role) {
  return {
    provider: `${profile.provider}/${profile.model}`,
    modeId: modeFor(profile, ROLE_ACCESS[role]),
    thinkingOptionId: profile.thinking,
  };
}

/**
 * Waits for a turn to end. A permission request does not end it: the run reports the wait and keeps
 * waiting until someone answers in Paseo or the deadline passes.
 */
export async function finishTurn(
  agent: AgentHandle,
  start: (timeoutMs: number) => Promise<TurnResult>,
  timeoutMs: number,
  onPermission: (waiting: boolean) => Promise<void>,
  signal: AbortSignal,
): Promise<TurnOutcome> {
  const deadline = Date.now() + timeoutMs;
  let result = await start(timeoutMs);
  let waiting = false;
  while (result.status === "permission" && !signal.aborted && Date.now() < deadline) {
    if (!waiting) {
      waiting = true;
      await onPermission(true);
    }
    await new Promise((resolve) => setTimeout(resolve, PERMISSION_POLL_MS));
    result = await agent.waitForFinish(Math.max(deadline - Date.now(), 1));
  }
  if (waiting) await onPermission(false);
  if (signal.aborted) return { ok: false, error: "Exécution annulée." };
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
