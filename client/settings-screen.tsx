import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import {
  DELIVERIES,
  MAX_FIX_ROUNDS,
  MAX_PARALLEL,
  orchestratorSettings,
  REPO_CONFIG_PATH,
  SCOPE_ENFORCEMENTS,
  workflowOf,
  type Delivery,
  type OrchestratorSettings,
  type Pattern,
  type Profile,
  type Role,
  type RoleChoice,
  type ScopeEnforcement,
} from "../shared/settings";
import { compactCount } from "../shared/usage";
import { useModelCatalog } from "./catalog";
import { CommandField, FallbackEditor, InstructionsField } from "./workflow-editor";
import { useText, type Translate } from "./i18n";
import { deliveryLabel, workflowSteps } from "./presentation";
import { ProfileForm } from "./profile-form";
import { useRoleRows } from "./role-row";
import { TeamEditor } from "./team-editor";

/** Every whole number from `from` to `to`. */
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

export function SettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(orchestratorSettings);
  const { t } = useText();
  if (settings.status === "loading") return <Text style={{ color: theme.colors.foregroundMuted }}>{t("settings.loading")}</Text>;
  if (settings.status === "error") return <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>;
  if (settings.status === "invalid") {
    return (
      <SettingsSection title={t("settings.unreadable")}>
        <SettingsCard>
          <SettingsAction label={settings.error} actionLabel={t("settings.reset")} onPress={() => void settings.reset()} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const { values, revision } = settings;
  const save = (next: OrchestratorSettings) => void settings.save(next, revision);
  const assign = (role: Role, choice: RoleChoice) => {
    const { [role]: _thinking, ...thinking } = values.thinking;
    const { [role]: _mode, ...modes } = values.modes;
    save({
      ...values,
      roles: { ...values.roles, [role]: choice.profile },
      thinking: choice.thinking ? { ...thinking, [role]: choice.thinking } : thinking,
      modes: choice.mode ? { ...modes, [role]: choice.mode } : modes,
    });
  };
  // A profile a role, fallback, or saved workflow uses stays: deleting it would leave them pointing at nothing.
  const assigned = new Set([
    ...Object.values(values.roles),
    ...Object.values(values.fallbacks).flat(),
    ...values.workflows.flatMap((preset) => [
      ...[preset.planner, preset.implementer, preset.reviewer, preset.advisor, preset.sidekick].flatMap((role) => (role ? [role.profile] : [])),
      ...Object.values(preset.workflow.fallbacks ?? {}).flat(),
    ]),
  ]);
  const minutes = (count: number) => t("settings.minutes", { count });
  const tokenLimitLabel = (count: number) => (count === 0 ? t("settings.unlimited") : compactCount(count));
  const scopeLabel = (mode: ScopeEnforcement) =>
    t(mode === "off" ? "workflow.scopeOff" : mode === "warn" ? "workflow.scopeWarn" : "workflow.scopeBlock");

  return (
    <View style={{ gap: 24 }}>
      {settings.saveError ? (
        <Text style={{ color: theme.colors.statusDanger }}>{t("settings.notSaved", { error: settings.saveError })}</Text>
      ) : null}
      <SettingsSection title={t("settings.defaultTeam")} info={t("settings.defaultTeamInfo", { path: REPO_CONFIG_PATH })}>
        <DefaultTeam theme={theme} compact={layout.compact} values={values} onAssign={assign} />
      </SettingsSection>

      <SettingsSection title={t("settings.fallbacks")} info={t("settings.fallbacksInfo")}>
        <FallbackChains
          theme={theme}
          compact={layout.compact}
          disabled={settings.saving}
          values={values}
          onChange={(fallbacks) => save({ ...values, fallbacks })}
        />
      </SettingsSection>

      <SettingsSection title={t("settings.execution")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settings.pattern")}
            value={values.pattern}
            options={[
              { label: t("settings.patternDelegate"), value: "delegate" },
              { label: t("settings.patternAdvisor"), value: "advisor" },
              { label: t("settings.patternLead"), value: "lead" },
            ]}
            onValueChange={(pattern) => save({ ...values, pattern: pattern as Pattern })}
          />
          <NumberSelect
            label={t("settings.parallel")}
            value={values.parallel}
            choices={range(1, MAX_PARALLEL)}
            onChange={(parallel) => save({ ...values, parallel })}
          />
          <NumberSelect
            label={t("settings.fixRounds")}
            value={values.fixRounds}
            choices={range(0, MAX_FIX_ROUNDS)}
            onChange={(fixRounds) => save({ ...values, fixRounds })}
          />
          <SettingsSwitch
            label={t("settings.freshReviewer")}
            hint={t("settings.freshReviewerHint")}
            value={values.freshReviewer}
            onValueChange={(freshReviewer) => save({ ...values, freshReviewer })}
          />
          <SettingsSwitch
            label={t("settings.review")}
            hint={t("settings.reviewHint")}
            value={values.review}
            onValueChange={(review) => save({ ...values, review })}
          />
          <SettingsSelect
            label={t("workflow.reviewBy")}
            value={values.reviewBy}
            options={[
              { label: t("workflow.reviewByReviewer"), value: "reviewer" },
              { label: t("workflow.reviewByPlanner"), value: "planner" },
            ]}
            onValueChange={(reviewBy) => save({ ...values, reviewBy: reviewBy === "planner" ? "planner" : "reviewer" })}
          />
          <SettingsSwitch
            label={t("workflow.escalate")}
            hint={t("workflow.escalateHint")}
            value={values.escalate}
            onValueChange={(escalate) => save({ ...values, escalate })}
          />
          <SettingsSwitch
            label={t("settings.planReview")}
            hint={t("settings.planReviewHint")}
            value={values.planReview}
            onValueChange={(planReview) => save({ ...values, planReview })}
          />
          <SettingsSwitch
            label={t("settings.finalReview")}
            hint={t("settings.finalReviewHint")}
            value={values.finalReview}
            onValueChange={(finalReview) => save({ ...values, finalReview })}
          />
          <SettingsSwitch
            label={t("settings.companionReview")}
            hint={t("settings.companionReviewHint")}
            value={values.companionReview}
            onValueChange={(companionReview) => save({ ...values, companionReview })}
          />
          <SettingsSwitch
            label={t("settings.backgroundWorkers")}
            hint={t("settings.backgroundWorkersHint")}
            value={values.backgroundWorkers}
            onValueChange={(backgroundWorkers) => save({ ...values, backgroundWorkers })}
          />
          <SettingsSwitch
            label={t("settings.runVerifyCommand")}
            hint={t("settings.runVerifyCommandHint")}
            value={values.runVerifyCommand}
            onValueChange={(runVerifyCommand) => save({ ...values, runVerifyCommand })}
          />
          <View style={{ padding: 12 }}>
            <CommandField
              theme={theme}
              label={t("settings.integrationVerifyCommand")}
              hint={t("settings.integrationVerifyCommandHint")}
              placeholder={t("settings.integrationVerifyCommandPlaceholder")}
              value={values.integrationVerifyCommand}
              onSave={(integrationVerifyCommand) => save({ ...values, integrationVerifyCommand })}
            />
          </View>
          <SettingsSelect
            label={t("settings.scopeEnforcement")}
            hint={t("settings.scopeEnforcementHint")}
            value={values.scopeEnforcement}
            options={SCOPE_ENFORCEMENTS.map((mode) => ({ label: scopeLabel(mode), value: mode }))}
            onValueChange={(scopeEnforcement) => save({ ...values, scopeEnforcement: scopeEnforcement as ScopeEnforcement })}
          />
          <NumberSelect
            label={t("settings.maxTaskTokens")}
            format={tokenLimitLabel}
            value={values.maxTaskTokens}
            choices={[0, 50_000, 100_000, 250_000, 500_000, 1_000_000, 2_000_000]}
            onChange={(maxTaskTokens) => save({ ...values, maxTaskTokens })}
          />
          <NumberSelect
            label={t("settings.maxRunTokens")}
            format={tokenLimitLabel}
            value={values.maxRunTokens}
            choices={[0, 200_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000]}
            onChange={(maxRunTokens) => save({ ...values, maxRunTokens })}
          />
          <SettingsSwitch
            label={t("settings.autoStart")}
            hint={t("settings.autoStartHint")}
            value={values.autoStart}
            onValueChange={(autoStart) => save({ ...values, autoStart })}
          />
          <SettingsSelect
            label={t("settings.delivery")}
            value={values.delivery}
            options={DELIVERIES.map((delivery) => ({ label: deliveryLabel(t, delivery), value: delivery }))}
            onValueChange={(delivery) => save({ ...values, delivery: delivery as Delivery })}
          />
          <NumberSelect
            label={t("settings.planTimeout")}
            format={minutes}
            value={values.timeoutMinutes.plan}
            choices={[5, 10, 15, 20, 30, 45, 60, 90, 120]}
            onChange={(plan) => save({ ...values, timeoutMinutes: { ...values.timeoutMinutes, plan } })}
          />
          <NumberSelect
            label={t("settings.implementTimeout")}
            format={minutes}
            value={values.timeoutMinutes.implement}
            choices={[10, 15, 20, 30, 45, 60, 90, 120, 180, 240]}
            onChange={(implement) => save({ ...values, timeoutMinutes: { ...values.timeoutMinutes, implement } })}
          />
          <NumberSelect
            label={t("settings.reviewTimeout")}
            format={minutes}
            value={values.timeoutMinutes.review}
            choices={[5, 10, 15, 20, 30, 45, 60, 90, 120]}
            onChange={(review) => save({ ...values, timeoutMinutes: { ...values.timeoutMinutes, review } })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.instructions")} info={t("settings.instructionsInfo")}>
        <View style={{ gap: 12 }}>
          {(["planner", "implementer", "reviewer", "lead", "sidekick", "executor", "advisor"] as const).map((role) => (
            <InstructionsField
              key={role}
              theme={theme}
              label={role === "planner" || role === "implementer" || role === "reviewer" ? t(`role.${role}`) : t(`workflow.${role}`)}
              placeholder={t(`workflow.instructionsPlaceholder.${role}`)}
              value={values.instructions[role] ?? ""}
              onSave={(text) => save({ ...values, instructions: { ...values.instructions, [role]: text.trim() || undefined } })}
            />
          ))}
        </View>
      </SettingsSection>

      <SettingsSection title={t("settings.workflows")} info={t("settings.workflowsInfo")}>
        <SettingsCard>
          {values.workflows.length === 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, padding: 12 }}>{t("settings.noWorkflows")}</Text>
          ) : (
            values.workflows.map((preset) => (
              <SettingsAction
                key={preset.id}
                label={preset.label}
                hint={workflowSteps(t, workflowOf(values, preset.workflow))}
                actionLabel={t("settings.delete")}
                onPress={() => save({ ...values, workflows: values.workflows.filter((entry) => entry.id !== preset.id) })}
              />
            ))
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.profiles")} info={t("settings.profilesInfo")}>
        <SettingsCard>
          {values.profiles.map((profile) => (
            <SettingsAction
              key={profile.id}
              label={profile.label}
              hint={describe(t, profile)}
              actionLabel={t("settings.delete")}
              disabled={assigned.has(profile.id)}
              onPress={() => save({ ...values, profiles: values.profiles.filter((entry) => entry.id !== profile.id) })}
            />
          ))}
        </SettingsCard>
      </SettingsSection>

      <ProfileForm
        existingIds={new Set(values.profiles.map((profile) => profile.id))}
        onAdd={(profile) => save({ ...values, profiles: [...values.profiles, profile] })}
      />
    </View>
  );
}

/** Ordered fallback chains per role used when the primary model hits a quota or rate limit. */
function FallbackChains({
  theme,
  compact,
  disabled,
  values,
  onChange,
}: {
  theme: PluginTheme;
  compact: boolean;
  disabled: boolean;
  values: OrchestratorSettings;
  onChange(fallbacks: OrchestratorSettings["fallbacks"]): void;
}) {
  const { t } = useText();
  const catalog = useModelCatalog(values.profiles);
  return (
    <SettingsCard>
      <View style={{ gap: 14, padding: 12 }}>
        {(["implementer", "reviewer", "planner"] as const).map((role) => (
          <FallbackEditor
            key={role}
            theme={theme}
            compact={compact}
            disabled={disabled}
            excludeRef={values.roles[role] || undefined}
            label={t(`role.${role}`)}
            value={values.fallbacks[role]}
            catalog={catalog}
            onChange={(next) => onChange({ ...values.fallbacks, [role]: next })}
          />
        ))}
      </View>
    </SettingsCard>
  );
}

/** The team every run starts from, unless a repository or the run itself picks another. */
function DefaultTeam({
  theme,
  compact,
  values,
  onAssign,
}: {
  theme: PluginTheme;
  compact: boolean;
  values: OrchestratorSettings;
  onAssign(role: Role, choice: RoleChoice): void;
}) {
  const catalog = useModelCatalog(values.profiles);
  const rows = useRoleRows((role) => ({
    profiles: values.profiles,
    catalog,
    choice: { profile: values.roles[role], thinking: values.thinking[role] ?? null, mode: values.modes[role] ?? null },
    onChange: (choice: RoleChoice) => onAssign(role, choice),
  }));
  return <TeamEditor rows={rows} theme={theme} compact={compact} />;
}

function NumberSelect({
  label,
  value,
  choices,
  format = String,
  onChange,
}: {
  label: string;
  value: number;
  choices: number[];
  format?: (value: number) => string;
  onChange(value: number): void;
}) {
  // A value saved outside the usual steps stays visible and selected.
  const options = [...new Set([...choices, value])]
    .sort((a, b) => a - b)
    .map((choice) => ({ label: format(choice), value: String(choice) }));
  return <SettingsSelect label={label} value={String(value)} options={options} onValueChange={(next) => onChange(Number(next))} />;
}

function describe(t: Translate, profile: Profile): string {
  const details = [
    profile.thinking && t("settings.describeThinking", { level: profile.thinking }),
    profile.readMode && t("settings.describeReadMode", { mode: profile.readMode }),
  ]
    .filter(Boolean)
    .join(", ");
  return `${profile.provider} · ${profile.model}${details ? ` (${details})` : ""}`;
}
