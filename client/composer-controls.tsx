import {
  type PluginComposer,
  type PluginComposerItemProps,
  useComposer,
  usePaseo,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import { switchPattern } from "../shared/run";
import { Action, Select, Toggle, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { errorMessage } from "../shared/format";
import {
  askingModeOf,
  defaultModeOf,
  FULL_ACCESS,
  fullAccessMode,
  isDangerousMode,
  isReadOnlyMode,
  modeForNewModel,
  pickMode,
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
  SWITCH_KEY,
  MENU_ACCESS,
  ROLE_ACCESS,
  workflowOf,
  UNSET_ROLE,
  type ComposerTeam,
  type Profile,
  type RoleChoice,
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
import { builtInWorkflowText, deliveryHint, deliveryLabel, workflowSteps } from "./presentation";
import { WorkflowPicker } from "./workflow-picker";
import {
  DeliveryChoice,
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
  const enabled = team !== null;
  // A chef or an executor writes code: only a planner is held to read-only. A draft that picks no way of working
  // takes the settings'.
  const defaultPattern = settings.status === "ready" ? settings.values.pattern : "lead";
  const pattern = composer.context === "agent" ? patternOf(composer.agent.metadata) : (team?.workflow.pattern ?? defaultPattern);
  const plans = enabled && pattern === "delegate";

  // Another model, or another mode picked by hand, must not leave the planner able to write.
  useEffect(() => {
    if (!plans || !readOnlyMode || composer.agent.mode === readOnlyMode) return;
    void composer
      .setMode(readOnlyMode)
      .catch((error: unknown) => toast.error(t("team.readOnlyNotApplied", { error: errorMessage(error) })));
  }, [plans, readOnlyMode, composer.agent.mode, composer, toast, t]);

  if (composer.context === "agent") return null;
  return (
    <Toggle
      title={t("team.toggle")}
      icon="Workflow"
      value={enabled}
      disabled={settings.status !== "ready"}
      onValueChange={async ({ value }) => {
        if (!value) {
          await saveTeam(composer, null, locale);
          if (!team?.previousMode) return;
          await composer
            .setMode(team.previousMode)
            .catch((error: unknown) => toast.error(t("team.modeNotRestored", { error: errorMessage(error) })));
          return;
        }
        if (settings.status !== "ready") return;
        if (!provider) throw new Error(t("team.pickPlannerFirst"));
        // Any provider can plan: without a read-only mode, it plans in a mode that asks before acting. A chef or an
        // executor keeps the mode it has.
        const modes = (await paseo.providers.listModes(provider)).modes ?? [];
        const planning = settings.values.pattern === "delegate";
        const mode = planning ? (pickMode(modes, "read") ?? askingModeOf(modes)) : null;
        if (planning && !mode) throw new Error(t("team.noReadOnlyMode", { provider }));
        // Both roles start on the default team, which a repository's team file can set.
        await saveTeam(
          composer,
          { implementer: null, reviewer: null, advisor: null, sidekick: null, workflow: {}, preset: null, previousMode: composer.agent.mode, locale },
          locale,
        );
        if (mode) await composer.setMode(mode);
      }}
    />
  );
}

/**
 * Wide layouts: one "Workflow" control that opens every step, planner included, in a wide dialog. Its label
 * reads the workflow at a glance: "Workflow: Plan → Code → Review → PR", or the name of the one picked.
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
  const steps = workflowSteps(t, workflow);
  // The default workflow's button reads its steps; any other picked one, its name first.
  const shown = [...BUILT_IN_WORKFLOWS, ...settings.values.workflows].find(
    (preset) => preset.id === team.preset,
  );
  const label = shown ? (builtInWorkflowText(t, shown.id)?.name ?? shown.label) : "";
  const name = shown && holdsPreset(shown, team, plannerOf(composer)) ? label : `${label}*`;
  // A way of working reads as its own name: "Lead + sidekick", not "Lead + sidekick: Lead + sidekick".
  const title = !shown ? t("workflow.button", { steps }) : label === steps ? name : t("workflow.buttonNamed", { name, steps });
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
        <Text style={{ color: theme.colors.foregroundMuted }}>{t("workflow.intro")}</Text>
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
  const pending = useRef(0);
  if (pending.current === 0 && JSON.stringify(team) !== stored.current) latest.current = team;
  stored.current = JSON.stringify(team);
  const change = (edit: (current: ComposerTeam) => ComposerTeam) => {
    const next = edit(latest.current);
    latest.current = next;
    pending.current += 1;
    return saveTeam(composer, next, locale).finally(() => {
      pending.current -= 1;
    });
  };
  // A running conversation keeps the pattern it was created with; a draft takes the one picked here.
  const running = composer.context === "agent";
  const pattern = running ? patternOf(composer.agent.metadata) : { ...defaults, ...team.workflow }.pattern;
  const advising = pattern !== "delegate";
  // The advisor pattern's executor writes code, so any provider can be it; a planner needs a read-only mode.
  const planner = usePlannerRow(composer, profiles, catalog, t, advising ? "write" : "read");
  const sidekickChoice = useRoleRow("implementer", {
    profiles,
    catalog,
    choice: team.sidekick ?? { profile: UNSET_ROLE, thinking: null, mode: null },
    onChange: (choice) => change((current) => ({ ...current, sidekick: choice.profile === UNSET_ROLE ? null : choice })),
  });
  const advisorChoice = useRoleRow("planner", {
    profiles,
    catalog,
    choice: team.advisor ?? { profile: UNSET_ROLE, thinking: null, mode: null },
    onChange: (choice) => change((current) => ({ ...current, advisor: choice.profile === UNSET_ROLE ? null : choice })),
    composerPlanner: false,
  });
  const implementer = useTeamRow("implementer", team, change, profiles, catalog, t);
  const reviewer = useTeamRow("reviewer", team, change, profiles, catalog, t);

  // As the server reads it: the conversation's options on the defaults, instructions merged role by role.
  const workflow = { ...defaults, ...team.workflow, instructions: { ...defaults.instructions, ...team.workflow.instructions } };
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
  const instructionsField = (role: "planner" | "implementer" | "reviewer") => (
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

  // The named workflows: the default one, which follows the settings, then the ones saved under a name.
  const saved = settings.status === "ready" ? settings.values.workflows : [];
  const presets = [...BUILT_IN_WORKFLOWS, ...saved];
  // None picked: the built-in one of the settings' way of working.
  const current =
    presets.find((preset) => preset.id === team.preset) ??
    BUILT_IN_WORKFLOWS.find((preset) => preset.workflow.pattern === defaults.pattern) ??
    DEFAULT_WORKFLOW;
  // Planner switches run one after the other: a quick second pick must not interleave with the first.
  const switching = useRef<Promise<void>>(Promise.resolve());
  // A started conversation can switch to another way of working, once the user has read what it costs.
  const [switchTo, setSwitchTo] = useState<WorkflowPreset | null>(null);
  const [switchingPattern, setSwitchingPattern] = useState(false);
  const switchRpc = useRpc(switchPattern);
  const confirmSwitch = async (preset: WorkflowPreset) => {
    const target = preset.workflow.pattern ?? defaults.pattern;
    setSwitchingPattern(true);
    try {
      await change((current) => applyPreset(current, preset));
      // The mode goes with the role: a planner reads, an executor or a lead writes.
      const provider = composer.agent.provider;
      if (provider) {
        const modes = (await paseo.providers.listModes(provider)).modes ?? [];
        const previous = team.previousMode && modes.some((mode) => mode.id === team.previousMode) ? team.previousMode : null;
        const mode =
          target === "delegate"
            ? (pickMode(modes, "read") ?? askingModeOf(modes))
            : (previous ?? pickMode(modes, "write") ?? defaultModeOf(modes, "write"));
        if (mode && mode !== composer.agent.mode) await composer.setMode(mode);
      }
      const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      await composer.setMetadata({ [SWITCH_KEY]: nonce });
      await switchRpc({ nonce, pattern: target, locale });
      setSwitchTo(null);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSwitchingPattern(false);
    }
  };
  const pick = (preset: WorkflowPreset) => {
    // A workflow saved without a way of working keeps the one this conversation has.
    const pattern = preset.workflow.pattern ?? (running ? patternOf(composer.agent.metadata) : defaults.pattern);
    // Another way of working in a started conversation: asked first, since the conversation loses its cache.
    if (running && pattern !== patternOf(composer.agent.metadata)) {
      setSwitchTo(preset);
      return;
    }
    setSwitchTo(null);
    apply((current) => applyPreset(current, preset));
    // The executor writes: it gets back the mode the composer had, or its provider's writing mode.
    const provider = composer.agent.provider;
    if (pattern !== "delegate" && !running && provider) {
      void (async () => {
        const modes = (await paseo.providers.listModes(provider)).modes ?? [];
        const previous = team.previousMode && modes.some((mode) => mode.id === team.previousMode) ? team.previousMode : null;
        const mode = previous ?? pickMode(modes, "write") ?? defaultModeOf(modes, "write");
        if (mode) await composer.setMode(mode);
      })().catch((error: unknown) => toast.error(errorMessage(error)));
    }
    const picked = preset.planner ? resolveProfile(profiles, preset.planner.profile) : undefined;
    // A running agent keeps its model; a draft takes the workflow's planner, its reasoning included.
    if (!picked || composer.context === "agent") return;
    switching.current = switching.current
      .then(async () => {
        if (picked.provider !== composer.agent.provider) await composer.setProvider(picked.provider);
        await composer.setModel(picked.model);
        const thinking = preset.planner?.thinking ?? picked.thinking;
        if (thinking) await composer.setThinking(thinking);
      })
      .catch((error: unknown) => toast.error(errorMessage(error)));
  };
  const save = (label: string) => {
    if (settings.status !== "ready" || settings.saving) return;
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
    void settings.save({ ...values, workflows }, revision).then((stored) => {
      if (stored) apply((current) => ({ ...current, preset: id }));
      else toast.error(t("workflow.saveFailed", { error: settings.saveError ?? "" }));
    });
  };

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
          <OptionRow {...option("autoStart")} label={t("workflow.autoStart")} hint={t("workflow.autoStartHint")}>
            <OptionSwitch theme={theme} value={workflow.autoStart} onChange={(value) => set("autoStart", value)} />
          </OptionRow>
          <OptionRow {...option("planReview")} label={t("workflow.planReview")} hint={t("workflow.planReviewHint")}>
            <OptionSwitch theme={theme} value={workflow.planReview} onChange={(value) => set("planReview", value)} />
          </OptionRow>
          {/* A started planner's instructions were set when it was created: the field only serves a new one. */}
          {running ? null : instructionsField("planner")}
        </>
      ),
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
          <OptionRow {...option("parallel")} label={t("workflow.parallel")}>
            <Stepper
              theme={theme}
              label={t("workflow.parallel")}
              value={workflow.parallel}
              min={1}
              max={MAX_PARALLEL}
              onChange={(value) => set("parallel", value)}
            />
          </OptionRow>
          <OptionRow {...option("escalate")} label={t("workflow.escalate")} hint={t("workflow.escalateHint")}>
            <OptionSwitch theme={theme} value={workflow.escalate} onChange={(value) => set("escalate", value)} />
          </OptionRow>
          {instructionsField("implementer")}
        </>
      ),
    },
    {
      key: "reviewer",
      title: t("workflow.review"),
      hint: t("workflow.reviewHint"),
      icon: ROLE_ICONS.reviewer,
      badge: t("access.read"),
      // The planner reviewing needs no reviewer of its own: its model is the planner's, above.
      row: workflow.reviewBy === "planner" ? undefined : reviewer,
      toggle: <OptionSwitch theme={theme} value={workflow.review} onChange={(value) => set("review", value)} />,
      off: workflow.review ? undefined : { note: t("workflow.reviewOffHint") },
      options: (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {(["reviewer", "planner"] as const).map((by) => (
              <ChoiceChip
                key={by}
                theme={theme}
                label={t(by === "planner" ? "workflow.reviewByPlanner" : "workflow.reviewByReviewer")}
                selected={workflow.reviewBy === by}
                onPress={() => set("reviewBy", by)}
              />
            ))}
          </View>
          <OptionRow
            {...option("reviewBy")}
            label={t(workflow.reviewBy === "planner" ? "workflow.reviewByPlanner" : "workflow.reviewByReviewer")}
            hint={t(workflow.reviewBy === "planner" ? "workflow.reviewByPlannerHint" : "workflow.reviewByReviewerHint")}
          >
            {null}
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
          <OptionRow {...option("freshReviewer")} label={t("workflow.freshReviewer")} hint={t("workflow.freshReviewerHint")}>
            <OptionSwitch theme={theme} value={workflow.freshReviewer} onChange={(value) => set("freshReviewer", value)} />
          </OptionRow>
          {instructionsField("reviewer")}
        </>
      ),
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
          <OptionRow {...option("finalReview")} label={t("workflow.finalReview")} hint={t("workflow.finalReviewHint")}>
            <OptionSwitch theme={theme} value={workflow.finalReview} onChange={(value) => set("finalReview", value)} />
          </OptionRow>
        </>
      ),
    },
  ];
  // The lead pattern: the lead that plans and reviews, and the sidekick it hands bounded tasks to.
  const leadSteps: WorkflowStep[] = [
    {
      key: "lead",
      title: t("workflow.lead"),
      hint: t("workflow.leadHint"),
      icon: ROLE_ICONS.planner,
      badge: t("access.write"),
      row: { ...planner, key: "lead", title: t("workflow.lead"), hint: t("workflow.leadHint"), access: "write" },
      options: <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("workflow.leadNote")}</Text>,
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
        options: sidekickChoice.options.filter((option) => option.id !== UNSET_ROLE),
        current: team.sidekick ? sidekickChoice.current : { id: UNSET_ROLE, label: t("workflow.sidekickDefault"), detail: t("workflow.sidekickDefaultDetail") },
      },
      options: <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("workflow.sidekickNote")}</Text>,
    },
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
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          {t("workflow.executorNote")}
        </Text>
      ),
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
        options: advisorChoice.options.filter((option) => option.id !== UNSET_ROLE),
        current: team.advisor ? advisorChoice.current : { id: UNSET_ROLE, label: t("workflow.chooseAdvisor"), detail: "" },
      },
      options: <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("workflow.advisorNote")}</Text>,
    },
  ];
  return (
    <>
      <WorkflowPicker
        theme={theme}
        presets={presets}
        current={current.id}
        modified={!holdsPreset(current, team, plannerOf(composer))}
        saving={settings.status === "ready" && settings.saving}
        onPick={pick}
        onSave={save}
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
          <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>{t("workflow.switchTitle", { name: builtInWorkflowText(t, switchTo.id)?.name ?? switchTo.label })}</Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("workflow.switchWarning")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              theme={theme}
              label={t("workflow.switchConfirm")}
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

/** The planner a workflow can set: a draft's; a running agent keeps its model, so none. */
function plannerOf(composer: PluginComposer) {
  return composer.context === "agent" ? null : composer.agent;
}

/** The planner is the composer's own model: its row drives the composer's pickers. */
function usePlannerRow(
  composer: PluginComposer,
  profiles: Profile[],
  catalog: ModelCatalog,
  t: Translate,
  access: "read" | "write" = "read",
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
    // Every model of the host, always.
    options: catalog.options("write"),
    current,
    onSelect: async (option) => {
      // A profile brings its reasoning level along; a bare model keeps the composer's.
      const picked = resolveProfile(profiles, option.id);
      if (!picked) return;
      // Paseo keeps a started conversation on its provider: say how to get the model picked.
      if (running && picked.provider !== provider) throw new Error(t("editor.otherProviderNewConversation", { model: option.label }));
      if (picked.provider !== provider) await composer.setProvider(picked.provider);
      await composer.setModel(picked.model);
      if (picked.thinking) await composer.setThinking(picked.thinking);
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

function useCompactRole(role: TeamRole) {
  const composer = useComposer();
  const { locale } = useText();
  const settings = useSettings(orchestratorSettings);
  const team = composerTeamOf(composer.agent.metadata);
  const profiles = settings.status === "ready" ? settings.values.profiles : [];
  const choice = team?.[role] ?? null;
  const profile = choice ? resolveProfile(profiles, choice.profile) : undefined;
  const update = (next: RoleChoice | null) => (team ? saveTeam(composer, { ...team, [role]: next }, locale) : Promise.resolve());
  return { team, profiles, choice, profile, update };
}

/** Phones: the implementer's or reviewer's model, as a row of the composer's overflow sheet. */
function CompactProfileSelect({ role, layout }: { role: TeamRole; layout: PluginComposerItemProps["layout"] }) {
  const { t } = useText();
  const { team, profiles, choice, update } = useCompactRole(role);
  const catalog = useModelCatalog(profiles);
  if (!team || !layout.compact) return null;
  const options = [teamDefault(t), ...catalog.options(MENU_ACCESS[role])];
  // A stored choice that no longer resolves shows as such, not as the default team.
  const current = choice ? catalog.describeRef(choice.profile) : undefined;
  if (current && !options.some((option) => option.id === current.id)) options.push(current);
  return (
    <Select
      title={t(`role.${role}`)}
      icon={ROLE_ICONS[role]}
      value={current?.id ?? TEAM_DEFAULT_ID}
      options={options.map((option) => ({
        value: option.id,
        label: t("team.compactOption", { role: t(`roleShort.${role}`), model: option.label }),
        description: option.group ? `${option.group} · ${option.detail}` : option.detail,
      }))}
      onValueChange={({ value }) =>
        update(value === TEAM_DEFAULT_ID ? null : { profile: value, thinking: null, mode: modeForNewModel(choice?.mode) })
      }
    />
  );
}

/** Phones: the implementer's or reviewer's reasoning, as a row of the composer's overflow sheet. */
function CompactThinkingSelect({ role, layout }: { role: TeamRole; layout: PluginComposerItemProps["layout"] }) {
  const { t } = useText();
  const { team, choice, profile, update } = useCompactRole(role);
  const levels = useThinkingLevels(profile?.provider, profile?.model);
  const choices = useThinkingChoices(levels, profile?.thinking);
  if (!team || !choice || !layout.compact || levels.length === 0) return null;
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

/** Phones: the implementer's or reviewer's mode, as a row of the composer's overflow sheet. */
function CompactModeSelect({ role, layout }: { role: TeamRole; layout: PluginComposerItemProps["layout"] }) {
  const { t } = useText();
  const paseo = usePaseo();
  const { team, choice, profile, update } = useCompactRole(role);
  const modes = useQuery({ ...hostQueries.modes(paseo, profile?.provider ?? ""), enabled: Boolean(profile) });
  const all = modes.data ?? [];
  // A run works unattended: only the modes that act without asking are offered, each once.
  const acting = all.filter((mode) => !isReadOnlyMode(mode) && isDangerousMode(mode));
  if (!team || !choice || !layout.compact || all.length === 0) return null;
  const access = ROLE_ACCESS[role];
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
      icon="ShieldAlert"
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
