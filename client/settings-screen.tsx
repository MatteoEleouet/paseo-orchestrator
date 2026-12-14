import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useReducer, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  DELIVERIES,
  MAX_FIX_ROUNDS,
  AUTO_PARALLEL,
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
import { useModelCatalog } from "./catalog";
import { CommandField, FallbackEditor, InstructionsField } from "./workflow-editor";
import { useText, type Translate } from "./i18n";
import { deliveryLabel, localCount, workflowSteps } from "./presentation";
import { ProfileForm } from "./profile-form";
import { useRoleRows } from "./role-row";
import { TeamEditor } from "./team-editor";

/** Every whole number from `from` to `to`. */
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

/** A change to the settings, made on whatever values the changes before it left. */
type SettingsEdit = (values: OrchestratorSettings) => OrchestratorSettings;

/**
 * The settings, saved one change at a time: each change builds on the values the one before it left, and is sent
 * once the screen holds that one's revision. Saving the values of the last render instead would send a stale
 * revision on a second quick change, which the host refuses, and lose the first one.
 * The values returned show every change at once, the ones on their way included.
 */
function useSettingsEditor() {
  const settings = useSettings(orchestratorSettings);
  const queued = useRef<SettingsEdit[]>([]);
  // The changes sent and not yet shown by the screen; `stored` once the host took them.
  const sent = useRef<{ edits: SettingsEdit[]; revision: string; json: string; stored: boolean } | null>(null);
  const latest = useRef(settings);
  latest.current = settings;
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const ready = settings.status === "ready" ? settings : null;
  // Caught up: the screen shows a newer revision, or the very values sent.
  if (ready && sent.current && (ready.revision !== sent.current.revision || (sent.current.stored && JSON.stringify(ready.values) === sent.current.json))) {
    sent.current = null;
  }
  useEffect(() => {
    const current = latest.current;
    if (current.status !== "ready" || sent.current || queued.current.length === 0) return;
    const edits = queued.current.splice(0);
    const next = edits.reduce((values, edit) => edit(values), current.values);
    const batch = { edits, revision: current.revision, json: JSON.stringify(next), stored: false };
    sent.current = batch;
    // Saving never throws. Refused, the changes are dropped and the screen says why.
    void current.save(next, current.revision).then((stored) => {
      if (stored) batch.stored = true;
      else if (sent.current === batch) sent.current = null;
      rerender();
    });
  });
  const update = (edit: SettingsEdit) => {
    queued.current.push(edit);
    rerender();
  };
  const values = ready ? [...(sent.current?.edits ?? []), ...queued.current].reduce((shown, edit) => edit(shown), ready.values) : null;
  return { settings, values, update };
}

