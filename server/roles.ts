import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { formatIssues } from "../shared/format";
import { actsAlone, askingModeOf, defaultModeOf, findModel, FULL_ACCESS, fullAccessMode, isDangerousMode, pickMode, pickReadOnlyMode, type ModeInfo } from "../shared/provider";

/** Larger than any team file anyone writes; past it, the file is refused rather than read. */
const MAX_REPO_CONFIG_BYTES = 64 * 1024;
import {
  composerTeamOf,
  parseModelRef,
  REPO_CONFIG_PATH,
  RepoConfigSchema,
  resolveProfile,
  ROLE_ACCESS,
  UNSET_ROLE,
  ROLES,
  withRepoConfig,
  type ComposerTeam,
  type OrchestratorSettings,
  type Profile,
  type Role,
  type RoleChoice,
} from "../shared/settings";
import type { PaseoApi } from "./agents";
import { UserError, type ServerText } from "./text";

export interface EffectiveSettings {
  settings: OrchestratorSettings;
  /** Absolute path of the repository's team file, when it has one. */
  repoConfigPath: string | null;
}

/** Host settings with the repository's `.agents/orchestrator.json` on top, when the repository has one. */
export async function effectiveSettings(host: OrchestratorSettings, repoDir: string): Promise<EffectiveSettings> {
  const path = join(repoDir, REPO_CONFIG_PATH);
  let text: string;
  try {
    // A regular file of reasonable size only: a link to a device or a pipe would hang every run of the repository.
    // Followed if it is a link, but only to a regular file.
    const entry = await stat(path);
    if (!entry.isFile() || entry.size > MAX_REPO_CONFIG_BYTES) throw new UserError((t) => t.repoConfigNotJson(REPO_CONFIG_PATH));
    text = await readFile(path, "utf8");
  } catch (error) {
    // Only a missing file means "no repository team"; an unreadable one must not be silently ignored.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { settings: host, repoConfigPath: null };
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new UserError((t) => t.repoConfigNotJson(REPO_CONFIG_PATH));
  }
  const parsed = RepoConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = formatIssues(parsed.error.issues);
    throw new UserError((t) => t.repoConfigInvalid(REPO_CONFIG_PATH, issues));
  }
  return { settings: withRepoConfig(host, parsed.data), repoConfigPath: path };
}

/**
 * Picks each role's profile and reasoning level. A choice made for this run wins whole: its level,
 * or the profile's own when it has none. Otherwise the settings' role and level apply. A role nobody set
 * takes the planner's model; the planner itself is given (the composer's) or must be set.
 */
export function selectRoles(
  settings: OrchestratorSettings,
  choices: Partial<Record<Role, RoleChoice>>,
  planner?: Profile,
): Record<Role, Profile> {
  const selected = {} as Record<Role, Profile>;
  for (const role of ROLES) {
    const choice = choices[role];
    if (role === "planner" && planner) {
      selected.planner = planner;
      continue;
    }
    const ref = choice?.profile ?? settings.roles[role];
    if (ref === UNSET_ROLE) {
      if (role === "planner") throw new UserError((t) => t.plannerNotChosen());
      // Its model only: the planner's modes are read-only ones, the role picks its own, as for any model.
      const { readMode: _read, writeMode: _write, ...model } = selected.planner;
      const thinking = choice ? choice.thinking : settings.thinking[role];
      const mode = choice ? choice.mode : settings.modes[role];
      const modeField = ROLE_ACCESS[role] === "write" ? "writeMode" : "readMode";
      selected[role] = { ...model, ...(thinking ? { thinking } : {}), ...(mode ? { [modeField]: mode } : {}) };
      continue;
    }
    const profile = resolveProfile(settings.profiles, ref);
    if (!profile) {
      throw new UserError((t) => t.notAProfileOrModel(t.role[role], ref));
    }
    const thinking = choice ? choice.thinking : settings.thinking[role];
    // The planner always plans read-only; the implementer and the reviewer may run in a mode picked for them.
    const mode = role === "planner" ? null : choice ? choice.mode : settings.modes[role];
    const modeField = ROLE_ACCESS[role] === "write" ? "writeMode" : "readMode";
    selected[role] = { ...profile, ...(thinking ? { thinking } : {}), ...(mode ? { [modeField]: mode } : {}) };
  }
  return selected;
}

