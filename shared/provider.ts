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

/** A model as its provider lists it, found by its id or one of its aliases. */
export function findModel<Model extends { id: string; aliases?: readonly string[] }>(
  models: readonly Model[],
  model: string,
): Model | undefined {
  return models.find((entry) => entry.id === model || entry.aliases?.includes(model));
}
