import {
  type PluginComposer,
  type PluginComposerItemProps,
  useComposer,
  usePaseo,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import { forkConversation, switchPattern } from "../shared/run";
import { Action, Select, Toggle, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useReducer, useRef, useState } from "react";
import { Text, View } from "react-native";
import { errorMessage } from "../shared/format";
import {
  askingModeOf,
  defaultModeOf,
  FULL_ACCESS,
  fullAccessMode,
  isDangerousMode,
  isPromptPlanMode,
  isReadOnlyMode,
  modeForNewModel,
  pickReadOnlyMode,
  pickWritingMode,
  modeLabel,
} from "../shared/provider";
import {
  COMPOSER_TEAM_KEY,
  applyPreset,
  patternOf,
  BUILT_IN_WORKFLOWS,
  composerTeamOf,
  DEFAULT_WORKFLOW,
  holdsPreset,
  MAX_FIX_ROUNDS,
  MAX_PARALLEL,
  modelRef,
  orchestratorSettings,
  presetFrom,
  presetIdFor,
  REPO_CONFIG_PATH,
  sameLabel,
  resolveProfile,
  SCOPE_ENFORCEMENTS,
  SWITCH_KEY,
  PATTERN_KEY,
  MENU_ACCESS,
  ROLE_ACCESS,
  workflowOf,
  UNSET_ROLE,
  type ComposerTeam,
  type Pattern,
  type Profile,
  type Role,
  type RoleChoice,
  type RoleInstructions,
  type ScopeEnforcement,
  type Workflow,
  type WorkflowPreset,
} from "../shared/settings";
import {
  hostQueries,
  useModelCatalog,
  useReadOnlyModes,
  useThinkingChoices,
  useThinkingLevels,
  type ModelCatalog,
  type ModelOption,
} from "./catalog";
import type { Locale } from "../shared/locale";
import { useText, type Translate } from "./i18n";
import { Button, ChoiceChip } from "./kit";
import { ROLE_ICONS, useRoleRow } from "./role-row";
import type { TeamRow } from "./team-editor";
import { builtInWorkflowText, deliveryHint, deliveryLabel, localCount, workflowSteps } from "./presentation";
import { WorkflowPicker } from "./workflow-picker";
import {
  CommandField,
  DeliveryChoice,
  FallbackEditor,
  InstructionsField,
  OptionRow,
  OptionSwitch,
  Stepper,
  WideDialog,
  WorkflowEditor,
  type WorkflowStep,
} from "./workflow-editor";

type TeamRole = "implementer" | "reviewer";
// The team is plain JSON, which the metadata accepts; its zod type just does not say so.
type MetadataValue = Parameters<PluginComposer["setMetadata"]>[0][string];

/** The id of the option that leaves a role to the repository's team file or the plugin settings. */
const TEAM_DEFAULT_ID = "";

function teamDefault(t: Translate): ModelOption {
  return { id: TEAM_DEFAULT_ID, label: t("team.default"), detail: t("team.defaultDetail", { path: REPO_CONFIG_PATH }) };
}

/** The sidekick a lead starts when none is picked: the settings' implementer, else the lead's own model. */
function sidekickDefaultOption(t: Translate, catalog: ModelCatalog, implementerRef: string, leadLabel: string | undefined): ModelOption {
  const model = implementerRef !== UNSET_ROLE ? catalog.describeRef(implementerRef).label : (leadLabel ?? t("workflow.chefModel"));
  return { id: UNSET_ROLE, label: t("workflow.sidekickDefault", { model }), detail: t("workflow.sidekickDefaultDetail") };
}

/** The advisor an executor asks when none is picked: the settings' planner; without one, the user picks it. */
function advisorDefaultOption(t: Translate, catalog: ModelCatalog, plannerRef: string): ModelOption {
  return plannerRef !== UNSET_ROLE
    ? { id: UNSET_ROLE, label: t("workflow.advisorDefault", { model: catalog.describeRef(plannerRef).label }), detail: t("workflow.advisorDefaultDetail") }
    : { id: UNSET_ROLE, label: t("workflow.chooseAdvisor"), detail: "" };
}

/** Saves the team with the app's language of the moment, which the run then speaks. */
function saveTeam(composer: PluginComposer, team: ComposerTeam | null, locale: Locale): Promise<void> {
  return composer.setMetadata({ [COMPOSER_TEAM_KEY]: (team ? { ...team, locale } : null) as MetadataValue });
}

/**
 * Turns orchestration on for the agent this composer creates: the model and reasoning picked beside it become
 * the planner, which runs read-only. Hidden on a running agent, whose role is set at creation.
 */
export function OrchestrateToggle() {
  const composer = useComposer();
  const paseo = usePaseo();
  const toast = useToast();
  const { t, locale } = useText();
  const settings = useSettings(orchestratorSettings);
  const team = composerTeamOf(composer.agent.metadata);
  const provider = composer.agent.provider;
  const readOnlyMode = useReadOnlyModes(provider ? [provider] : []).get(provider ?? "");
  const appliedModeRef = useRef<string | null>(null);
  // The team set up before orchestration was turned off: turning it back on gives it back, workflow and models.
  const parkedRef = useRef<ComposerTeam | null>(null);
  const enabled = team !== null;
  // A chef or an executor writes code: only a planner is held to read-only. A draft that picks no way of working
  // takes the settings'.
  const defaultPattern = settings.status === "ready" ? settings.values.pattern : "delegate";
  const pattern =
    composer.context === "agent"
      ? patternOf(composer.agent.metadata)
      : ((team ?? parkedRef.current)?.workflow.pattern ?? defaultPattern);
  const plans = enabled && pattern === "delegate";

  if (composer.context === "agent") return null;
  return (
    <Toggle
      title={t(pattern === "lead" ? "team.toggleLead" : pattern === "advisor" ? "team.toggleAdvisor" : "team.toggleDelegate")}
      icon="Workflow"
      value={enabled}
      disabled={settings.status !== "ready"}
      onValueChange={async ({ value }) => {
        if (!value) {
          parkedRef.current = team;
          await saveTeam(composer, null, locale);
          const applied = appliedModeRef.current ?? readOnlyMode;
          appliedModeRef.current = null;
          // Only a mode orchestration applied is undone; a mode picked manually since stays.
          if (!team?.previousMode || !plans || !applied || composer.agent.mode !== applied) return;
          await composer
            .setMode(team.previousMode)
            .catch((error: unknown) => toast.error(t("team.modeNotRestored", { error: errorMessage(error) })));
          return;
        }
        if (settings.status !== "ready") return;
        if (!provider) throw new Error(t("team.pickPlannerFirst"));
        const modes = (await paseo.providers.listModes(provider)).modes ?? [];
        const parked = parkedRef.current;
        const planning = (parked?.workflow.pattern ?? settings.values.pattern) === "delegate";
        const realReadOnly = planning ? pickReadOnlyMode(modes, provider) : null;
        const asking = planning ? askingModeOf(modes) : null;
        if (planning && !realReadOnly && !asking) throw new Error(t("team.noReadOnlyMode", { provider }));
        const currentMode = modes.find((entry) => entry.id === composer.agent.mode);
        // Never put a delegate planner into Antigravity `/plan` or dangerous/full-access mode in the user's checkout;
        // if the provider has no real read-only mode, switch off `/plan` or dangerous modes into `asking`.
        const nextMode = realReadOnly
          ? realReadOnly
          : planning && currentMode && (isPromptPlanMode(provider, currentMode) || isDangerousMode(currentMode))
            ? asking
            : null;
        appliedModeRef.current = nextMode ?? null;
        // The team set up before, if any; else every role on the default team, which a repository's team file can set.
        await saveTeam(
          composer,
          parked
            ? { ...parked, previousMode: composer.agent.mode, locale }
            : { implementer: null, reviewer: null, advisor: null, sidekick: null, workflow: {}, preset: null, previousMode: composer.agent.mode, locale },
          locale,
        );
        parkedRef.current = null;
        if (nextMode) await composer.setMode(nextMode);
      }}
    />
  );
}

/**
 * Wide layouts: one control, named after the workflow in use ("Plan and delegate", "(changed)" once edited), that
 * opens every step, planner included, in a wide dialog. The dialog reads the steps at a glance.
 */
export function WorkflowButton({ theme, layout }: PluginComposerItemProps) {
  const composer = useComposer();
  const { t } = useText();
  const settings = useSettings(orchestratorSettings);
  const team = composerTeamOf(composer.agent.metadata);
  const [open, setOpen] = useState(false);
  // On a phone the item lives in the composer's overflow sheet; the per-role pickers serve there.
  if (!team || layout.compact || settings.status !== "ready") return null;
  // A started conversation works the way its metadata says, whatever the dialog holds.
  const workflow = {
    ...workflowOf(settings.values, team.workflow),
    ...(composer.context === "agent" ? { pattern: patternOf(composer.agent.metadata) } : {}),
  };
  // The workflow picked, else the built-in one of the way of working: the same one the dialog marks.
  const shown =
    [...BUILT_IN_WORKFLOWS, ...settings.values.workflows].find((preset) => preset.id === team.preset) ??
    BUILT_IN_WORKFLOWS.find((preset) => preset.workflow.pattern === workflow.pattern) ??
    DEFAULT_WORKFLOW;
  const name = builtInWorkflowText(t, shown.id)?.name ?? shown.label;
  const held = holdsPreset(shown, team, plannerOf(composer), { ...workflowOf(settings.values), pattern: workflow.pattern });
  const title = held ? name : t("workflow.buttonModified", { name });
  return (
    <>
      <Action title={title} icon="Workflow" onPress={() => setOpen(true)} />
      <WideDialog
        open={open}
        title={t("workflow.title")}
        icon="Workflow"
        theme={theme}
        onClose={() => setOpen(false)}
        footer={<Button theme={theme} label={t("workflow.done")} onPress={() => setOpen(false)} />}
      >
        <View style={{ gap: 4 }}>
          <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{t("workflow.stepsLine", { steps: workflowSteps(t, workflow) })}</Text>
          <Text style={{ color: theme.colors.foregroundMuted }}>{t("workflow.intro")}</Text>
        </View>
        <ComposerWorkflowEditor composer={composer} team={team} defaults={workflowOf(settings.values)} theme={theme} />
      </WideDialog>
    </>
  );
}

function ComposerWorkflowEditor({
  composer,
  team,
  defaults,
  theme,
}: {
  composer: PluginComposer;
  team: ComposerTeam;
  /** The workflow of the settings, which an option follows until this conversation sets its own. */
  defaults: Workflow;
  theme: PluginComposerItemProps["theme"];
}) {
  const { t, locale } = useText();
  const toast = useToast();
  const paseo = usePaseo();
  const settings = useSettings(orchestratorSettings);
  const profiles = settings.status === "ready" ? settings.values.profiles : [];
  const catalog = useModelCatalog(profiles);
  // Each change builds on the last one sent, not on the team of the last render: two quick changes both stick.
  // The stored team takes over again when it changes and no save is on its way.
  const latest = useRef(team);
  const stored = useRef(JSON.stringify(team));
  const storedTeam = useRef(team);
  const pending = useRef(0);
  const failed = useRef(false);
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  if (pending.current === 0 && JSON.stringify(team) !== stored.current) latest.current = team;
  stored.current = JSON.stringify(team);
  storedTeam.current = team;
  const change = (edit: (current: ComposerTeam) => ComposerTeam) => {
    const next = edit(latest.current);
    latest.current = next;
    pending.current += 1;
    // Shown at once, before the save comes back: a second quick click builds on the first.
    rerender();
    return saveTeam(composer, next, locale)
      .catch((error: unknown) => {
        // Not saved: once no other save is on its way, the dialog shows the team as stored again rather than a
        // change that did not happen. Rolling back earlier would drop a later change still being saved.
        failed.current = true;
        throw error;
      })
      .finally(() => {
        pending.current -= 1;
        if (pending.current === 0 && failed.current) {
          failed.current = false;
          latest.current = storedTeam.current;
          rerender();
        }
      });
  };
  // What the dialog shows: the last team sent, which the stored one catches up with.
  team = latest.current;
  // A running conversation keeps the pattern it was created with; a draft takes the one picked here.
  const running = composer.context === "agent";
  const pattern = running ? patternOf(composer.agent.metadata) : { ...defaults, ...team.workflow }.pattern;
  // The advisor pattern's executor writes code, so any provider can be it; a planner needs a read-only mode.
  // A model of another provider for a started conversation: a new conversation with it, once asked.
  const [forkTo, setForkTo] = useState<OtherProviderModel | null>(null);
  const [forking, setForking] = useState(false);
  const forkRpc = useRpc(forkConversation);
  const planner = usePlannerRow(composer, paseo, profiles, catalog, t, pattern, setForkTo);
  const confirmFork = async (target: OtherProviderModel) => {
    if (forking) return;
    setForking(true);
    try {
      const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      await composer.setMetadata({ [SWITCH_KEY]: nonce });
      const opened = await forkRpc({ nonce, provider: target.provider, model: target.model, thinking: target.thinking, locale }).finally(() =>
        composer.setMetadata({ [SWITCH_KEY]: null }).catch(() => undefined),
      );
      setForkTo(null);
      toast.show(t("workflow.forked", { model: target.label, title: opened.title || t("workflow.forkedUntitled") }), { variant: "success" });
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setForking(false);
    }
  };
  // Shown in the card of the model picked, next to the menu that asked for it.
  const forkPanel = forkTo ? (
    <View style={{ gap: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface2 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>{t("workflow.forkTitle", { model: forkTo.label })}</Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("workflow.forkWhy")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button theme={theme} label={t(forking ? "workflow.forking" : "workflow.forkConfirm")} disabled={forking} onPress={() => void confirmFork(forkTo)} />
        <Button theme={theme} tone="secondary" label={t("workflow.switchCancel")} disabled={forking} onPress={() => setForkTo(null)} />
      </View>
    </View>
  ) : null;
  const sidekickChoice = useRoleRow("implementer", {
    profiles,
    catalog,
    choice: team.sidekick ?? { profile: UNSET_ROLE, thinking: null, mode: null },
    onChange: (choice) => change((current) => ({ ...current, sidekick: choice.profile === UNSET_ROLE ? null : choice })),
  });
  const roles = settings.status === "ready" ? settings.values.roles : null;
  const sidekickDefault = sidekickDefaultOption(t, catalog, roles?.implementer ?? UNSET_ROLE, planner.current?.label);
  const advisorDefault = advisorDefaultOption(t, catalog, roles?.planner ?? UNSET_ROLE);
  const advisorChoice = useRoleRow("planner", {
    profiles,
    catalog,
    choice: team.advisor ?? { profile: UNSET_ROLE, thinking: null, mode: null },
    onChange: (choice) => change((current) => ({ ...current, advisor: choice.profile === UNSET_ROLE ? null : choice })),
    composerPlanner: false,
  });
  const implementer = useTeamRow("implementer", team, change, profiles, catalog, t);
  const reviewer = useTeamRow("reviewer", team, change, profiles, catalog, t);
  const ownerRef = composer.agent.provider && composer.agent.model ? modelRef(composer.agent.provider, composer.agent.model) : null;
  const resolvesToOwner = (choice: RoleChoice | null | undefined, fallbackRef: string) => {
    const ref = choice?.profile || fallbackRef;
    if (!ref) return true;
    const resolved = resolveProfile(profiles, ref);
    return Boolean(ownerRef && resolved && modelRef(resolved.provider, resolved.model) === ownerRef);
  };
  const defaultImplRef = roles?.implementer ?? UNSET_ROLE;
  const defaultRevRef = roles?.reviewer ?? UNSET_ROLE;
  const sidekickSameAsLead = resolvesToOwner(team.sidekick, defaultImplRef);
  const implementerSameAsPlanner = resolvesToOwner(team.implementer, defaultImplRef);
  const reviewerSameAsPlanner = resolvesToOwner(team.reviewer, defaultRevRef);
  const quotaWarning = (message: string) => (
    <View
      style={{
        padding: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.statusWarning,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <Text style={{ color: theme.colors.statusWarning, fontSize: 12, fontWeight: "600" }}>{message}</Text>
    </View>
  );

  // As the server reads it: the conversation's options on the defaults, instructions & fallbacks merged role by role.
  const workflow = {
    ...defaults,
    ...team.workflow,
    instructions: { ...defaults.instructions, ...team.workflow.instructions },
    fallbacks: {
      planner: team.workflow.fallbacks?.planner ?? defaults.fallbacks.planner,
      implementer: team.workflow.fallbacks?.implementer ?? defaults.fallbacks.implementer,
      reviewer: team.workflow.fallbacks?.reviewer ?? defaults.fallbacks.reviewer,
    },
  };
  const apply = (edit: (current: ComposerTeam) => ComposerTeam) =>
    void change(edit).catch((error: unknown) => toast.error(errorMessage(error)));
  const set = <Key extends keyof Workflow>(key: Key, value: Workflow[Key]) =>
    apply((current) => ({ ...current, workflow: { ...current.workflow, [key]: value } }));
  const reset = (key: keyof Workflow) =>
    apply((current) => {
      const { [key]: _dropped, ...rest } = current.workflow;
      return { ...current, workflow: rest };
    });
  const option = (key: keyof Workflow) => ({ theme, isDefault: team.workflow[key] === undefined, onReset: () => reset(key) });
  // The user's own words for a role: the conversation's, else the settings'.
  const instructionsField = (role: keyof RoleInstructions) => (
    <InstructionsField
      theme={theme}
      label={t("workflow.instructions")}
      placeholder={t(`workflow.instructionsPlaceholder.${role}`)}
      value={workflow.instructions[role] ?? ""}
      onSave={(text) =>
        apply((current) => ({
          ...current,
          // Only this role: an emptied field follows the settings again.
          workflow: { ...current.workflow, instructions: { ...current.workflow.instructions, [role]: text.trim() || undefined } },
        }))
      }
    />
  );
  const primaryRefForFallback = (role: Role): string | undefined => {
    if (role === "implementer") {
      if (pattern === "lead") return (team.sidekick?.profile || defaultImplRef || ownerRef || undefined);
      return team.implementer?.profile || defaultImplRef || ownerRef || undefined;
    }
    if (role === "reviewer") return team.reviewer?.profile || defaultRevRef || ownerRef || undefined;
    // The advisor left unset asks the settings' planner.
    return team.advisor?.profile || roles?.planner || undefined;
  };
  const fallbacksField = (role: Role) => (
    <FallbackEditor
      theme={theme}
      label={t("workflow.fallbacks")}
      hint={t("workflow.fallbacksHint")}
      excludeRef={primaryRefForFallback(role)}
      value={workflow.fallbacks[role]}
      catalog={catalog}
      isDefault={team.workflow.fallbacks?.[role] === undefined}
      onReset={() =>
        apply((current) => {
          const { [role]: _dropped, ...rest } = current.workflow.fallbacks ?? {};
          if (Object.keys(rest).length === 0) {
            const { fallbacks: _none, ...wf } = current.workflow;
            return { ...current, workflow: wf };
          }
          return { ...current, workflow: { ...current.workflow, fallbacks: rest } };
        })
      }
      onChange={(next) =>
        apply((current) => ({
          ...current,
          workflow: { ...current.workflow, fallbacks: { ...current.workflow.fallbacks, [role]: next } },
        }))
      }
    />
  );

  // The named workflows: one per way of working, then the ones saved under a name.
  const saved = settings.status === "ready" ? settings.values.workflows : [];
  const presets = [...BUILT_IN_WORKFLOWS, ...saved];
  // None picked, or one that no longer exists: the built-in one of the way of working shown.
  const current =
    presets.find((preset) => preset.id === team.preset) ??
    BUILT_IN_WORKFLOWS.find((preset) => preset.workflow.pattern === pattern) ??
    DEFAULT_WORKFLOW;
  // The conversation's own way of working counts as the default: a workflow is only "changed" by what differs.
  const effectiveDefaults = { ...defaults, pattern };
  const modified = !holdsPreset(current, team, plannerOf(composer), effectiveDefaults);
  // A workflow saved without a way of working keeps the one this conversation has.
  const patternOfPreset = (preset: WorkflowPreset) => preset.workflow.pattern ?? pattern;
  // Each click runs its model and mode changes in order, and a newer click stops an older one's remaining steps.
  const clicks = useRef(0);
  const switching = useRef<Promise<void>>(Promise.resolve());
  // A started conversation can switch to another way of working, once the user has read what it costs.
  const [switchTo, setSwitchTo] = useState<WorkflowPreset | null>(null);
  const [switchingPattern, setSwitchingPattern] = useState(false);
  const switchBusy = useRef(false);
  const switchRpc = useRpc(switchPattern);
  const confirmSwitch = async (preset: WorkflowPreset) => {
    if (switchBusy.current) return;
    switchBusy.current = true;
    setSwitchingPattern(true);
    const target = patternOfPreset(preset);
    try {
      // The daemon switches first; the dialog and the mode follow only once it did, so a failure changes nothing.
      const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      await composer.setMetadata({ [SWITCH_KEY]: nonce });
      try {
        await switchRpc({ nonce, pattern: target, locale });
      } catch (error) {
        await composer.setMetadata({ [SWITCH_KEY]: null }).catch(() => undefined);
        throw error;
      }
      // Switched: the panel closes now, whatever follows.
      setSwitchTo(null);
      toast.show(t("workflow.switched", { name: presetName(preset) }), { variant: "success" });
      // The daemon changed the conversation's metadata, but the composer keeps its own copy: it is told too, so the
      // dialog shows the new way of working instead of offering the switch again.
      await composer.setMetadata({ [PATTERN_KEY]: target, [SWITCH_KEY]: null });
      await change((current) => applyPreset(current, preset));
      // A chef or an executor writes: a planner's read-only mode gives way to the mode it had, or a writing one.
      // A planner's read-only mode is set by the toggle once the conversation plans.
      if (target === "delegate") await planningMode(paseo, composer);
      else await writingMode(paseo, composer, latest.current.previousMode);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      switchBusy.current = false;
      setSwitchingPattern(false);
    }
  };
  const scopeChipLabel = (mode: ScopeEnforcement) =>
    t(mode === "off" ? "workflow.scopeOff" : mode === "warn" ? "workflow.scopeWarn" : "workflow.scopeBlock");
  const tokenPresets = (presets: readonly number[], current: number) =>
    [...new Set([...presets, current])].sort((a, b) => a - b);
  const tokenChipLabel = (count: number) => (count === 0 ? t("settings.unlimited") : localCount(count, locale));
  const presetName = (preset: WorkflowPreset) => builtInWorkflowText(t, preset.id)?.name ?? preset.label;
  const pick = (preset: WorkflowPreset) => {
    const target = patternOfPreset(preset);
    // Another way of working in a started conversation: asked first, since the conversation loses its cache.
    if (running && target !== pattern) {
      setSwitchTo(preset);
      return;
    }
    setSwitchTo(null);
    // The workflow already in use: nothing to do; going back to it as it was is the "restore" link's job.
    if (preset.id === current.id) return;
    apply((current) => applyPreset(current, preset));
    // A started conversation keeps its model and mode.
    if (running) return;
    const click = ++clicks.current;
    const picked = preset.planner ? resolveProfile(profiles, preset.planner.profile) : undefined;
    switching.current = switching.current
      .then(async () => {
        if (click !== clicks.current) return;
        if (picked) {
          if (picked.provider !== composer.agent.provider) await composer.setProvider(picked.provider);
          if (click !== clicks.current) return;
          await composer.setModel(picked.model);
          const thinking = preset.planner?.thinking ?? picked.thinking;
          if (thinking && click === clicks.current) await composer.setThinking(thinking);
        }
        // The mode, from the provider now picked: a chef or an executor writes; a planner's is set by the toggle.
        if (click === clicks.current) {
          if (target === "delegate") await planningMode(paseo, composer, picked?.provider);
          else await writingMode(paseo, composer, latest.current.previousMode, picked?.provider);
        }
      })
      .catch((error: unknown) => toast.error(errorMessage(error)));
  };
  // Back to the workflow in use, as it was saved: every change made since is dropped, on request only.
  const restore = () => {
    const original = current;
    setSwitchTo(null);
    apply((edited) => applyPreset(edited, original));
  };
  /** Saves the dialog's workflow under a name; resolves to whether it was stored. */
  const save = async (label: string): Promise<boolean> => {
    if (settings.status !== "ready" || settings.saving) return false;
    const { values, revision } = settings;
    const replaced = values.workflows.find((preset) => sameLabel(preset.label, label));
    const id = replaced?.id ?? presetIdFor(label, new Set(values.workflows.map((preset) => preset.id)));
    // Saved with the way of working it was made for, so picking it again gives the same one.
    const made = presetFrom(latest.current, composer.agent, id, label);
    const preset = { ...made, workflow: { ...made.workflow, pattern: made.workflow.pattern ?? pattern } };
    const workflows = replaced
      ? values.workflows.map((entry) => (entry.id === id ? preset : entry))
      : [...values.workflows, preset];
    // Saving never throws: it says whether it stored, which a newer version saved elsewhere can prevent.
    const stored = await settings.save({ ...values, workflows }, revision);
    // The conversation now holds exactly the saved workflow: it does not read as changed.
    if (stored) apply((current) => applyPreset(current, preset));
    else toast.error(t("workflow.saveFailed", { error: settings.saveError ?? "" }));
    return stored;
  };
  // Whether the conversation changed an option of a fold, so the fold says it holds a change.
  const overridden = (...keys: (keyof Workflow)[]) => keys.some((key) => team.workflow[key] !== undefined);
  const ownFallbacks = (role: Role) => team.workflow.fallbacks?.[role] !== undefined;
  const ownInstructions = (role: keyof RoleInstructions) => Boolean(team.workflow.instructions?.[role]);
  const switchOption = (key: "autoStart" | "planReview" | "escalate" | "runVerifyCommand" | "freshReviewer" | "finalReview" | "backgroundWorkers", label: string, hint: string) => (
    <OptionRow {...option(key)} label={label} hint={hint}>
      <OptionSwitch theme={theme} label={label} value={workflow[key]} onChange={(value) => set(key, value)} />
    </OptionRow>
  );
  const parallelOption = (
    <OptionRow {...option("parallel")} label={t("workflow.parallel")}>
      <Stepper theme={theme} label={t("workflow.parallel")} value={workflow.parallel} min={1} max={MAX_PARALLEL} onChange={(value) => set("parallel", value)} />
    </OptionRow>
  );
  const tokenOption = (key: "maxTaskTokens" | "maxRunTokens", choices: readonly number[], hint: string) => (
    <OptionRow {...option(key)} label={t(`workflow.${key}`)} hint={hint} stacked>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {tokenPresets(choices, workflow[key]).map((limit) => (
          <ChoiceChip
            key={limit}
            theme={theme}
            label={tokenChipLabel(limit)}
            accessibilityLabel={`${t(`workflow.${key}`)}: ${tokenChipLabel(limit)}`}
            selected={workflow[key] === limit}
            onPress={() => set(key, limit)}
          />
        ))}
      </View>
    </OptionRow>
  );
  // What applies to the whole run rather than to one step: its token budget, and whether its agents show as tabs.
  const executionStep = (withBudget: boolean): WorkflowStep => ({
    key: "execution",
    title: t("workflow.execution"),
    hint: t("workflow.executionHint"),
    icon: "Gauge",
    unnumbered: true,
    options: (
      <>
        {withBudget ? tokenOption("maxRunTokens", [0, 500_000, 1_000_000, 2_000_000, 5_000_000], t("workflow.maxRunTokensHint")) : null}
        {switchOption("backgroundWorkers", t("workflow.backgroundWorkers"), t("workflow.backgroundWorkersHint"))}
      </>
    ),
  });

  const steps: WorkflowStep[] = [
    {
      key: "planner",
      title: t("workflow.plan"),
      hint: t("workflow.planHint"),
      icon: ROLE_ICONS.planner,
      badge: t("access.read"),
      row: planner,
      options: (
        <>
          {forkPanel}
          {switchOption("autoStart", t("workflow.autoStart"), t("workflow.autoStartHint"))}
          {switchOption("planReview", t("workflow.planReview"), t("workflow.planReviewHint"))}
        </>
      ),
      // A started planner's instructions were set when it was created: the field only serves a new one.
      advanced: running ? undefined : instructionsField("planner"),
      advancedChanged: ownInstructions("planner"),
    },
    {
      key: "implementer",
      title: t("workflow.implement"),
      hint: t("workflow.implementHint"),
      icon: ROLE_ICONS.implementer,
      badge: t("access.write"),
      row: implementer,
      options: (
        <>
          {implementerSameAsPlanner ? quotaWarning(t("workflow.sameModelWarning")) : null}
          {parallelOption}
        </>
      ),
      advanced: (
        <>
          {switchOption("escalate", t("workflow.escalate"), t("workflow.escalateHint"))}
          {switchOption("runVerifyCommand", t("workflow.runVerifyCommand"), t("workflow.runVerifyCommandHint"))}
          <OptionRow {...option("scopeEnforcement")} label={t("workflow.scopeEnforcement")} hint={t("workflow.scopeEnforcementHint")} stacked>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {SCOPE_ENFORCEMENTS.map((mode) => (
                <ChoiceChip
                  key={mode}
                  theme={theme}
                  label={scopeChipLabel(mode)}
                  accessibilityLabel={`${t("workflow.scopeEnforcement")}: ${scopeChipLabel(mode)}`}
                  selected={workflow.scopeEnforcement === mode}
                  onPress={() => set("scopeEnforcement", mode)}
                />
              ))}
            </View>
          </OptionRow>
          {tokenOption("maxTaskTokens", [0, 100_000, 250_000, 500_000, 1_000_000], t("workflow.maxTaskTokensHint"))}
          {fallbacksField("implementer")}
          {instructionsField("implementer")}
        </>
      ),
      advancedChanged:
        overridden("escalate", "runVerifyCommand", "scopeEnforcement", "maxTaskTokens") ||
        ownFallbacks("implementer") ||
        ownInstructions("implementer"),
    },
    {
      key: "reviewer",
      title: t("workflow.review"),
      hint: t("workflow.reviewHint"),
      icon: ROLE_ICONS.reviewer,
      badge: t("access.read"),
      // The planner reviewing needs no reviewer of its own: its model is the planner's, above.
      // The planner reviewing needs no reviewer of its own, unless the plan or the whole change is reviewed too.
      row: workflow.reviewBy === "planner" && !workflow.planReview && !workflow.finalReview ? undefined : reviewer,
      toggle: <OptionSwitch theme={theme} label={t("workflow.reviewTasks")} value={workflow.review} onChange={(value) => set("review", value)} />,
      off: workflow.review ? undefined : { note: t("workflow.reviewOffHint") },
      options: (
        <>
          {workflow.review && workflow.reviewBy === "planner"
            ? quotaWarning(t("workflow.plannerReviewQuotaWarning"))
            : workflow.review && reviewerSameAsPlanner
              ? quotaWarning(t("workflow.sameModelWarning"))
              : null}
          <OptionRow
            {...option("reviewBy")}
            label={t("workflow.whoReviews")}
            hint={t(workflow.reviewBy === "planner" ? "workflow.reviewByPlannerHint" : "workflow.reviewByReviewerHint")}
            stacked
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {(["planner", "reviewer"] as const).map((by) => (
                <ChoiceChip
                  key={by}
                  theme={theme}
                  label={t(by === "planner" ? "workflow.reviewByPlanner" : "workflow.reviewByReviewer")}
                  selected={workflow.reviewBy === by}
                  onPress={() => set("reviewBy", by)}
                />
              ))}
            </View>
          </OptionRow>
          <OptionRow {...option("fixRounds")} label={t("workflow.fixRounds")} hint={t("workflow.fixRoundsHint")}>
            <Stepper
              theme={theme}
              label={t("workflow.fixRounds")}
              value={workflow.fixRounds}
              min={0}
              max={MAX_FIX_ROUNDS}
              onChange={(value) => set("fixRounds", value)}
            />
          </OptionRow>
          {/* The planner reviewing goes on in its own conversation: a fresh reviewer each round does not apply. */}
          {workflow.reviewBy === "planner" ? null : switchOption("freshReviewer", t("workflow.freshReviewer"), t("workflow.freshReviewerHint"))}
        </>
      ),
      advanced: (
        <>
          {workflow.reviewBy === "reviewer" ? fallbacksField("reviewer") : null}
          {instructionsField("reviewer")}
        </>
      ),
      advancedChanged: ownFallbacks("reviewer") || ownInstructions("reviewer"),
    },
    {
      key: "delivery",
      title: t("workflow.delivery"),
      hint: t("workflow.deliveryHint"),
      icon: "Send",
      // The choices, then what the picked one does.
      options: (
        <>
          <DeliveryChoice theme={theme} value={workflow.delivery} onChange={(value) => set("delivery", value)} />
          <OptionRow {...option("delivery")} label={deliveryLabel(t, workflow.delivery)} hint={deliveryHint(t, workflow.delivery)}>
            {null}
          </OptionRow>
          {switchOption("finalReview", t("workflow.finalReview"), t("workflow.finalReviewHint"))}
        </>
      ),
      advancedChanged: overridden("integrationVerifyCommand"),
      advanced: (
        <>
          <CommandField
            key={`${team.preset ?? "custom"}-${defaults.integrationVerifyCommand}`}
            theme={theme}
            label={t("workflow.integrationVerifyCommand")}
            hint={t("workflow.integrationVerifyCommandHint")}
            placeholder={t("workflow.integrationVerifyCommandPlaceholder")}
            value={workflow.integrationVerifyCommand}
            isDefault={team.workflow.integrationVerifyCommand === undefined}
            onReset={() => reset("integrationVerifyCommand")}
            onSave={(value) =>
              value === defaults.integrationVerifyCommand
                ? reset("integrationVerifyCommand")
                : set("integrationVerifyCommand", value)
            }
          />
        </>
      ),
    },
    executionStep(true),
  ];
  // The other ways of working's review: off by default, a read-only reviewer when on, its rounds and instructions.
  const companionReviewStep = (who: "lead" | "executor"): WorkflowStep => ({
    key: "companionReview",
    title: t("workflow.companionReview"),
    hint: t(who === "lead" ? "workflow.leadReviewHint" : "workflow.executorReviewHint"),
    icon: ROLE_ICONS.reviewer,
    badge: t("access.read"),
    // It reads the user's own checkout, so always read-only: no mode to pick.
    row: workflow.companionReview ? { ...reviewer, modes: undefined } : undefined,
    toggle: (
      <OptionSwitch
        theme={theme}
        label={t("workflow.companionReview")}
        value={workflow.companionReview}
        onChange={(value) => set("companionReview", value)}
      />
    ),
    off: workflow.companionReview ? undefined : { note: t(who === "lead" ? "workflow.leadReviewOff" : "workflow.executorReviewOff") },
    options: (
      <>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          {t(who === "lead" ? "workflow.leadReviewNote" : "workflow.executorReviewNote")}
        </Text>
        <OptionRow
          {...option("fixRounds")}
          label={t("workflow.companionFixRounds")}
          hint={t(who === "lead" ? "workflow.leadFixRoundsHint" : "workflow.executorFixRoundsHint")}
        >
          <Stepper
            theme={theme}
            label={t("workflow.companionFixRounds")}
            value={workflow.fixRounds}
            min={0}
            max={MAX_FIX_ROUNDS}
            onChange={(value) => set("fixRounds", value)}
          />
        </OptionRow>
      </>
    ),
    advanced: (
      <>
        {fallbacksField("reviewer")}
        {instructionsField("reviewer")}
      </>
    ),
    advancedChanged: ownFallbacks("reviewer") || ownInstructions("reviewer"),
  });
  // The lead pattern: the lead that plans and reviews, and the sidekick it hands bounded tasks to.
  const leadSteps: WorkflowStep[] = [
    {
      key: "lead",
      title: t("workflow.lead"),
      hint: t("workflow.leadHint"),
      icon: ROLE_ICONS.planner,
      badge: t("access.write"),
      row: { ...planner, key: "lead", title: t("workflow.lead"), hint: t("workflow.leadHint"), access: "write" },
      options: (
        <>
          {forkPanel}
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("workflow.leadNote")}</Text>
        </>
      ),
      advanced: instructionsField("lead"),
      advancedChanged: ownInstructions("lead"),
    },
    {
      key: "sidekick",
      title: t("workflow.sidekick"),
      hint: t("workflow.sidekickHint"),
      icon: ROLE_ICONS.implementer,
      badge: t("access.write"),
      row: {
        ...sidekickChoice,
        key: "sidekick",
        title: t("workflow.sidekick"),
        hint: t("workflow.sidekickHint"),
        // The default first, naming the model the engine will start: the settings' implementer, else the chef's.
        options: [sidekickDefault, ...sidekickChoice.options.filter((option) => option.id !== UNSET_ROLE)],
        current: team.sidekick ? sidekickChoice.current : sidekickDefault,
        // Effort and mode belong to a picked model: the default one runs with its own.
        levels: team.sidekick ? sidekickChoice.levels : [],
        levelNote: team.sidekick ? undefined : t("team.defaultEffort"),
        modes: team.sidekick ? sidekickChoice.modes : undefined,
      },
      options: (
        <>
          {sidekickSameAsLead ? quotaWarning(t("workflow.sameSidekickWarning")) : null}
          {parallelOption}
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("workflow.sidekickNote")}</Text>
        </>
      ),
      advanced: (
        <>
          {fallbacksField("implementer")}
          {instructionsField("sidekick")}
        </>
      ),
      advancedChanged: ownFallbacks("implementer") || ownInstructions("sidekick"),
    },
    companionReviewStep("lead"),
    executionStep(false),
  ];
  // The advisor pattern: two cards, the executor that does the work and the advisor it asks.
  const advisorSteps: WorkflowStep[] = [
    {
      key: "executor",
      title: t("workflow.executor"),
      hint: t("workflow.executorHint"),
      icon: ROLE_ICONS.implementer,
      badge: t("access.write"),
      row: { ...planner, key: "executor", title: t("workflow.executor"), hint: t("workflow.executorHint"), access: "write" },
      options: (
        <>
          {forkPanel}
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("workflow.executorNote")}</Text>
        </>
      ),
      advanced: instructionsField("executor"),
      advancedChanged: ownInstructions("executor"),
    },
    {
      key: "advisor",
      title: t("workflow.advisor"),
      hint: t("workflow.advisorHint"),
      icon: "Lightbulb",
      badge: t("access.read"),
      row: {
        ...advisorChoice,
        key: "advisor",
        title: t("workflow.advisor"),
        hint: t("workflow.advisorHint"),
        // The default first when the settings name a planner, whom an advisor left unset asks.
        options: [
          ...(roles?.planner ? [advisorDefault] : []),
          ...advisorChoice.options.filter((option) => option.id !== UNSET_ROLE),
        ],
        current: team.advisor ? advisorChoice.current : advisorDefault,
        levels: team.advisor ? advisorChoice.levels : [],
        levelNote: team.advisor ? undefined : t("team.defaultEffort"),
      },
      options: <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("workflow.advisorNote")}</Text>,
      advanced: (
        <>
          {fallbacksField("planner")}
          {instructionsField("advisor")}
        </>
      ),
      advancedChanged: ownFallbacks("planner") || ownInstructions("advisor"),
    },
    companionReviewStep("executor"),
    executionStep(false),
  ];
  return (
    <>
      <WorkflowPicker
        theme={theme}
        presets={presets}
        current={current.id}
        pattern={pattern}
        active={running ? pattern : null}
        modified={modified}
        saving={settings.status === "ready" && settings.saving}
        onPick={pick}
        onSave={save}
        onRestore={restore}
      />
      {switchTo ? (
        <View
          style={{
            gap: 10,
            padding: 14,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>{t("workflow.switchTitle", { name: presetName(switchTo) })}</Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("workflow.switchWarning")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              theme={theme}
              label={t(switchingPattern ? "workflow.switching" : "workflow.switchConfirm")}
              disabled={switchingPattern}
              onPress={() => void confirmSwitch(switchTo)}
            />
            <Button theme={theme} tone="secondary" label={t("workflow.switchCancel")} disabled={switchingPattern} onPress={() => setSwitchTo(null)} />
          </View>
        </View>
      ) : null}
      <WorkflowEditor steps={pattern === "advisor" ? advisorSteps : pattern === "lead" ? leadSteps : steps} theme={theme} />
    </>
  );
}

/**
 * A chef's or an executor's mode: one that writes stays, the user's choice. A planner's read-only mode gives way to
 * the mode the composer had before orchestration, else its provider's writing mode.
 */
async function writingMode(
  paseo: ReturnType<typeof usePaseo>,
  composer: PluginComposer,
  previous: string | null,
  provider = composer.agent.provider,
): Promise<void> {
  if (!provider) return;
  const providerChanged = provider !== composer.agent.provider;
  const modes = (await paseo.providers.listModes(provider)).modes ?? [];
  const mode = pickWritingMode(modes, providerChanged ? null : composer.agent.mode, providerChanged ? null : previous);
  if (mode && (providerChanged || mode !== composer.agent.mode)) await composer.setMode(mode);
}

/**
 * A planner's mode when using `delegate`: real read-only when available, else asking mode (never Antigravity `/plan`
 * macro or writing/dangerous modes in the user's checkout).
 */
async function planningMode(
  paseo: ReturnType<typeof usePaseo>,
  composer: PluginComposer,
  provider = composer.agent.provider,
): Promise<void> {
  if (!provider) return;
  const providerChanged = provider !== composer.agent.provider;
  const modes = (await paseo.providers.listModes(provider)).modes ?? [];
  const readOnly = pickReadOnlyMode(modes, provider);
  if (readOnly) {
    if (providerChanged || readOnly !== composer.agent.mode) await composer.setMode(readOnly);
    return;
  }
  const currentMode = !providerChanged ? modes.find((entry) => entry.id === composer.agent.mode) : undefined;
  const asking = askingModeOf(modes);
  if (!asking) return;
  if (providerChanged || !currentMode || isPromptPlanMode(provider, currentMode) || !isReadOnlyMode(currentMode)) {
    if (providerChanged || asking !== composer.agent.mode) await composer.setMode(asking);
  }
}

/** The planner a workflow can set: a draft's; a running agent keeps its model, so none. */
function plannerOf(composer: PluginComposer) {
  return composer.context === "agent" ? null : composer.agent;
}

/** A model of another provider picked for a started conversation, which opens a new conversation with it. */
interface OtherProviderModel {
  provider: string;
  model: string;
  thinking: string | null;
  label: string;
}

/** The planner is the composer's own model: its row drives the composer's pickers. */
function usePlannerRow(
  composer: PluginComposer,
  paseo: ReturnType<typeof usePaseo>,
  profiles: Profile[],
  catalog: ModelCatalog,
  t: Translate,
  pattern: "delegate" | "advisor" | "lead",
  onOtherProvider?: (model: OtherProviderModel) => void,
): TeamRow {
  const { provider, model, thinking } = composer.agent;
  const running = composer.context === "agent";
  const levels = useThinkingLevels(provider, model);
  let current: ModelOption | null = null;
  if (provider && model) current = catalog.describeRef(modelRef(provider, model));
  else if (provider) current = { id: provider, label: t("editor.defaultModel"), detail: provider };
  return {
    key: "planner",
    title: t("role.planner"),
    hint: t("roleHint.composerPlanner"),
    icon: ROLE_ICONS.planner,
    access: "read",
    // Every model of every provider, always: in a started conversation, another provider's opens a new one.
    options: catalog.options("write"),
    menuLoading: catalog.loading,
    menuError: catalog.error,
    current,
    onSelect: async (option) => {
      // A profile brings its reasoning level along; a bare model keeps the composer's.
      const picked = resolveProfile(profiles, option.id);
      if (!picked) return;
      // Paseo keeps a started conversation on its provider: the dialog offers a new conversation with that model.
      if (running && picked.provider !== provider) {
        onOtherProvider?.({ provider: picked.provider, model: picked.model, thinking: picked.thinking ?? null, label: option.label });
        return;
      }
      const providerChanged = picked.provider !== provider;
      if (providerChanged) await composer.setProvider(picked.provider);
      await composer.setModel(picked.model);
      if (picked.thinking) await composer.setThinking(picked.thinking);
      if (providerChanged) {
        if (pattern === "delegate") await planningMode(paseo, composer, picked.provider);
        else await writingMode(paseo, composer, null, picked.provider);
      }
    },
    levels,
    level: thinking,
    levelIsDefault: thinking === null,
    onLevel: (level) => composer.setThinking(level),
  };
}

/** The implementer or the reviewer: any model of the host, or the default team. */
function useTeamRow(
  role: TeamRole,
  team: ComposerTeam,
  change: (edit: (current: ComposerTeam) => ComposerTeam) => Promise<void>,
  profiles: Profile[],
  catalog: ModelCatalog,
  t: Translate,
): TeamRow {
  const choice = team[role];
  const update = (next: RoleChoice | null) => change((current) => ({ ...current, [role]: next }));
  const row = useRoleRow(role, { profiles, catalog, choice, onChange: update });
  const fallback = teamDefault(t);
  return {
    ...row,
    // The default team already stands for a role left unset: one entry per id.
    options: [fallback, ...row.options.filter((option) => option.id !== UNSET_ROLE)],
    current: choice ? row.current : fallback,
    onSelect: (option) =>
      update(option.id === TEAM_DEFAULT_ID ? null : { profile: option.id, thinking: null, mode: modeForNewModel(choice?.mode) }),
    levels: choice ? row.levels : [],
    levelNote: choice ? undefined : t("team.defaultEffort"),
  };
}

/**
 * A role a phone shows pickers for, as rows of the composer's overflow sheet: the ones the conversation's way of
 * working uses. A sidekick writes like an implementer; an advisor reads like a planner.
 */
type CompactRole = TeamRole | "sidekick" | "advisor";
const COMPACT_AS: Record<CompactRole, Role> = { implementer: "implementer", reviewer: "reviewer", sidekick: "implementer", advisor: "planner" };

/** The roles each way of working picks a model for beside the composer's own; a reviewer only once it is on. */
function compactRolesOf(pattern: Pattern, companionReview: boolean): CompactRole[] {
  if (pattern === "lead") return companionReview ? ["sidekick", "reviewer"] : ["sidekick"];
  if (pattern === "advisor") return companionReview ? ["advisor", "reviewer"] : ["advisor"];
  return ["implementer", "reviewer"];
}

function compactTitle(t: Translate, role: CompactRole): string {
  if (role === "sidekick") return t("workflow.sidekick");
  if (role === "advisor") return t("workflow.advisor");
  return t(`role.${role}`);
}

function useCompactRole(role: CompactRole, layout: PluginComposerItemProps["layout"]) {
  const composer = useComposer();
  const { locale } = useText();
  const settings = useSettings(orchestratorSettings);
  const team = composerTeamOf(composer.agent.metadata);
  const values = settings.status === "ready" ? settings.values : null;
  const profiles = values?.profiles ?? [];
  // A started conversation keeps its way of working; a draft takes the one its team or the settings set.
  const workflow = values && team ? workflowOf(values, team.workflow) : null;
  const pattern = composer.context === "agent" ? patternOf(composer.agent.metadata) : (workflow?.pattern ?? "delegate");
  const shown = layout.compact && team !== null && workflow !== null && compactRolesOf(pattern, workflow.companionReview).includes(role);
  const choice = team?.[role] ?? null;
  const profile = choice ? resolveProfile(profiles, choice.profile) : undefined;
  const update = (next: RoleChoice | null) => (team ? saveTeam(composer, { ...team, [role]: next }, locale) : Promise.resolve());
  return { composer, values, team, shown, pattern, profiles, choice, profile, update };
}

/** Phones: a role's model, as a row of the composer's overflow sheet. */
function CompactProfileSelect({ role, layout }: { role: CompactRole; layout: PluginComposerItemProps["layout"] }) {
  const { t } = useText();
  const { composer, values, shown, profiles, choice, update } = useCompactRole(role, layout);
  const catalog = useModelCatalog(profiles);
  if (!shown) return null;
  const lead = composer.agent.provider && composer.agent.model ? catalog.describeRef(modelRef(composer.agent.provider, composer.agent.model)).label : undefined;
  // What a role left unset runs with: the default team, or the sidekick's and the advisor's own defaults.
  const unset =
    role === "sidekick"
      ? sidekickDefaultOption(t, catalog, values?.roles.implementer ?? UNSET_ROLE, lead)
      : role === "advisor"
        ? advisorDefaultOption(t, catalog, values?.roles.planner ?? UNSET_ROLE)
        : teamDefault(t);
  const options = [unset, ...catalog.options(MENU_ACCESS[COMPACT_AS[role]])];
  // A stored choice that no longer resolves shows as such, not as the default team.
  const current = choice ? catalog.describeRef(choice.profile) : undefined;
  if (current && !options.some((option) => option.id === current.id)) options.push(current);
  const short = role === "implementer" || role === "reviewer" ? t(`roleShort.${role}`) : compactTitle(t, role);
  return (
    <Select
      title={compactTitle(t, role)}
      icon={role === "advisor" ? "Lightbulb" : ROLE_ICONS[COMPACT_AS[role]]}
      value={current?.id ?? TEAM_DEFAULT_ID}
      options={options.map((option) => ({
        value: option.id,
        label: t("team.compactOption", { role: short, model: option.label }),
        description: option.group ? `${option.group} · ${option.detail}` : option.detail,
      }))}
      onValueChange={({ value }) =>
        update(value === TEAM_DEFAULT_ID ? null : { profile: value, thinking: null, mode: modeForNewModel(choice?.mode) })
      }
    />
  );
}

/** Phones: a picked model's reasoning, as a row of the composer's overflow sheet. */
function CompactThinkingSelect({ role, layout }: { role: CompactRole; layout: PluginComposerItemProps["layout"] }) {
  const { t } = useText();
  const { shown, choice, profile, update } = useCompactRole(role, layout);
  const levels = useThinkingLevels(profile?.provider, profile?.model);
  const choices = useThinkingChoices(levels, profile?.thinking);
  if (!shown || !choice || levels.length === 0) return null;
  return (
    <Select
      title={t(`roleThinking.${role}`)}
      icon="Brain"
      value={choice.thinking ?? ""}
      options={choices}
      onValueChange={({ value }) => update({ ...choice, thinking: value || null })}
    />
  );
}

/**
 * Phones: a picked model's mode, as a row of the composer's overflow sheet. Only for the roles that pick one: the
 * implementer, the sidekick, and the reviewer of a planned run; the others always read.
 */
function CompactModeSelect({ role, layout }: { role: "implementer" | "reviewer" | "sidekick"; layout: PluginComposerItemProps["layout"] }) {
  const { t } = useText();
  const paseo = usePaseo();
  const { shown, pattern, choice, profile, update } = useCompactRole(role, layout);
  const modes = useQuery({ ...hostQueries.modes(paseo, profile?.provider ?? ""), enabled: Boolean(profile) });
  const all = modes.data ?? [];
  // A run works unattended: only the modes that act without asking are offered, each once.
  const acting = all.filter((mode) => !isReadOnlyMode(mode) && isDangerousMode(mode));
  if (!shown || !choice || all.length === 0 || (role === "reviewer" && pattern !== "delegate")) return null;
  const access = ROLE_ACCESS[COMPACT_AS[role]];
  const autoId = (access === "write" ? profile?.writeMode : profile?.readMode) ?? defaultModeOf(all, access);
  const fullId = fullAccessMode(all);
  const auto = modeLabel(all, autoId);
  const full = modeLabel(all, fullId);
  // The default's chip stands for the mode it resolves to; a stored mode no longer offered stays listed.
  const value = choice.mode === autoId || (choice.mode === FULL_ACCESS && fullId === autoId) ? "" : (choice.mode ?? "");
  const stored =
    value !== "" && value !== FULL_ACCESS && !acting.some((mode) => mode.id === value)
      ? [{ value, label: modeLabel(all, value) ?? value }]
      : [];
  return (
    <Select
      title={t(`roleMode.${role}`)}
      icon="Shield"
      value={value}
      options={[
        { value: "", label: auto ? t("editor.modeAutoWith", { mode: auto }) : t("editor.modeAuto") },
        ...(fullId !== undefined && fullId === autoId
          ? []
          : [{ value: FULL_ACCESS, label: full ? t("editor.modeFullWith", { mode: full }) : t("editor.modeFull") }]),
        ...acting.filter((mode) => mode.id !== autoId && mode.id !== fullId).map((mode) => ({ value: mode.id, label: mode.label })),
        ...stored,
      ]}
      onValueChange={({ value }) => update({ ...choice, mode: value || null })}
    />
  );
}

export const CompactImplementerMode = ({ layout }: PluginComposerItemProps) => <CompactModeSelect role="implementer" layout={layout} />;
export const CompactReviewerMode = ({ layout }: PluginComposerItemProps) => <CompactModeSelect role="reviewer" layout={layout} />;

export const CompactImplementerSelect = ({ layout }: PluginComposerItemProps) => (
  <CompactProfileSelect role="implementer" layout={layout} />
);
export const CompactImplementerThinking = ({ layout }: PluginComposerItemProps) => (
  <CompactThinkingSelect role="implementer" layout={layout} />
);
export const CompactReviewerSelect = ({ layout }: PluginComposerItemProps) => (
  <CompactProfileSelect role="reviewer" layout={layout} />
);
export const CompactReviewerThinking = ({ layout }: PluginComposerItemProps) => (
  <CompactThinkingSelect role="reviewer" layout={layout} />
);
export const CompactSidekickSelect = ({ layout }: PluginComposerItemProps) => <CompactProfileSelect role="sidekick" layout={layout} />;
export const CompactSidekickThinking = ({ layout }: PluginComposerItemProps) => <CompactThinkingSelect role="sidekick" layout={layout} />;
export const CompactSidekickMode = ({ layout }: PluginComposerItemProps) => <CompactModeSelect role="sidekick" layout={layout} />;
export const CompactAdvisorSelect = ({ layout }: PluginComposerItemProps) => <CompactProfileSelect role="advisor" layout={layout} />;
export const CompactAdvisorThinking = ({ layout }: PluginComposerItemProps) => <CompactThinkingSelect role="advisor" layout={layout} />;
