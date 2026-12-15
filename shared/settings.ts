import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { stripAccents } from "./format";
import { LocaleSchema } from "./locale";
import type { Access } from "./provider";

export const ROLES = ["planner", "implementer", "reviewer"] as const;
export type Role = (typeof ROLES)[number];

/** The planner and the reviewer never edit files; only the implementer writes. */
export const ROLE_ACCESS: Record<Role, Access> = { planner: "read", implementer: "write", reviewer: "read" };

/**
 * The models a role's menu offers. Only the planner needs a read-only mode, since it works in the user's own
 * checkout. Any provider can review a task: whatever the reviewer changes in the task's worktree is undone
 * before the merge. The plan's and the whole change's reviews always run read-only, on the planner's model
 * when the reviewer's provider has no read-only mode.
 */
export const MENU_ACCESS: Record<Role, Access> = { planner: "write", implementer: "write", reviewer: "write" };


/** A named launch configuration that any role can point to. */
export const ProfileSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  label: z.string().min(1),
  /** Paseo provider id: `claude`, `codex`, `opencode`, `antigravity`… */
  provider: z.string().min(1),
  /** Model id as the provider lists it, for example `opencode/hy4-flash-free`. */
  model: z.string().min(1),
  thinking: z.string().optional(),
  /** Mode for the implementer; picked from the provider's modes when absent. */
  writeMode: z.string().optional(),
  /** Mode for the planner and the reviewer; picked from the provider's modes when absent. */
  readMode: z.string().optional(),
});
export type Profile = z.infer<typeof ProfileSchema>;

/** A role's profile once resolved: a named profile, or a host model whose id is its `provider/model`. */
export const RoleProfileSchema = ProfileSchema.extend({ id: z.string().min(1) });

/**
 * A role left unset: the planner takes the composer's model, and the implementer and the reviewer take the
 * planner's. The plugin never picks a model for anyone.
 */
export const UNSET_ROLE = "";

/**
 * A role points to a profile by its id, or straight to a host model as `provider/model`, the way
 * Paseo names models. Profile ids never hold a slash, so the two never collide.
 */
export function parseModelRef(ref: string): { provider: string; model: string } | null {
  const slash = ref.indexOf("/");
  return slash > 0 && slash < ref.length - 1 ? { provider: ref.slice(0, slash), model: ref.slice(slash + 1) } : null;
}

export function modelRef(provider: string, model: string): string {
  return `${provider}/${model}`;
}

/** The profile a role points to: a named one, or a host model run with its provider's own modes. */
export function resolveProfile(profiles: readonly Profile[], ref: string): Profile | undefined {
  const named = profiles.find((profile) => profile.id === ref);
  if (named) return named;
  const model = parseModelRef(ref);
  return model ? { id: ref, label: model.model, ...model } : undefined;
}

/** Each role's ordered list of fallback profiles or `provider/model` references used on quota/rate limits. */
export const RoleFallbacksSchema = z.object({
  planner: z.array(z.string()).default([]),
  implementer: z.array(z.string()).default([]),
  reviewer: z.array(z.string()).default([]),
});
export type RoleFallbacks = z.infer<typeof RoleFallbacksSchema>;

export const PartialRoleFallbacksSchema = z
  .object({
    planner: z.array(z.string()),
    implementer: z.array(z.string()),
    reviewer: z.array(z.string()),
  })
  .partial();
export type PartialRoleFallbacks = z.infer<typeof PartialRoleFallbacksSchema>;

/** Each role's profile id or `provider/model`. */
export const RoleAssignmentSchema = z.object({
  planner: z.string().default(UNSET_ROLE),
  implementer: z.string().default(UNSET_ROLE),
  reviewer: z.string().default(UNSET_ROLE),
});

/** A value per role, replacing the one of the role's profile; absent keeps the profile's. */
export const PerRoleSchema = z.object({ planner: z.string(), implementer: z.string(), reviewer: z.string() }).partial();

/**
 * One role's choice for a run: a profile id or `provider/model`, a reasoning level that replaces the
 * profile's when set, and for the implementer a mode (null takes the profile's, else a reviewed auto mode).
 */
export const RoleChoiceSchema = z.object({
  profile: z.string(),
  thinking: z.string().nullable().default(null),
  mode: z.string().nullable().default(null),
});
export type RoleChoice = z.infer<typeof RoleChoiceSchema>;

/** At most this many tasks run at once, and this many correction rounds follow a review. */
export const MAX_PARALLEL = 16;
/**
 * `parallel: 0` lets the planner (or the lead) decide how many tasks run at once, from how independent its
 * tasks are; any other value is a ceiling the user sets on top of that choice.
 */
