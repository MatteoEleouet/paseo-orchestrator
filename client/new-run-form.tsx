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
import { errorMessage } from "../shared/format";
import { getTeam, startRun } from "../shared/run";
import { orchestratorSettings, UNSET_ROLE, type Role, type RoleChoice } from "../shared/settings";
import { useModelCatalog } from "./catalog";
import { useText } from "./i18n";
import { Button, TextLink } from "./kit";
import { useRoleRows } from "./role-row";
import { TeamEditor } from "./team-editor";

/**
 * Starts a run; the role pickers replace the team's profiles and reasoning levels for this run only. Folded, only
 * its title shows, with the link that unfolds it.
 */
export function NewRunForm({
  theme,
  workspaceId,
  compact,
  open,
  onToggle,
}: {
  theme: PluginTheme;
  workspaceId: string;
  compact: boolean;
  open: boolean;
  onToggle(): void;
}) {
  const settings = useSettings(orchestratorSettings);
  const readTeam = useRpc(getTeam);
  const start = useRpc(startRun);
  const toast = useToast();
  const { t, locale } = useText();
  const [request, setRequest] = useState("");
  const [planOnly, setPlanOnly] = useState(false);
  const [choices, setChoices] = useState<Partial<Record<Role, RoleChoice>>>({});
  // The host settings revision keys the query, so a change in the settings screen refreshes the team.
  const revision = settings.status === "ready" ? settings.revision : null;
  const team = useQuery({
    queryKey: ["orchestrator", "team", workspaceId, revision, locale],
    queryFn: () => readTeam({ workspaceId, locale }),
  });
  const launch = useMutation({
    mutationFn: start,
    onSuccess: (_result, submitted) => {
      setRequest("");
      toast.show(submitted.planOnly ? t("form.planning") : t("form.started"), { variant: "success" });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const profiles = team.data?.profiles ?? [];
  const catalog = useModelCatalog(profiles);
  const rows = useRoleRows((role) => ({
    profiles,
    catalog,
    choice:
      choices[role] ??
      (team.data
        ? { profile: team.data.roles[role], thinking: team.data.thinking[role] ?? null, mode: team.data.modes[role] ?? null }
        : null),
    onChange: (choice: RoleChoice) => setChoices((current) => ({ ...current, [role]: choice })),
    composerPlanner: false,
  }));
  const plannerChosen = (choices.planner?.profile ?? team.data?.roles.planner ?? "") !== UNSET_ROLE;
  const toggle = <TextLink theme={theme} label={t(open ? "panel.hide" : "panel.show")} expanded={open} onPress={onToggle} />;

  if (!open) {
    return (
      <SettingsSection title={t("form.newRun")} trailing={toggle}>
        {null}
      </SettingsSection>
    );
  }
  if (team.isError) {
    return <Text style={{ color: theme.colors.statusDanger }}>{team.error.message}</Text>;
  }
  if (!team.data) {
    return <Text style={{ color: theme.colors.foregroundMuted }}>{t("form.loadingTeam")}</Text>;
  }
  const { repoConfigPath } = team.data;

  return (
    <View style={{ gap: 12 }}>
      <SettingsSection
        title={t("form.newRun")}
        info={repoConfigPath ? t("form.repoTeam", { path: repoConfigPath }) : t("form.settingsTeam")}
        trailing={toggle}
      >
        <SettingsCard>
          <SettingsRow label={t("form.request")}>
            <TextInput
              multiline
              value={request}
              onChangeText={setRequest}
              placeholder={t("form.requestPlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel={t("form.request")}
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
          <SettingsSwitch label={t("form.approveFirst")} value={planOnly} onValueChange={setPlanOnly} />
        </SettingsCard>
      </SettingsSection>
      <TeamEditor rows={rows} theme={theme} compact={compact} />
      <Button
        theme={theme}
        label={launch.isPending ? t("form.starting") : t("form.start")}
        disabled={request.trim() === "" || !plannerChosen || launch.isPending}
        onPress={() => launch.mutate({ workspaceId, request, planOnly, roles: choices, locale })}
      />
    </View>
  );
}
