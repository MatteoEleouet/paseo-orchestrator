import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
} from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { Text, View } from "react-native";
import { orchestratorSettings, type OrchestratorSettings, type Profile, type Role, type RoleChoice } from "../shared/settings";
import { useModelCatalog } from "./catalog";
import { ProfileForm } from "./profile-form";
import { useRoleRow } from "./role-row";
import { TeamEditor } from "./team-editor";

const ROLE_HINTS: Record<Role, string> = {
  planner: "Conçoit le plan, en lecture seule.",
  implementer: "Écrit le code, une tâche par worktree.",
  reviewer: "Relit chaque tâche avec un contexte neuf, en lecture seule.",
};

export function SettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(orchestratorSettings);
  if (settings.status === "loading") return <Text style={{ color: theme.colors.foregroundMuted }}>Chargement…</Text>;
  if (settings.status === "error") return <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>;
  if (settings.status === "invalid") {
    return (
      <SettingsSection title="Réglages illisibles">
        <SettingsCard>
          <SettingsAction label={settings.error} actionLabel="Réinitialiser" onPress={() => void settings.reset()} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const { values, revision } = settings;
  const save = (next: OrchestratorSettings) => void settings.save(next, revision);
  const assign = (role: Role, choice: RoleChoice) => {
    const { [role]: _previous, ...thinking } = values.thinking;
    save({
      ...values,
      roles: { ...values.roles, [role]: choice.profile },
      thinking: choice.thinking ? { ...thinking, [role]: choice.thinking } : thinking,
    });
  };
  const assigned = new Set(Object.values(values.roles));

  return (
    <View style={{ gap: 24 }}>
      {settings.saveError ? (
        <Text style={{ color: theme.colors.statusDanger }}>Réglage non enregistré : {settings.saveError}</Text>
      ) : null}
      <SettingsSection
        title="Équipe par défaut"
        info="Chaque rôle prend un modèle de Paseo et son niveau de réflexion. Le bouton Équipe du composeur et le panneau Orchestrateur les changent pour une seule exécution ; un dépôt peut fixer la sienne dans .agents/orchestrator.json."
      >
        <DefaultTeam theme={theme} compact={layout.compact} values={values} onAssign={assign} />
      </SettingsSection>

      <SettingsSection title="Exécution">
        <SettingsCard>
          <NumberSelect
            label="Tâches en parallèle"
            value={values.parallel}
            choices={[1, 2, 3, 4, 5, 6, 7, 8]}
            onChange={(parallel) => save({ ...values, parallel })}
          />
          <NumberSelect
            label="Tours de correction"
            value={values.fixRounds}
            choices={[0, 1, 2, 3, 4, 5]}
            onChange={(fixRounds) => save({ ...values, fixRounds })}
          />
          <NumberSelect
            label="Délai du plan"
            unit="min"
            value={values.timeoutMinutes.plan}
            choices={[5, 10, 15, 20, 30, 45, 60]}
            onChange={(plan) => save({ ...values, timeoutMinutes: { ...values.timeoutMinutes, plan } })}
          />
          <NumberSelect
            label="Délai d'une implémentation"
            unit="min"
            value={values.timeoutMinutes.implement}
            choices={[10, 15, 20, 30, 45, 60, 90, 120]}
            onChange={(implement) => save({ ...values, timeoutMinutes: { ...values.timeoutMinutes, implement } })}
          />
          <NumberSelect
            label="Délai d'une relecture"
            unit="min"
            value={values.timeoutMinutes.review}
            choices={[5, 10, 15, 20, 30]}
            onChange={(review) => save({ ...values, timeoutMinutes: { ...values.timeoutMinutes, review } })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Profils" info="Un profil utilisé par un rôle ne peut pas être supprimé.">
        <SettingsCard>
          {values.profiles.map((profile) => (
            <SettingsAction
              key={profile.id}
              label={profile.label}
              hint={describe(profile)}
              actionLabel="Supprimer"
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
  const rowInput = (role: Role) => ({
    hint: ROLE_HINTS[role],
    profiles: values.profiles,
    catalog,
    choice: { profile: values.roles[role], thinking: values.thinking[role] ?? null },
    onChange: (choice: RoleChoice) => onAssign(role, choice),
  });
  const rows = [
    useRoleRow("planner", rowInput("planner")),
    useRoleRow("implementer", rowInput("implementer")),
    useRoleRow("reviewer", rowInput("reviewer")),
  ];
  return <TeamEditor rows={rows} theme={theme} compact={compact} />;
}

function NumberSelect({
  label,
  value,
  choices,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  choices: number[];
  unit?: string;
  onChange(value: number): void;
}) {
  const options = [...new Set([...choices, value])]
    .sort((a, b) => a - b)
    .map((choice) => ({ label: unit ? `${choice} ${unit}` : String(choice), value: String(choice) }));
  return <SettingsSelect label={label} value={String(value)} options={options} onValueChange={(next) => onChange(Number(next))} />;
}

function describe(profile: Profile): string {
  const details = [profile.thinking && `réflexion ${profile.thinking}`, profile.readMode && `lecture ${profile.readMode}`]
    .filter(Boolean)
    .join(", ");
  return `${profile.provider} · ${profile.model}${details ? ` (${details})` : ""}`;
}