export const AUTO_PARALLEL = 0;
/** Tasks at once when the setting is auto and the planner gave no number: enough for a wide plan, gentle on quotas. */
export const AUTO_PARALLEL_FALLBACK = 4;

/**
 * How many tasks may run at once: the planner's choice when it made one, never above the user's ceiling, and
 * never above the hard maximum.
 */
export function effectiveParallel(setting: number, planned?: number | null): number {
  const ceiling = setting === AUTO_PARALLEL ? MAX_PARALLEL : setting;
  const wanted = planned ?? (setting === AUTO_PARALLEL ? AUTO_PARALLEL_FALLBACK : ceiling);
  return Math.max(1, Math.min(wanted, ceiling, MAX_PARALLEL));
}
export const MAX_FIX_ROUNDS = 10;
export const MAX_TOKEN_BUDGET = 100_000_000;

export const SCOPE_ENFORCEMENTS = ["off", "warn", "block"] as const;
export const ScopeEnforcementSchema = z.enum(SCOPE_ENFORCEMENTS);
export type ScopeEnforcement = z.infer<typeof ScopeEnforcementSchema>;

/** The user's own words for each role, added to what the orchestrator tells it. */
export const RoleInstructionsSchema = z
  .object({
    planner: z.string().max(4_000),
    implementer: z.string().max(4_000),
    reviewer: z.string().max(4_000),
    /** The other ways of working's roles: the chef and its second, the executor and its advisor. */
    lead: z.string().max(4_000),
    sidekick: z.string().max(4_000),
    executor: z.string().max(4_000),
    advisor: z.string().max(4_000),
  })
  .partial();
export type RoleInstructions = z.infer<typeof RoleInstructionsSchema>;

const ParallelSchema = z.number().int().min(AUTO_PARALLEL).max(MAX_PARALLEL);
const FixRoundsSchema = z.number().int().min(0).max(MAX_FIX_ROUNDS);
const TokenBudgetSchema = z.number().int().min(0).max(MAX_TOKEN_BUDGET);

/**
 * What a finished run does with its integration branch: nothing until the user picks on the run card, open a
 * pull request, or merge it into the branch the run started from.
 */
export const DELIVERIES = ["manual", "draft_pull_request", "pull_request", "merge"] as const;
export const DeliverySchema = z.enum(DELIVERIES);
export type Delivery = z.infer<typeof DeliverySchema>;

/**
 * How a request is carried out. `delegate`: the composer's model plans, a team implements and reviews.
 * `advisor`: the composer's model does the request itself and asks a stronger advisor model when it needs to.
 */
export const PATTERNS = ["delegate", "advisor", "lead"] as const;
export const PatternSchema = z.enum(PATTERNS);
export type Pattern = z.infer<typeof PatternSchema>;

/** The options of a run's steps, beside the model of each role. None adds an agent. */
export const WorkflowSchema = z.object({
  pattern: PatternSchema,
  /** A plan the composer's planner proposes starts at once, without waiting for approval. */
  autoStart: z.boolean(),
  parallel: ParallelSchema,
  fixRounds: FixRoundsSchema,
  freshReviewer: z.boolean(),
  delivery: DeliverySchema,
  /** Each task is reviewed before it merges. Off, a task merges once it changed something, unreviewed. */
  review: z.boolean(),
  /** A reviewer checks the plan before any code, and the planner corrects it once if asked. More tokens. */
  planReview: z.boolean(),
  /** A reviewer judges the whole change once every task merged, before delivery. More tokens. */
  finalReview: z.boolean(),
  /** A task still refused after its fixes goes to the planner's model, once, instead of failing. Tokens only then. */
  escalate: z.boolean(),
  /** Who reviews each task: a reviewer of its own, or the planner in its conversation (its cache, its intent). */
  reviewBy: z.enum(["reviewer", "planner"]),
  /**
   * The other ways of working, reviewed too: each task the second finishes, or each turn of the executor that
   * changed files, is read by a reviewer before the chef or the user goes on. More tokens.
   */
  companionReview: z.boolean(),
  /** Spawn worker agents and ephemeral task worktrees in background mode so they do not clutter tabs/lists. */
  backgroundWorkers: z.boolean(),
  /** Execute each task's `task.verify` command deterministically in its worktree before LLM review. */
  runVerifyCommand: z.boolean(),
  /** Optional command run on the integration branch after all tasks merge (e.g. typecheck or test suite). */
  integrationVerifyCommand: z.string().max(1_000),
  /** How modified files outside `task.files` or inside `plan.outOfScope` are handled before review. */
  scopeEnforcement: ScopeEnforcementSchema,
  /** Per-task token ceiling (prompt + output); 0 means unlimited. */
  maxTaskTokens: TokenBudgetSchema,
  /** Per-run token ceiling across all tasks and reviews (prompt + output); 0 means unlimited. */
  maxRunTokens: TokenBudgetSchema,
  instructions: RoleInstructionsSchema,
  fallbacks: RoleFallbacksSchema,
});
export type Workflow = z.infer<typeof WorkflowSchema>;
export const WorkflowOverridesSchema = WorkflowSchema.partial().extend({
  fallbacks: PartialRoleFallbacksSchema.optional(),
});
export type WorkflowOverrides = z.infer<typeof WorkflowOverridesSchema>;

