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
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { startRun } from "../shared/run";
import { neonSettings, ROLE_LABELS, ROLES, type RoleAssignment } from "../shared/settings";
import { Button } from "./kit";

/** Starts a run; the role pickers replace the configured profiles for this run only. */
export function NewRunForm({ theme, workspaceId }: { theme: PluginTheme; workspaceId: string }) {
  const settings = useSettings(neonSettings);
  const start = useRpc(startRun);
  const toast = useToast();
  const [request, setRequest] = useState("");
  const [planOnly, setPlanOnly] = useState(false);
  const [overrides, setOverrides] = useState<Partial<RoleAssignment>>({});
  const launch = useMutation({
    mutationFn: start,
    onSuccess: () => {
      setRequest("");
      toast.show(planOnly ? "Neon conçoit le plan" : "Neon a démarré", { variant: "success" });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
  });

  if (settings.status !== "ready") {
    return <Text style={{ color: theme.colors.foregroundMuted }}>Chargement des réglages Neon…</Text>;
  }
  const profileOptions = settings.values.profiles.map((profile) => ({ label: profile.label, value: profile.id }));

  return (
    <View style={{ gap: 12 }}>
      <SettingsSection title="Nouvelle exécution">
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
              value={overrides[role] ?? settings.values.roles[role]}
              options={profileOptions}
              onValueChange={(profileId) => setOverrides((current) => ({ ...current, [role]: profileId }))}
            />
          ))}
          <SettingsSwitch
            label="Valider le plan avant l'implémentation"
            value={planOnly}
            onValueChange={setPlanOnly}
          />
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
