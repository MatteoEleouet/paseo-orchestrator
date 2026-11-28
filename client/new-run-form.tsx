import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { getTeam, startRun } from "../shared/run";
import { neonSettings, ROLE_LABELS, ROLES, type RoleAssignment } from "../shared/settings";
import { Button } from "./kit";

/** Starts a run; the role pickers replace the team's profiles for this run only. */
export function NewRunForm({ theme, workspaceId }: { theme: PluginTheme; workspaceId: string }) {
  const settings = useSettings(neonSettings);
  const readTeam = useRpc(getTeam);
  const start = useRpc(startRun);
  const toast = useToast();
  const [request, setRequest] = useState("");
  const [planOnly, setPlanOnly] = useState(false);
  const [overrides, setOverrides] = useState<Partial<RoleAssignment>>({});
  // The host settings revision keys the query, so a change in the settings screen refreshes the team.
  const revision = settings.status === "ready" ? settings.revision : null;
  const team = useQuery({
    queryKey: ["neon", "team", workspaceId, revision],
    queryFn: () => readTeam({ workspaceId }),
  });
  const launch = useMutation({
    mutationFn: start,
    onSuccess: (_result, submitted) => {
      setRequest("");
      toast.show(submitted.planOnly ? "Neon conçoit le plan" : "Neon a démarré", { variant: "success" });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
  });

  if (team.isError) {
    return <Text style={{ color: theme.colors.statusDanger }}>{team.error.message}</Text>;
  }
  if (!team.data) {
    return <Text style={{ color: theme.colors.foregroundMuted }}>Chargement de l'équipe Neon…</Text>;
  }
  const { profiles, roles, repoConfigPath } = team.data;
  const profileOptions = profiles.map((profile) => ({ label: profile.label, value: profile.id }));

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
              placeholder="Ce que Neon doit concevoir et faire implémenter"
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="Demande pour Neon"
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
          {ROLES.map((role) => (
            <SettingsSelect
              key={role}
              label={ROLE_LABELS[role]}
              value={overrides[role] ?? roles[role]}
              options={profileOptions}
              onValueChange={(profileId) => setOverrides((current) => ({ ...current, [role]: profileId }))}
            />
          ))}
          <SettingsSwitch label="Valider le plan avant l'implémentation" value={planOnly} onValueChange={setPlanOnly} />
        </SettingsCard>
      </SettingsSection>
      <Button
        theme={theme}
        label={launch.isPending ? "Démarrage…" : "Lancer Neon"}
        disabled={request.trim() === "" || launch.isPending}
        onPress={() => launch.mutate({ workspaceId, request, planOnly, roles: overrides })}
      />
    </View>
  );
}