/** The workflow of the settings, with a conversation's own options on top. */
export function workflowOf(settings: OrchestratorSettings, overrides: WorkflowOverrides = {}): Workflow {
  const {
    pattern,
    autoStart,
    parallel,
    fixRounds,
    freshReviewer,
    delivery,
    review,
    reviewBy,
    planReview,
    finalReview,
    escalate,
    companionReview,
    backgroundWorkers,
    runVerifyCommand,
    integrationVerifyCommand,
    scopeEnforcement,
    maxTaskTokens,
    maxRunTokens,
    instructions,
    fallbacks,
  } = settings;
  // Instructions and fallbacks merge per role: a conversation setting one role keeps the settings' for the others.
  return {
    pattern,
    autoStart,
    parallel,
    fixRounds,
    freshReviewer,
    delivery,
    review,
    planReview,
    finalReview,
    escalate,
    reviewBy,
    companionReview,
    backgroundWorkers,
    runVerifyCommand,
    integrationVerifyCommand,
    scopeEnforcement,
    maxTaskTokens,
    maxRunTokens,
    ...overrides,
    instructions: { ...instructions, ...overrides.instructions },
    fallbacks: {
      planner: overrides.fallbacks?.planner ?? fallbacks.planner,
      implementer: overrides.fallbacks?.implementer ?? fallbacks.implementer,
      reviewer: overrides.fallbacks?.reviewer ?? fallbacks.reviewer,
    },
  };
}

/**
 * A named workflow: the models of the roles and the options of the steps, applied to a conversation in one
 * pick. A role or an option it leaves out follows the settings, as the default workflow does for all of them.
 */
export const WorkflowPresetSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  label: z.string().trim().min(1).max(60),
  /** The planner's model and reasoning, set on the composer; null keeps the composer's own. */
  planner: RoleChoiceSchema.nullable().default(null),
  implementer: RoleChoiceSchema.nullable().default(null),
  reviewer: RoleChoiceSchema.nullable().default(null),
  /** The advisor's model, for the advisor pattern. */
  advisor: RoleChoiceSchema.nullable().default(null),
  /** The sidekick's model, for the lead pattern. */
  sidekick: RoleChoiceSchema.nullable().default(null),
  workflow: WorkflowOverridesSchema.default({}),
});
export type WorkflowPreset = z.infer<typeof WorkflowPresetSchema>;

/** Plan and delegate: a JSON plan, the team implements in parallel, each task reviewed. */
export const DEFAULT_WORKFLOW_ID = "plan-and-delegate";
export const DEFAULT_WORKFLOW: WorkflowPreset = {
  id: DEFAULT_WORKFLOW_ID,
  label: "",
  planner: null,
  implementer: null,
  reviewer: null,
  advisor: null,
  sidekick: null,
  workflow: { pattern: "delegate" },
};

/** The planner a composer runs, as a workflow records it. */
export interface ComposerPlanner {
  provider: string | null;
  model: string | null;
  thinking: string | null;
}

/** The conversation's team once a workflow is picked: its roles and options, the rest of the team kept. */
export function applyPreset(team: ComposerTeam, preset: WorkflowPreset): ComposerTeam {
  // An advisor already picked stays when the workflow names none: the advisor workflow is shipped without one.
  const advisor = preset.advisor ?? team.advisor;
  const sidekick = preset.sidekick ?? team.sidekick;
  return { ...team, implementer: preset.implementer, reviewer: preset.reviewer, advisor, sidekick, workflow: { ...preset.workflow }, preset: preset.id };
}