export function SettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const { settings, values, update } = useSettingsEditor();
  const { t, locale } = useText();
  // The settings only Plan and delegate uses stay out of sight while another way of working is the default.
  const [showEveryPattern, setShowEveryPattern] = useState(false);
  if (settings.status === "loading") return <Text style={{ color: theme.colors.foregroundMuted }}>{t("settings.loading")}</Text>;
  if (settings.status === "error") return <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>;
  if (settings.status === "invalid" || !values) {
    return (
      <SettingsSection title={t("settings.unreadable")}>
        <SettingsCard>
          <SettingsAction label={settings.status === "invalid" ? settings.error : ""} actionLabel={t("settings.reset")} onPress={() => void settings.reset()} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const save = (edit: SettingsEdit) => update(edit);
  const assign = (role: Role, choice: RoleChoice) =>
    save((current) => {
      const { [role]: _thinking, ...thinking } = current.thinking;
      const { [role]: _mode, ...modes } = current.modes;
      return {
        ...current,
        roles: { ...current.roles, [role]: choice.profile },
        thinking: choice.thinking ? { ...thinking, [role]: choice.thinking } : thinking,
        modes: choice.mode ? { ...modes, [role]: choice.mode } : modes,
      };
    });
  /** Sets one setting, on the latest values. */
  const set = <Key extends keyof OrchestratorSettings>(key: Key, value: OrchestratorSettings[Key]) =>
    save((current) => ({ ...current, [key]: value }));
  const delegating = values.pattern === "delegate";
  const delegateRows = delegating || showEveryPattern;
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
  const tokenLimitLabel = (count: number) => (count === 0 ? t("settings.unlimited") : localCount(count, locale));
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
          values={values}
          onChange={(role, chain) => save((current) => ({ ...current, fallbacks: { ...current.fallbacks, [role]: chain } }))}
        />
      </SettingsSection>

      <SettingsSection title={t("settings.sectionWorking")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settings.pattern")}
            value={values.pattern}
            options={[
              { label: t("settings.patternDelegate"), value: "delegate" },
              { label: t("settings.patternAdvisor"), value: "advisor" },
              { label: t("settings.patternLead"), value: "lead" },
            ]}
            onValueChange={(pattern) => set("pattern", pattern as Pattern)}
          />
          {/* A sidekick works in parallel slots too. */}
          <NumberSelect
            label={t("settings.parallel")}
            value={values.parallel}
            choices={range(AUTO_PARALLEL, MAX_PARALLEL)}
            format={(value) => (value === AUTO_PARALLEL ? t("settings.parallelAuto") : String(value))}
            onChange={(parallel) => set("parallel", parallel)}
          />
          {delegateRows ? (
            <SettingsSwitch
              label={t("settings.autoStart")}
              hint={t("settings.autoStartHint")}
              value={values.autoStart}
              onValueChange={(autoStart) => set("autoStart", autoStart)}
            />
          ) : null}
          {delegateRows ? (
            <SettingsSwitch
              label={t("workflow.escalate")}
              hint={t("workflow.escalateHint")}
              value={values.escalate}
              onValueChange={(escalate) => set("escalate", escalate)}
            />
          ) : null}
        </SettingsCard>
        {delegating ? null : (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("settings.otherPatternsHidden")}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showEveryPattern }}
              onPress={() => setShowEveryPattern((was) => !was)}
              hitSlop={6}
            >
              <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                {t(showEveryPattern ? "settings.hideOtherPatterns" : "settings.showOtherPatterns")}
              </Text>
            </Pressable>
          </View>
        )}
      </SettingsSection>

      <SettingsSection title={t("settings.sectionReview")}>
        <SettingsCard>
          {delegateRows ? (
            <SettingsSwitch label={t("settings.review")} hint={t("settings.reviewHint")} value={values.review} onValueChange={(review) => set("review", review)} />
          ) : null}
          {delegateRows ? (
            <SettingsSelect
              label={t("workflow.reviewBy")}
              value={values.reviewBy}
              options={[
                { label: t("workflow.reviewByReviewer"), value: "reviewer" },
                { label: t("workflow.reviewByPlanner"), value: "planner" },
              ]}
              onValueChange={(reviewBy) => set("reviewBy", reviewBy === "planner" ? "planner" : "reviewer")}
            />
          ) : null}
          {/* The reviewer of the other ways of working has fix rounds too. */}
          <NumberSelect label={t("settings.fixRounds")} value={values.fixRounds} choices={range(0, MAX_FIX_ROUNDS)} onChange={(fixRounds) => set("fixRounds", fixRounds)} />
          {delegateRows ? (
            <SettingsSwitch
              label={t("settings.freshReviewer")}
              hint={t("settings.freshReviewerHint")}
              value={values.freshReviewer}
              onValueChange={(freshReviewer) => set("freshReviewer", freshReviewer)}
            />
          ) : null}
          {delegateRows ? (
            <SettingsSwitch
              label={t("settings.planReview")}
              hint={t("settings.planReviewHint")}
              value={values.planReview}
              onValueChange={(planReview) => set("planReview", planReview)}
            />
          ) : null}
          {delegateRows ? (
            <SettingsSwitch
              label={t("settings.finalReview")}
              hint={t("settings.finalReviewHint")}
              value={values.finalReview}
              onValueChange={(finalReview) => set("finalReview", finalReview)}
            />
          ) : null}
          {delegateRows ? (
            <SettingsSwitch
              label={t("settings.runVerifyCommand")}
              hint={t("settings.runVerifyCommandHint")}
              value={values.runVerifyCommand}
              onValueChange={(runVerifyCommand) => set("runVerifyCommand", runVerifyCommand)}
            />
          ) : null}
          {delegateRows ? (
            <SettingsSelect
              label={t("settings.scopeEnforcement")}
              hint={t("settings.scopeEnforcementHint")}
              value={values.scopeEnforcement}
              options={SCOPE_ENFORCEMENTS.map((mode) => ({ label: scopeLabel(mode), value: mode }))}
              onValueChange={(scopeEnforcement) => set("scopeEnforcement", scopeEnforcement as ScopeEnforcement)}
            />
          ) : null}
          {/* The other ways of working's reviewer: a conversation can pick one whatever the default, so it always shows. */}
          <SettingsSwitch
            label={t("settings.companionReview")}
            hint={t("settings.companionReviewHint")}
            value={values.companionReview}
            onValueChange={(companionReview) => set("companionReview", companionReview)}
          />
        </SettingsCard>
      </SettingsSection>

      {delegateRows ? (
        <SettingsSection title={t("settings.sectionDelivery")}>
          <SettingsCard>
            <SettingsSelect
              label={t("settings.delivery")}
              value={values.delivery}
              options={DELIVERIES.map((delivery) => ({ label: deliveryLabel(t, delivery), value: delivery }))}
              onValueChange={(delivery) => set("delivery", delivery as Delivery)}
            />
            <View style={{ padding: 12 }}>
              <CommandField
                theme={theme}
                label={t("settings.integrationVerifyCommand")}
                hint={t("settings.integrationVerifyCommandHint")}
                placeholder={t("settings.integrationVerifyCommandPlaceholder")}
                value={values.integrationVerifyCommand}
                onSave={(integrationVerifyCommand) => set("integrationVerifyCommand", integrationVerifyCommand)}
              />
            </View>
          </SettingsCard>
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("settings.sectionLimits")}>
        <SettingsCard>
          {delegateRows ? (
            <NumberSelect
              label={t("settings.maxTaskTokens")}
              format={tokenLimitLabel}
              value={values.maxTaskTokens}
              choices={[0, 50_000, 100_000, 250_000, 500_000, 1_000_000, 2_000_000]}
              onChange={(maxTaskTokens) => set("maxTaskTokens", maxTaskTokens)}
            />
          ) : null}
          {delegateRows ? (
            <NumberSelect
              label={t("settings.maxRunTokens")}
              format={tokenLimitLabel}
              value={values.maxRunTokens}
              choices={[0, 200_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000]}
              onChange={(maxRunTokens) => set("maxRunTokens", maxRunTokens)}
            />
          ) : null}
          <NumberSelect
            label={t("settings.planTimeout")}
            format={minutes}
            value={values.timeoutMinutes.plan}
            choices={[5, 10, 15, 20, 30, 45, 60, 90, 120]}
            onChange={(plan) => save((current) => ({ ...current, timeoutMinutes: { ...current.timeoutMinutes, plan } }))}
          />
          <NumberSelect
            label={t("settings.implementTimeout")}
            format={minutes}
            value={values.timeoutMinutes.implement}
            choices={[10, 15, 20, 30, 45, 60, 90, 120, 180, 240]}
            onChange={(implement) => save((current) => ({ ...current, timeoutMinutes: { ...current.timeoutMinutes, implement } }))}
          />
          <NumberSelect
            label={t("settings.reviewTimeout")}
            format={minutes}
            value={values.timeoutMinutes.review}
            choices={[5, 10, 15, 20, 30, 45, 60, 90, 120]}
            onChange={(review) => save((current) => ({ ...current, timeoutMinutes: { ...current.timeoutMinutes, review } }))}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.sectionDisplay")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.backgroundWorkers")}
            hint={t("settings.backgroundWorkersHint")}
            value={values.backgroundWorkers}
            onValueChange={(backgroundWorkers) => set("backgroundWorkers", backgroundWorkers)}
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
              onSave={(text) =>
                save((current) => ({ ...current, instructions: { ...current.instructions, [role]: text.trim() || undefined } }))
              }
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
                onPress={() => save((current) => ({ ...current, workflows: current.workflows.filter((entry) => entry.id !== preset.id) }))}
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
              onPress={() => save((current) => ({ ...current, profiles: current.profiles.filter((entry) => entry.id !== profile.id) }))}
            />
          ))}
        </SettingsCard>
      </SettingsSection>

      <ProfileForm
        existingIds={new Set(values.profiles.map((profile) => profile.id))}
        onAdd={(profile) => save((current) => ({ ...current, profiles: [...current.profiles, profile] }))}
      />
    </View>
  );
}

/** Ordered fallback chains per role used when the primary model hits a quota or rate limit. */
function FallbackChains({
  theme,
  compact,
  values,
  onChange,
}: {
  theme: PluginTheme;
  compact: boolean;
  values: OrchestratorSettings;
  onChange(role: Role, chain: string[]): void;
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
            excludeRef={values.roles[role] || undefined}
            // The advisor left unset asks the planner, and falls back the same way.
            label={role === "planner" ? t("settings.plannerFallbacks") : t(`role.${role}`)}
            value={values.fallbacks[role]}
            catalog={catalog}
            onChange={(next) => onChange(role, next)}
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
