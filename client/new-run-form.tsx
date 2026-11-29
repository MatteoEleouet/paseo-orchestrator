import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { getTeam, startRun } from "../shared/run";
import { orchestratorSettings, ROLE_LABELS, type Profile, type Role, type RoleChoice } from "../shared/settings";
import { canRun, profileOption, useProviders, useReadOnlyModes, useThinkingLevels, type Providers } from "./catalog";
import { Button } from "./kit";
import { TeamEditor, type TeamRow } from "./team-editor";

const ROLE_ICONS: Record<Role, string> = { planner: "Map", implementer: "Hammer", reviewer: "ScanSearch" };
const ROLE_HINTS: Record<Role, string> = {
  planner: "Conçoit le plan",
  implementer: "Code chaque tâche dans son worktree",
  reviewer: "Vérifie chaque tâche avec un regard neuf",
};

/** Starts a run; the role pickers replace the team's profiles and reasoning levels for this run only. */
export function NewRunForm({ theme, workspaceId, compact }: { theme: PluginTheme; workspaceId: string; compact: boolean }) {
  const settings = useSettings(orchestratorSettings);
  const readTeam = useRpc(getTeam);
  const start = useRpc(startRun);
  const toast = useToast();
  const [request, setRequest] = useState("");
  const [planOnly, setPlanOnly] = useState(false);
  const [choices, setChoices] = useState<Partial<Record<Role, RoleChoice>>>({});
  // The host settings revision keys the query, so a change in the settings screen refreshes the team.
  const revision = settings.status === "ready" ? settings.revision : null;
  const team = useQuery({
    queryKey: ["orchestrator", "team", workspaceId, revision],
    queryFn: () => readTeam({ workspaceId }),
  });
  const launch = useMutation({
    mutationFn: start,
    onSuccess: (_result, submitted) => {
      setRequest("");
      toast.show(submitted.planOnly ? "Le planificateur conçoit le plan" : "Exécution lancée", { variant: "success" });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
  });

  const profiles = team.data?.profiles ?? [];
  const providers = useProviders();
  const readOnlyModes = useReadOnlyModes([...new Set(profiles.map((profile) => profile.provider))]);
  const rowInput = (role: Role) => ({
    profiles,
    providers,
    readOnly: role === "implementer" ? null : readOnlyModes,
    choice: choices[role] ?? (team.data ? { profile: team.data.roles[role], thinking: team.data.thinking[role] ?? null } : null),
    onChange: (choice: RoleChoice) => setChoices((current) => ({ ...current, [role]: choice })),
  });
  const rows = [
    useRoleRow("planner", rowInput("planner")),
    useRoleRow("implementer", rowInput("implementer")),
    useRoleRow("reviewer", rowInput("reviewer")),
  ];

  if (team.isError) {
    return <Text style={{ color: theme.colors.statusDanger }}>{team.error.message}</Text>;
  }
  if (!team.data) {
    return <Text style={{ color: theme.colors.foregroundMuted }}>Chargement de l'équipe…</Text>;
  }
  const { repoConfigPath } = team.data;

  return (
    <View style={{ gap: 12 }}>
      <SettingsSection
        title="Nouvelle exécution"
        info={repoConfigPath ? `Équipe du dépôt : ${repoConfigPath}` : "Équipe des réglages du plugin."}
      >
        <SettingsCard>
          <SettingsRow label="Demande">
            <TextInput
              multiline
              value={request}
              onChangeText={setRequest}
              placeholder="Ce que l'équipe doit concevoir et implémenter"
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="Demande"
              style={{
                minHeight: 88,
                padding: 10,
                borderRadius: 8,
                textAlignVertical: "top",
                color: theme.colors.foreground,
                backgroundColor: theme.colors.surface2,
              }}
            />
          </SettingsRow>
          <SettingsSwitch label="Valider le plan avant l'implémentation" value={planOnly} onValueChange={setPlanOnly} />
        </SettingsCard>
      </SettingsSection>
      <TeamEditor rows={rows} theme={theme} compact={compact} />
      <Button
        theme={theme}
        label={launch.isPending ? "Démarrage…" : "Lancer"}
        disabled={request.trim() === "" || launch.isPending}
        onPress={() => launch.mutate({ workspaceId, request, planOnly, roles: choices })}
      />
    </View>
  );
}

/** One role of the run form: the menu picks the profile, the slider sets this run's reasoning level. */
function useRoleRow(
  role: Role,
  {
    profiles,
    providers,
    readOnly,
    choice,
    onChange,
  }: {
    profiles: Profile[];
    providers: Providers;
    /** For the planner and the reviewer: providers' read-only modes, since only those can fill the role. */
    readOnly: Map<string, string | null> | null;
    choice: RoleChoice | null;
    onChange(choice: RoleChoice): void;
  },
): TeamRow {
  const profile = profiles.find((candidate) => candidate.id === choice?.profile);
  const levels = useThinkingLevels(profile?.provider, profile?.model);
  const fits = (candidate: Profile) =>
    canRun(providers, candidate.provider) && (!readOnly || Boolean(readOnly.get(candidate.provider)));
  return {
    key: role,
    title: ROLE_LABELS[role],
    hint: ROLE_HINTS[role],
    icon: ROLE_ICONS[role],
    access: role === "implementer" ? "write" : "read",
    options: profiles.filter(fits).map((candidate) => profileOption(candidate, providers)),
    current: profile ? profileOption(profile, providers) : null,
    // A level belongs to a model: a new profile starts from its own.
    onSelect: (option) => onChange({ profile: option.id, thinking: null }),
    levels,
    level: choice?.thinking ?? profile?.thinking ?? null,
    levelIsDefault: !choice?.thinking,
    onLevel: (level) => {
      if (choice) onChange({ profile: choice.profile, thinking: level });
    },
  };
}