/** What the dialog holds now, saved under a name: the composer's planner, the roles and the options set. */
export function presetFrom(team: ComposerTeam, planner: ComposerPlanner, id: string, label: string): WorkflowPreset {
  const plannerChoice =
    planner.provider && planner.model
      ? { profile: modelRef(planner.provider, planner.model), thinking: planner.thinking, mode: null }
      : null;
  return {
    id,
    label,
    planner: plannerChoice,
    implementer: team.implementer,
    reviewer: team.reviewer,
    advisor: team.advisor,
    sidekick: team.sidekick,
    workflow: { ...team.workflow },
  };
}

/**
 * Whether the conversation still holds what a workflow sets, so the dialog can say it was changed since. A
 * workflow that names no planner leaves the composer's model free.
 */
export function holdsPreset(
  preset: WorkflowPreset,
  team: ComposerTeam,
  planner: ComposerPlanner | null,
  defaults?: Workflow,
): boolean {
  const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
  if (!same(preset.implementer, team.implementer) || !same(preset.reviewer, team.reviewer)) return false;
  if (preset.advisor && !same(preset.advisor, team.advisor)) return false;
  if (preset.sidekick && !same(preset.sidekick, team.sidekick)) return false;
  // What each option ends up being, when the defaults are known: an option set to its default value, or switched
  // off and on again, is not a change.
  const effective = (workflow: WorkflowOverrides) =>
    defaults
      ? {
          ...defaults,
          ...workflow,
          instructions: Object.fromEntries(
            Object.entries({ ...defaults.instructions, ...workflow.instructions }).filter(([, text]) => text),
          ),
          fallbacks: {
            planner: workflow.fallbacks?.planner ?? defaults.fallbacks.planner,
            implementer: workflow.fallbacks?.implementer ?? defaults.fallbacks.implementer,
            reviewer: workflow.fallbacks?.reviewer ?? defaults.fallbacks.reviewer,
          },
        }
      : workflow;
  if (!same(effective(preset.workflow), effective(team.workflow))) return false;
  // Null: a running agent, whose model a workflow does not change.
  if (!preset.planner || !planner) return true;
  const ref = planner.provider && planner.model ? modelRef(planner.provider, planner.model) : null;
  return ref === preset.planner.profile && (preset.planner.thinking === null || preset.planner.thinking === planner.thinking);
}

/** A value with its object keys in order, so two equal values serialise the same. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value ?? null;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, sorted(entry)]),
  );
}

/** Two workflow names people would read as the same. */
export function sameLabel(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}

/**
 * Executor and advisor: the composer's model does the whole request, and asks a stronger model when it is stuck
 * or before a hard choice. The advisor is picked in the dialog.
 */
export const ADVISOR_WORKFLOW: WorkflowPreset = { ...DEFAULT_WORKFLOW, id: "advisor", workflow: { pattern: "advisor" } };

/**
 * Lead and sidekick, after Devin Fusion: the composer's model leads the conversation, plans and reviews, and
 * hands bounded tasks to a cheaper sidekick that works beside it, each with its own context.
 */
export const LEAD_WORKFLOW: WorkflowPreset = { ...DEFAULT_WORKFLOW, id: "lead", workflow: { pattern: "lead" } };

/** The workflows every user has, before the ones they saved; their names come from the app's language. */
export const BUILT_IN_WORKFLOWS: readonly WorkflowPreset[] = [DEFAULT_WORKFLOW, ADVISOR_WORKFLOW, LEAD_WORKFLOW];

/** A preset id from a name people typed, unique among the ones taken. */
export function presetIdFor(label: string, taken: ReadonlySet<string>): string {
  const base =
    stripAccents(label)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "workflow";
  let id = base;
  const reserved = (candidate: string) => taken.has(candidate) || BUILT_IN_WORKFLOWS.some((preset) => preset.id === candidate);
  for (let count = 2; reserved(id); count += 1) id = `${base}-${count}`;
  return id;
}

/**
 * Agent metadata key the composer's orchestration controls write. The agent it sits on becomes the planner:
 * its own model and reasoning are the ones picked in the composer, the team below does the work.
 */
export const COMPOSER_TEAM_KEY = "orchestrator.team";

