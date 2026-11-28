import type { Profile } from "./settings";

/** What a role may do in its working tree. */
export type Access = "read" | "write";

/**
 * Paseo mode ids per provider (Paseo 0.18.1). The planner and the reviewer must run read-only, so a
 * provider missing from READ_MODES needs `readMode` on its profile.
 */
const WRITE_MODES: Record<string, string> = { claude: "auto", opencode: "build", antigravity: "full-access" };
const READ_MODES: Record<string, string> = { claude: "plan", opencode: "plan", antigravity: "plan" };

export function modeFor(profile: Profile, access: Access): string | undefined {
  return access === "read"
    ? (profile.readMode ?? READ_MODES[profile.provider])
    : (profile.writeMode ?? WRITE_MODES[profile.provider]);
}
