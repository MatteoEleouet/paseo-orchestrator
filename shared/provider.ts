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
 * A delegate planner's mode in the user's checkout. Not plan mode by default: the mode the user picked stays when it
 * asks before acting, since the orchestrator refuses a planner's writes as they are asked; else the provider's
 * asking mode; read-only only when the provider has no asking mode, or when the user picked it. Never Antigravity's
 * `/plan` macro, a mode that approves everything, or one that acts alone.
 */
export function plannerModeOf(modes: readonly ModeInfo[], provider: string | null | undefined, current: string | null | undefined): string | undefined {
  const mode = current ? modes.find((entry) => entry.id === current) : undefined;
  if (mode && !isPromptPlanMode(provider, mode) && (isReadOnlyMode(mode) || asksFirst(mode))) return mode.id;
  return modes.find(asksFirst)?.id ?? pickReadOnlyMode(modes, provider);
}

/**
 * A mode known to ask before every write, so the orchestrator can refuse a planner's: the provider marks it safe,
 * or names it "ask" or "default". A plain writing mode, such as OpenCode's Build, edits without asking: never one.
 */
export function asksFirst(mode: ModeInfo): boolean {
  if (isReadOnlyMode(mode) || isDangerousMode(mode) || actsAlone(mode)) return false;
  return mode.colorTier === "safe" || /\bask\b|always[-_ ]?ask|^default$/i.test(mode.id) || /\bask\b|^default$/i.test(mode.label);
}

/**
 * The mode a worker role (implementer or task reviewer) runs in when none was picked: full access / auto-approve
 * with the fewest permission prompts, since runs execute unattended in isolated worktrees and any reviewer edits
 * are reverted before commit.
 */
export function defaultModeOf(modes: readonly ModeInfo[], _access: Access): string | undefined {
  return fullAccessMode(modes);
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
  return fullAccessMode(modes) ?? pickMode(modes, "write") ?? currentId ?? undefined;
}

const QUOTA_OR_RATE_LIMIT_ERROR = new RegExp(
  [
    "(?:^|[^a-z0-9])rate[-_ ]?limit(?:s|ed|ing|[-_ ]?(?:error|exceeded|reached))?(?:$|[^a-z0-9])",
    "(?:^|[^a-z0-9])too[-_ ]?many[-_ ]?requests(?:$|[^a-z0-9])",
    "(?:^|[^a-z0-9])(?:free[-_ ]?)?usage[-_ ]?limit(?:[-_ ]?(?:error|reached|exceeded))?(?:$|[^a-z0-9])",
    "freeusagelimiterror",
    "(?:^|[^a-z0-9])overloaded[-_ ]?error(?:$|[^a-z0-9])",
    "\\b(?:service|server|model|api)\\s+(?:is\\s+)?overloaded\\b",
    "(?:^|[^a-z0-9])resource[-_ ]?exhausted(?:$|[^a-z0-9])",
    "(?:^|[^a-z0-9])insufficient[-_ ]?quota(?:$|[^a-z0-9])",
    "(?<!\\bdisk[-_ ])\\bquota[-_ ]?(?:exceeded|exhausted|limit|reached|error)(?:$|[^a-z0-9])",
    "\\b(?:exceeded\\s+(?:your\\s+)?(?:current\\s+)?quota|out\\s+of\\s+quota)\\b",
    "(?:http|status|code|error|response|returned|got)[^\\n]{0,16}\\b(?:429|529)\\b|^\\s*(?:429|529)\\b",
    "\\b(?:insufficient|out\\s+of|no)\\s+(?:credits?|balance)\\b",
    "\\bbilling\\s+(?:limit|error|issue|required|disabled|quota|hard[-_ ]?limit)\\b",
    "\\b(?:at|over|no)\\s+capacity\\b|\\b(?:server|service|model|api|provider|system)\\s+capacity\\s+(?:limit|exceeded|exhausted)\\b",
    "\\b(?:quota|credit|budget|token|rate|usage|resource)\\s+exhausted\\b",
  ].join("|"),
  "i",
);

/** Whether a provider error indicates a quota, credit, or rate limit rather than a task/code failure. */
export function isQuotaOrRateLimitError(message: string | null | undefined): boolean {
  if (!message) return false;
  return QUOTA_OR_RATE_LIMIT_ERROR.test(message);
}

/** Whether a model reference or display label denotes a free endpoint (e.g. OpenRouter `:free` or OpenCode `-free`). */
export function isFreeModelRef(id: string, label?: string): boolean {
  if (/(?:[:/-]free\b|\(free\)|\bfree\b)/i.test(id)) return true;
  return label ? /\(free\)|\bfree\b/i.test(label) : false;
}

/** Tools that change files, which a planner is refused whatever its mode. */
const WRITING_TOOL =
  /^(write|edit|multiedit|multi_edit|notebookedit|notebook_edit|str_replace|str_replace_editor|apply_patch|apply_diff|patch|create_file|write_file|edit_file|delete_file)$/i;
/**
 * What a planner may still be asked about, now that it keeps the user's own asking mode instead of plan mode:
 * reading, searching and fetching, and shell commands, which go to the user as in plan mode. Everything else is
 * refused before anyone is asked: writes and any tool Paseo cannot read, an MCP tool included.
 */
const PLANNER_ASKS = new Set(["read", "search", "fetch", "shell", "plan"]);

/** The orchestrator's own tools a planner calls; a provider that asks about every tool must not see them refused. */
const PLANNER_TOOLS = new Set(["propose_plan", "run_status", "manage_run"]);

/**
 * Whether a planner's permission request is refused before anyone is asked. `fullName` is the tool's name as the
 * provider reports it, namespace included (such as `mcp__server__tool`).
 */
export function plannerRefuses(detail: unknown, fullName: string): boolean {
  const name = fullName.split(/[.:/]|__/).at(-1) ?? "";
  if (detail === "edit" || detail === "write" || WRITING_TOOL.test(name)) return true;
  if (PLANNER_TOOLS.has(name.toLowerCase()) && ownNamespace(fullName, name)) return false;
  return typeof detail !== "string" || !PLANNER_ASKS.has(detail);
}

/**
 * Whether a tool named like one of the orchestrator's comes from Paseo or this plugin: its bare name, or a namespace
 * that names Paseo or the orchestrator. Another MCP server's `run_status` is not ours, and is refused.
 */
function ownNamespace(fullName: string, name: string): boolean {
  if (fullName === name) return true;
  const namespace = fullName.slice(0, fullName.length - name.length);
  return /(^|[_.:/-])(paseo|orchestrator)([_.:/-]|$)/i.test(namespace);
}