export const ComposerTeamSchema = z.object({
  /** Null follows the team of the repository (`.agents/orchestrator.json`) or of the plugin settings. */
  implementer: RoleChoiceSchema.nullable().default(null),
  reviewer: RoleChoiceSchema.nullable().default(null),
  /** The advisor's model, when this conversation runs the advisor pattern. */
  advisor: RoleChoiceSchema.nullable().catch(null).default(null),
  /** The sidekick's model, when this conversation runs the lead pattern. */
  sidekick: RoleChoiceSchema.nullable().catch(null).default(null),
  /**
   * The workflow options this conversation sets; an absent one follows the repository or the plugin settings.
   * Unreadable options fall back to those, rather than turn the whole orchestration off.
   */
  workflow: WorkflowOverridesSchema.catch({}).default({}),
  /** The named workflow last picked for this conversation; its values may have been changed since. */
  preset: z.string().nullable().catch(null).default(null),
  /** The composer's mode before orchestration made it read-only, given back when it is turned off. */
  previousMode: z.string().nullable().default(null),
  /** The app's language when orchestration was turned on; the run speaks it. */
  locale: LocaleSchema.default("en"),
});
export type ComposerTeam = z.infer<typeof ComposerTeamSchema>;

/**
 * Agent metadata key holding the pattern an orchestrating agent works in. Set when it is created; only a switch,
 * which reloads the conversation with the new pattern's instructions and tools, changes it.
 */
export const PATTERN_KEY = "orchestrator.pattern";
/** The pattern the agent was created with, whose instructions its saved system prompt holds. Set on a switch. */
export const CREATED_PATTERN_KEY = "orchestrator.createdPattern";
/** The mark the composer puts on its agent so the daemon finds it for a switch. */
export const SWITCH_KEY = "orchestrator.switch";
/** Set on an orchestrated conversation: its own agent id, which its composer does not otherwise know. */
export const SELF_KEY = "orchestrator.self";
/** Set on an executor of the advisor pattern: the id of its advisor, continued from one question to the next. */
export const ADVISOR_KEY = "orchestrator.advisor";
/** Set on a lead of the lead pattern: its sidekick, continued from one brief to the next. */
export const SIDEKICK_KEY = "orchestrator.sidekick";
/** Set on a lead of the lead pattern: map of slot name to its sidekick `{ id, choice }` for parallel briefs. */
export const SIDEKICKS_KEY = "orchestrator.sidekicks";
/** Set on a lead or an executor whose work is reviewed: its reviewer, continued from one review to the next. */
export const COMPANION_REVIEWER_KEY = "orchestrator.reviewer";

/** One helper of a lead or an executor, as its metadata names it. */
export interface Helper {
  agentId: string;
  kind: "sidekick" | "advisor" | "reviewer";
  /** The sidekick slot it works in; absent for the default sidekick and the other helpers. */
  slot?: string;
}

/** The helpers a lead or an executor keeps in its metadata: its sidekick slots, its sidekick, advisor and reviewer. */
export function helpersOf(metadata: Readonly<Record<string, unknown>>): Helper[] {
  const idOf = (value: unknown) => {
    const id = typeof value === "object" && value !== null ? (value as { id?: unknown }).id : undefined;
    return typeof id === "string" ? id : null;
  };
  const found: Helper[] = [];
  const add = (helper: Helper) => {
    if (!found.some((entry) => entry.agentId === helper.agentId)) found.push(helper);
  };
  const slots = metadata[SIDEKICKS_KEY];
  if (typeof slots === "object" && slots !== null) {
    for (const [slot, entry] of Object.entries(slots)) {
      const id = idOf(entry);
      if (id) add({ agentId: id, kind: "sidekick", slot });
    }
  }
  const sidekick = idOf(metadata[SIDEKICK_KEY]);
  if (sidekick) add({ agentId: sidekick, kind: "sidekick" });
  const advisor = idOf(metadata[ADVISOR_KEY]);
  if (advisor) add({ agentId: advisor, kind: "advisor" });
  const reviewer = idOf(metadata[COMPANION_REVIEWER_KEY]);
  if (reviewer) add({ agentId: reviewer, kind: "reviewer" });
  return found;
}

/** A conversation that plans for a team: orchestrated, in the delegate way of working. */
export function isDelegatePlanner(metadata: Readonly<Record<string, unknown>> | null | undefined): boolean {
  return composerTeamOf(metadata) !== null && patternOf(metadata) === "delegate";
}

/** The pattern an orchestrating agent works in: the one it was created with, else the one its team picks now. */
export function patternOf(metadata: Readonly<Record<string, unknown>> | null | undefined): Pattern {
  const fixed = PatternSchema.safeParse(metadata?.[PATTERN_KEY]).data;
  return fixed ?? composerTeamOf(metadata)?.workflow.pattern ?? "delegate";
}

