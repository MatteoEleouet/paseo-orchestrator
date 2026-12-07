/** What a provider offers a role: its modes and its models. */

/** What a role may do in its working tree. */
export type Access = "read" | "write";

/** A provider mode as Paseo lists it. */
export interface ModeInfo {
  id: string;
  label: string;
  colorTier?: string;
}

export function isReadOnlyMode(mode: ModeInfo): boolean {
  return mode.colorTier === "planning" || mode.id === "plan" || /read[-_ ]?only/i.test(`${mode.id} ${mode.label}`);
}

/**
 * Whether a provider's "plan" mode is a `/plan` prompt macro rather than a real read-only mode.
 * Paseo's Antigravity provider implements `modeId: "plan"` (no `colorTier: "planning"`) by prepending
 * `/plan ` to every turn, which conflicts with the orchestrator's `propose_plan` tool.
 */
export function isPromptPlanMode(provider: string | null | undefined, mode: ModeInfo): boolean {
  return provider === "antigravity" && mode.id === "plan" && mode.colorTier !== "planning";
}

/** Picks a provider's real read-only mode, excluding prompt-injecting `/plan` modes such as Antigravity's. */
export function pickReadOnlyMode(modes: readonly ModeInfo[], provider?: string | null): string | undefined {
  return modes.find((mode) => isReadOnlyMode(mode) && !isPromptPlanMode(provider, mode))?.id;
}

/**
 * A mode that lets the agent act without asking. Providers flag it with the dangerous tier; some, such
 * as Mistral Vibe's "auto-approve", only say it in the name.
 */
export function isDangerousMode(mode: ModeInfo): boolean {
  return mode.colorTier === "dangerous" || /bypass|full[-_ ]?access|auto[-_ ]?approve|yolo/i.test(`${mode.id} ${mode.label}`);
}

/**
 * The order Paseo Agent Team uses for unattended work: a reviewed auto mode first, such as Codex's
 * auto-review or Vibe's smart-approve, and never a mode that approves everything.
 */
const WRITE_PREFERENCES: ((mode: ModeInfo) => boolean)[] = [
  (mode) => mode.id === "auto-review",
  (mode) => mode.id === "auto",
  (mode) => /smart[-_ ]?approve/i.test(`${mode.id} ${mode.label}`),
  (mode) => /\bauto/i.test(`${mode.id} ${mode.label}`) && !isDangerousMode(mode),
  (mode) => !isReadOnlyMode(mode) && !isDangerousMode(mode),
];

/**
 * Picks a role's mode from the modes a provider declares. Read-only roles (planner, reviewer) take
 * the provider's planning mode; writing roles take a reviewed auto mode, otherwise the first mode
 * that is neither read-only nor dangerous. Undefined means the provider offers no fitting mode.
 */
export function pickMode(modes: readonly ModeInfo[], access: Access): string | undefined {
  if (access === "read") return modes.find(isReadOnlyMode)?.id;
  for (const preferred of WRITE_PREFERENCES) {
    const mode = modes.find(preferred);
    if (mode) return mode.id;
  }
  return undefined;
}

/**
 * A role's mode that follows its model: the mode of the role's provider that asks the least. A mode id
 * belongs to one provider; this choice holds when the role moves to another model.
 */
export const FULL_ACCESS = "@full";

/** The mode giving the agent the most freedom: one that approves everything, otherwise the writing mode. */
export function fullAccessMode(modes: readonly ModeInfo[]): string | undefined {
  return modes.find(isDangerousMode)?.id ?? pickMode(modes, "write");
}

/** Auto modes that act on their own judgment: Codex's auto-review, Claude's auto, Vibe's smart-approve. */
export function actsAlone(mode: ModeInfo): boolean {
  return /auto|smart[-_ ]?approve|accept/i.test(`${mode.id} ${mode.label}`);
}

/**
 * For a role that must not write and whose provider has no read-only mode: a mode that asks before every action,
 * so its requests can be refused. Neither one that approves everything nor an auto mode that decides alone.
 * Undefined when the provider has none: the role cannot run there.
 */
export function askingModeOf(modes: readonly ModeInfo[]): string | undefined {
  return modes.find((mode) => !isReadOnlyMode(mode) && !isDangerousMode(mode) && !actsAlone(mode))?.id;
}

/**
 * The mode a role runs in when none was picked: read-only for the planner and the reviewer, and for a role
 * that writes, full access, since a run goes on unattended and a mode that stops to ask would stall it. A
 * reviewer whose provider has no read-only mode runs in full access too: its changes are undone before the merge.
 */
export function defaultModeOf(modes: readonly ModeInfo[], access: Access): string | undefined {
  return access === "read" ? (pickMode(modes, "read") ?? fullAccessMode(modes)) : fullAccessMode(modes);
}

/** The mode a role keeps when it moves to another model: only full access means the same on every provider. */
export function modeForNewModel(mode: string | null | undefined): string | null {
  return mode === FULL_ACCESS ? FULL_ACCESS : null;
}

/** A mode as its provider names it; its id when the provider does not list it. */
export function modeLabel(modes: readonly ModeInfo[], id: string | undefined): string | undefined {
  return id === undefined ? undefined : (modes.find((mode) => mode.id === id)?.label ?? id);
}

/** A model as its provider lists it, found by its id or one of its aliases. */
export function findModel<Model extends { id: string; aliases?: readonly string[] }>(
  models: readonly Model[],
  model: string,
): Model | undefined {
  return models.find((entry) => entry.id === model || entry.aliases?.includes(model));
}

/**
 * Picks a writing mode for an agent or composer: keeps `currentId` when it is not read-only, else restores
 * `previousId` when it is not read-only, else picks the provider's writing/default mode.
 */
export function pickWritingMode(
  modes: readonly ModeInfo[],
  currentId: string | null | undefined,
  previousId: string | null | undefined,
): string | undefined {
  const current = currentId ? modes.find((mode) => mode.id === currentId) : undefined;
  if (current && !isReadOnlyMode(current)) return current.id;
  const previous = previousId ? modes.find((mode) => mode.id === previousId) : undefined;
  if (previous && !isReadOnlyMode(previous)) return previous.id;
  return pickMode(modes, "write") ?? defaultModeOf(modes, "write") ?? currentId ?? undefined;
}

const QUOTA_OR_RATE_LIMIT_ERROR =
  /\b(429|rate[- ]?limit(?:ed)?|too many requests|quota|usage limit|free usage limit|credit(?:s)?|billing|exhausted|overloaded|capacity|limit reached|insufficient_quota|resource_exhausted)\b/i;

/** Whether a provider error indicates a quota, credit, or rate limit rather than a task/code failure. */
export function isQuotaOrRateLimitError(message: string | null | undefined): boolean {
  if (!message) return false;
  return QUOTA_OR_RATE_LIMIT_ERROR.test(message);
}