/**
 * Checks every role against what the host can run (provider available, model listed, reasoning
 * level offered) and freezes the mode each role uses, so a run never starts with a role that cannot
 * work or with a planner or reviewer that could edit files.
 */
export async function prepareRoles(
  paseo: PaseoApi,
  roles: Record<Role, Profile>,
  only: readonly Role[] = ROLES,
): Promise<Record<Role, Profile>> {
  const catalog = new ProviderCatalog(paseo);
  const available = await paseo.providers.listAvailable();
  const prepared = { ...roles };
  for (const role of only) {
    const profile = roles[role];
    const who = (t: ServerText) => `${t.role[role]} (${profile.label})`;
    const availability = available.providers.find((entry) => entry.provider === profile.provider);
    if (!availability?.available) {
      throw new UserError((t) => t.providerUnavailable(who(t), profile.provider, availability?.error ?? null));
    }

    const model = findModel(await catalog.models(profile.provider), profile.model);
    if (!model) throw new UserError((t) => t.modelNotOffered(who(t), profile.provider, profile.model));
    const levels = (model.thinkingOptions ?? []).map((option) => option.id);
    if (profile.thinking && !levels.includes(profile.thinking)) {
      const level = profile.thinking;
      throw new UserError((t) => t.thinkingNotOffered(who(t), level, model.label, levels));
    }

    const access = ROLE_ACCESS[role];
    const asked = access === "read" ? profile.readMode : profile.writeMode;
    // The planner works in the user's checkout, where nothing undoes what it would change: whatever a profile,
    // the settings or a repository's file say, it never runs in a mode that approves everything.
    const modes = await catalog.modes(profile.provider);
    const dangerous =
      asked === FULL_ACCESS || modes.some((entry) => entry.id === asked && (isDangerousMode(entry) || actsAlone(entry)));
    const chosen = role === "planner" && dangerous ? undefined : asked;
    const mode = chosen === FULL_ACCESS ? fullAccessMode(modes) : (chosen ?? (role === "planner" ? pickReadOnlyMode(modes, profile.provider) : defaultModeOf(modes, access)));
    if (mode && modes.length > 0 && !modes.some((entry) => entry.id === mode)) {
      throw new UserError((t) => t.modeNotOffered(who(t), profile.provider, mode));
    }
    // Without a read-only mode, a read role runs in a mode that asks before acting: its requests are refused,
    // which keeps it read-only. A provider whose only modes approve everything cannot take a read role.
    const usable = mode ?? (access === "read" ? askingModeOf(modes) : undefined);
    if (access === "read" && !usable) {
      throw new UserError((t) => t.noReadOnlyMode(who(t), profile.provider));
    }
    const named = { ...profile, label: modelLabel(profile, model) };
    prepared[role] = access === "read" ? { ...named, readMode: usable } : { ...named, writeMode: mode };
  }
  return prepared;
}

/** A role pointing straight at a host model reads as the model's name, as the host lists it. */
export async function withModelLabel(catalog: ProviderCatalog, profile: Profile): Promise<Profile> {
  if (!parseModelRef(profile.id)) return profile;
  // The name is only a label: a provider that cannot list its models leaves the raw id.
  const listed = findModel(await catalog.models(profile.provider).catch(() => []), profile.model);
  return { ...profile, label: modelLabel(profile, listed) };
}

function modelLabel(profile: Profile, listed: ModelEntry | undefined): string {
  return parseModelRef(profile.id) && listed ? listed.label : profile.label;
}