/** The composer team an agent's metadata holds, or null for an agent that does not orchestrate. */
export function composerTeamOf(metadata: Readonly<Record<string, unknown>> | null | undefined): ComposerTeam | null {
  return ComposerTeamSchema.safeParse(metadata?.[COMPOSER_TEAM_KEY]).data ?? null;
}

const TimeoutsSchema = z.object({
  plan: z.number().int().min(1).max(120).default(15),
  implement: z.number().int().min(1).max(240).default(30),
  review: z.number().int().min(1).max(120).default(15),
});

/** The profiles the plugin shipped before version 3, kept for settings saved then. */
export const LEGACY_PROFILES: Profile[] = [
  { id: "neon", label: "Gemini 4 Neon", provider: "antigravity", model: "gemini-4-neon", thinking: "high" },
  { id: "hy4", label: "Hy4 Flash (free)", provider: "opencode", model: "opencode/hy4-flash-free" },
  {
    id: "deepseek-flash",
    label: "DeepSeek v4.1 Flash (free)",
    provider: "opencode",
    model: "opencode/deepseek-v4.1-flash-free",
  },
  {
    id: "muse",
    label: "Muse Spark 1.3 (OpenCode Go)",
    provider: "opencode",
    model: "opencode-go/muse-spark-1.3-contributor",
  },
  { id: "sonnet", label: "Claude Sonnet 5.5", provider: "claude", model: "claude-sonnet-5-5" },
  { id: "opus", label: "Claude Opus 5.5", provider: "claude", model: "claude-opus-5-5" },
  { id: "mistral-large", label: "Mistral Large 4 (Vibe)", provider: "mistral-vibe", model: "mistral-large-4-0" },
  { id: "glm", label: "GLM 5.3 (Vibe)", provider: "mistral-vibe", model: "zai-glm-5-3" },
  { id: "deepseek-vibe", label: "DeepSeek V4.1 Flash (Vibe)", provider: "mistral-vibe", model: "deepseek-v4-1-flash-1017" },
];

/** Profiles version 2 added to the defaults, which settings saved by version 1 do not list yet. */
const PROFILES_SINCE_V2 = ["mistral-large", "glm", "deepseek-vibe"];

/**
 * Brings settings saved by an older version up to date; a profile the user deleted stays deleted. Before
 * version 3 the plugin shipped profiles and a team of its own: settings saved then keep them, as their user
 * saw them, while new installs start with none.
 */
export function migrateSettings(values: unknown, fromVersion: number): unknown {
  if (fromVersion >= 9 || typeof values !== "object" || values === null) return values;
  const stored = { ...(values as Record<string, unknown> & { profiles?: unknown; roles?: unknown }) };
  // Version 4 works like Devin Fusion by default: the lead and its sidekick, a plan that starts without approval, the
  // planner that reviews and takes over a stuck task. Settings left on the old defaults move to the new ones.
  // Version 5: a saved workflow names its way of working; one saved before had the only one there was then.
  // Version 6: restore economical defaults so strong/expensive models are not burned as lead/reviewer/escalator.
  // Version 7: the planner decides how many tasks run at once; settings left on the old default 3 move to auto.
  if (fromVersion < 5 && Array.isArray(stored.workflows)) {
    stored.workflows = stored.workflows.map((entry: unknown) => {
      if (typeof entry !== "object" || entry === null) return entry;
      const preset = entry as { workflow?: Record<string, unknown> };
      const workflow = typeof preset.workflow === "object" && preset.workflow !== null ? preset.workflow : {};
      return workflow.pattern ? entry : { ...preset, workflow: { ...workflow, pattern: "delegate" } };
    });
  }
  if (fromVersion < 4) {
    if (stored.pattern === "delegate") stored.pattern = "lead";
    if (stored.autoStart === false) stored.autoStart = true;
    if (stored.escalate === false) stored.escalate = true;
    if (stored.reviewBy === "reviewer") stored.reviewBy = "planner";
  }
  if (fromVersion < 3) {
    if (!Array.isArray(stored.profiles)) stored.profiles = LEGACY_PROFILES;
    else if (fromVersion < 2) {
      const ids = new Set(stored.profiles.map((profile: { id?: unknown }) => profile?.id));
      const added = LEGACY_PROFILES.filter((profile) => PROFILES_SINCE_V2.includes(profile.id) && !ids.has(profile.id));
      stored.profiles = [...stored.profiles, ...added];
    }
    const roles = typeof stored.roles === "object" && stored.roles !== null ? stored.roles : {};
    stored.roles = { planner: "neon", implementer: "hy4", reviewer: "hy4", ...roles };
  }
  if (fromVersion < 6) {
    if (stored.pattern === "lead") stored.pattern = "delegate";
    if (stored.escalate === true) stored.escalate = false;
    if (stored.reviewBy === "planner") stored.reviewBy = "reviewer";
  }
  if (fromVersion < 7 && (stored.parallel === 3 || stored.parallel === undefined)) stored.parallel = AUTO_PARALLEL;
  // Version 8: the reviewer decides; fix rounds become a ceiling. Settings left on the old default of 2 move to 5.
  if (fromVersion < 8 && stored.fixRounds === 2) stored.fixRounds = 5;
  // A fresh reviewer each round is no longer offered: the same one goes on, cheaper through its cache.
  if (fromVersion < 8) stored.freshReviewer = false;
  // Version 9: the team's agents show in the sidebar by default, so you can follow them; the old default hid them.
  if (fromVersion < 9 && stored.backgroundWorkers === true) stored.backgroundWorkers = false;
  return stored;
}

export const orchestratorSettings = defineSettings({
  id: "orchestrator",
  scope: "host",
  version: 9,
  migrate: migrateSettings,
  schema: z.object({
    /** The user's own shortcuts to models; every model of the host can be picked without one. */
    profiles: z.array(ProfileSchema).default([]),
    roles: RoleAssignmentSchema.prefault({}),
    fallbacks: RoleFallbacksSchema.prefault({}),
    thinking: PerRoleSchema.prefault({}),
    /** The implementer's mode; the other roles always run read-only. */
    modes: PerRoleSchema.prefault({}),
    /** Tasks implemented at the same time, each in its own worktree: 0 lets the planner decide, else a ceiling. */
    parallel: ParallelSchema.default(AUTO_PARALLEL),
    /**
     * The ceiling on correction rounds after a review asks for changes. The reviewer decides when a task is done:
     * rounds that go in circles or repeat a failure stop well before it.
     */
    fixRounds: FixRoundsSchema.default(5),
    /**
     * A new reviewer for each review round. By default the first one goes on: it remembers its findings and
     * the provider reuses the conversation it has already read (prompt cache).
     */
    freshReviewer: z.boolean().default(false),
    /** A plan proposed from the composer starts without waiting for approval. */
    autoStart: z.boolean().default(true),
    /** What a run that finished with every task merged does with its integration branch. */
    delivery: DeliverySchema.default("manual"),
    /** Plan and delegate by default: the strong model plans once, a parallel team implements and reviews. */
    pattern: PatternSchema.default("delegate"),
    /** Words the user adds to each role's instructions, in every conversation unless one sets its own. */
    instructions: RoleInstructionsSchema.default({}),
    review: z.boolean().default(true),
    planReview: z.boolean().default(false),
    finalReview: z.boolean().default(false),
    escalate: z.boolean().default(false),
    companionReview: z.boolean().default(false),
    /** Hide spawned worker agents and task worktrees from tabs and the sidebar; off by default, so you can follow them. */
    backgroundWorkers: z.boolean().default(false),
    /** Opt-in deterministic execution of `task.verify` in each task worktree before LLM review. */
    runVerifyCommand: z.boolean().default(false),
    /** Opt-in post-merge command executed on the integration branch before final review or delivery. */
    integrationVerifyCommand: z.string().max(1_000).default(""),
    /** Enforce task.files and plan.outOfScope boundaries on staged git diffs before review. */
    scopeEnforcement: ScopeEnforcementSchema.default("warn"),
    /** Optional per-task token ceiling (prompt + output); 0 disables the cap. */
    maxTaskTokens: TokenBudgetSchema.default(0),
    /** Optional per-run token ceiling (prompt + output); 0 disables the cap. */
    maxRunTokens: TokenBudgetSchema.default(0),
    /** Dedicated reviewer by default, so task reviews do not burn the planner's strong model. */
    reviewBy: z.enum(["reviewer", "planner"]).default("reviewer"),
    /**
     * Workflows the user saved under a name, offered in the composer's Workflow dialog. One a later version can
     * no longer read is dropped, rather than make every setting unreadable.
     */
    workflows: z
      .array(z.unknown())
      .default([])
      .transform((entries) => entries.flatMap((entry) => WorkflowPresetSchema.safeParse(entry).data ?? [])),
    timeoutMinutes: TimeoutsSchema.prefault({}),
  }),
});
export type OrchestratorSettings = z.infer<typeof orchestratorSettings.schema>;

/** Where a repository commits its own team, relative to the repository root. */
export const REPO_CONFIG_PATH = ".agents/orchestrator.json";