/** The read-only mode a provider offers, which an orchestrating agent must run in. */
export async function readOnlyModeOf(paseo: PaseoApi, provider: string): Promise<string> {
  // Any provider can plan: one without a read-only mode plans in a mode that asks before it acts, never in one
  // that approves everything, since nothing would stop it writing in the user's checkout.
  const modes = (await paseo.providers.listModes(provider)).modes ?? [];
  const mode = pickReadOnlyMode(modes, provider) ?? askingModeOf(modes);
  if (!mode) throw new UserError((t) => t.cannotPlan(provider));
  return mode;
}

type ModelEntry = NonNullable<Awaited<ReturnType<PaseoApi["providers"]["listModels"]>>["models"]>[number];

/** Lists each provider's models and modes once, since two roles often share a provider. */
export class ProviderCatalog {
  private readonly modelLists = new Map<string, Promise<ModelEntry[]>>();
  private readonly modeLists = new Map<string, Promise<ModeInfo[]>>();

  constructor(private readonly paseo: PaseoApi) {}

  models(provider: string): Promise<ModelEntry[]> {
    let list = this.modelLists.get(provider);
    if (!list) {
      list = this.paseo.providers.listModels(provider).then((result) => result.models ?? []);
      this.modelLists.set(provider, list);
    }
    return list;
  }

  modes(provider: string): Promise<ModeInfo[]> {
    let list = this.modeLists.get(provider);
    if (!list) {
      list = this.paseo.providers.listModes(provider).then((result) => result.modes ?? []);
      this.modeLists.set(provider, list);
    }
    return list;
  }
}

/** A composer planner as the orchestrator needs it: where it works, the model it runs, the team it was given. */
export interface PlannerSnapshot {
  id: string;
  workspaceId: string;
  provider: string;
  model: string | null;
  thinking: string | null;
  mode: string | null;
  team: ComposerTeam;
}

export async function plannerSnapshot(paseo: PaseoApi, agentId: string): Promise<PlannerSnapshot> {
  const agent = paseo.agents.ref(agentId);
  await agent.refresh();
  const snapshot = agent.current();
  if (!snapshot) throw new UserError((t) => t.plannerNotFound());
  if (!snapshot.workspaceId) throw new UserError((t) => t.plannerWithoutWorkspace());
  const team = composerTeamOf(snapshot.metadata);
  if (!team) throw new UserError((t) => t.orchestrationOff());
  return {
    id: snapshot.id,
    workspaceId: snapshot.workspaceId,
    provider: snapshot.provider,
    model: snapshot.model,
    thinking: snapshot.thinkingOptionId ?? null,
    mode: snapshot.currentModeId,
    team,
  };
}

/** The planner as the composer configured it, and the team its composer controls picked. */
export async function composerRoles(
  paseo: PaseoApi,
  settings: OrchestratorSettings,
  planner: PlannerSnapshot,
): Promise<Record<Role, Profile>> {
  const catalog = new ProviderCatalog(paseo);
  const models = await catalog.models(planner.provider).catch(() => []);
  // A composer left on its provider's default model runs that one: the roles that follow it need its id.
  const model = planner.model ?? models.find((entry) => entry.isDefault)?.id ?? "default";
  // The name is only a label: a provider that cannot list its models leaves the raw id.
  const listed = findModel(models, model);
  const plannerProfile: Profile = {
    id: "composer",
    label: listed?.label ?? (planner.model ? model : planner.provider),
    provider: planner.provider,
    model,
    thinking: planner.thinking ?? undefined,
    readMode: planner.mode ?? undefined,
  };
  // A role left on default follows the repository's team, or the plugin settings, or else the planner's model.
  const team = selectRoles(
    settings,
    { implementer: planner.team.implementer ?? undefined, reviewer: planner.team.reviewer ?? undefined },
    plannerProfile,
  );
  const [implementer, reviewer] = await Promise.all([
    withModelLabel(catalog, team.implementer),
    withModelLabel(catalog, team.reviewer),
  ]);
  return { planner: plannerProfile, implementer, reviewer };
}