/** A repository's team: every field is optional and wins over the host settings. */
export const RepoConfigSchema = z.object({
  profiles: z.array(ProfileSchema).default([]),
  // Its own shape, without the host's defaults: zod would fill every role a file leaves out.
  roles: PerRoleSchema.default({}),
  fallbacks: PartialRoleFallbacksSchema.default({}),
  thinking: PerRoleSchema.default({}),
  modes: PerRoleSchema.default({}),
  parallel: ParallelSchema.optional(),
  fixRounds: FixRoundsSchema.optional(),
  freshReviewer: z.boolean().optional(),
  review: z.boolean().optional(),
  instructions: RoleInstructionsSchema.optional(),
  planReview: z.boolean().optional(),
  finalReview: z.boolean().optional(),
  escalate: z.boolean().optional(),
  reviewBy: z.enum(["reviewer", "planner"]).optional(),
  companionReview: z.boolean().optional(),
  scopeEnforcement: ScopeEnforcementSchema.optional(),
  // No `autoStart`, `delivery`, `backgroundWorkers`, `runVerifyCommand`, `integrationVerifyCommand`, `maxTaskTokens`,
  // or `maxRunTokens`: approval gates, delivery targets, worker visibility, shell verification commands, and token
  // budgets are strictly the user's own host choices so an untrusted repository someone cloned cannot enable
  // unreviewed shell execution, disable cost ceilings, or alter UX.
  timeoutMinutes: TimeoutsSchema.partial().optional(),
});
export type RepoConfig = z.infer<typeof RepoConfigSchema>;

/**
 * A per-role value with the repository's on top. A host value was picked for the host's profile, so a
 * repository that swaps the role's profile drops it.
 */
function perRole(repo: RepoConfig, host: z.infer<typeof PerRoleSchema>, own: z.infer<typeof PerRoleSchema>) {
  return Object.fromEntries(
    ROLES.flatMap((role) => {
      const value = own[role] ?? (repo.roles[role] ? undefined : host[role]);
      return value ? [[role, value]] : [];
    }),
  );
}

/** Host settings with the repository's team on top; a repository profile replaces a host profile of the same id. */
export function withRepoConfig(host: OrchestratorSettings, repo: RepoConfig): OrchestratorSettings {
  const repoIds = new Set(repo.profiles.map((profile) => profile.id));
  return {
    profiles: [...host.profiles.filter((profile) => !repoIds.has(profile.id)), ...repo.profiles],
    roles: { ...host.roles, ...repo.roles },
    fallbacks: {
      planner: repo.fallbacks.planner ?? host.fallbacks.planner,
      implementer: repo.fallbacks.implementer ?? host.fallbacks.implementer,
      reviewer: repo.fallbacks.reviewer ?? host.fallbacks.reviewer,
    },
    thinking: perRole(repo, host.thinking, repo.thinking),
    modes: perRole(repo, host.modes, repo.modes),
    parallel: repo.parallel ?? host.parallel,
    fixRounds: repo.fixRounds ?? host.fixRounds,
    freshReviewer: repo.freshReviewer ?? host.freshReviewer,
    // A repository can ask for reviews, never skip them: one someone cloned must not merge unreviewed code.
    review: repo.review === true || host.review,
    planReview: repo.planReview === true || host.planReview,
    finalReview: repo.finalReview === true || host.finalReview,
    companionReview: repo.companionReview === true || host.companionReview,
    backgroundWorkers: host.backgroundWorkers,
    runVerifyCommand: host.runVerifyCommand,
    integrationVerifyCommand: host.integrationVerifyCommand,
    // A repository can tighten scope checks (`off` < `warn` < `block`), never weaken the host's setting.
    scopeEnforcement:
      repo.scopeEnforcement &&
      SCOPE_ENFORCEMENTS.indexOf(repo.scopeEnforcement) > SCOPE_ENFORCEMENTS.indexOf(host.scopeEnforcement)
        ? repo.scopeEnforcement
        : host.scopeEnforcement,
    maxTaskTokens: host.maxTaskTokens,
    maxRunTokens: host.maxRunTokens,
    escalate: repo.escalate ?? host.escalate,
    reviewBy: repo.reviewBy ?? host.reviewBy,
    pattern: host.pattern,
    instructions: { ...host.instructions, ...repo.instructions },
    autoStart: host.autoStart,
    delivery: host.delivery,
    workflows: host.workflows,
    timeoutMinutes: { ...host.timeoutMinutes, ...repo.timeoutMinutes },
  };
}
