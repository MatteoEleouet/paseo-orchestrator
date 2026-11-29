import {
  type PluginComposer,
  type PluginComposerItemProps,
  useComposer,
  usePaseo,
  useSettings,
} from "@getpaseo/plugin/client";
import { Action, Modal, Select, Toggle } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { pickMode } from "../shared/modes";
import {
  COMPOSER_TEAM_KEY,
  composerTeamOf,
  orchestratorSettings,
  ROLE_LABELS,
  type ComposerTeam,
  type Profile,
  type RoleChoice,
} from "../shared/settings";
import {
  canRun,
  profileOption,
  thinkingChoices,
  useModels,
  useProviders,
  useReadOnlyModes,
  useThinkingLevels,
  type Providers,
} from "./catalog";
import { Button } from "./kit";
import { THINKING_LABELS } from "./role-fields";
import { TeamEditor, type TeamRow } from "./team-editor";

type TeamRole = "implementer" | "reviewer";
type MetadataValue = Parameters<PluginComposer["setMetadata"]>[0][string];

const ROLE_ICONS: Record<TeamRole, string> = { implementer: "Hammer", reviewer: "ScanSearch" };
const ROLE_SHORT: Record<TeamRole, string> = { implementer: "Code", reviewer: "Relecture" };
/** The team role left to the repository's `.agents/orchestrator.json` or the plugin settings. */
const TEAM_DEFAULT = {
  id: "",
  label: "Équipe par défaut",
  detail: "celle du dépôt (.agents/orchestrator.json) ou des réglages",
};

const ROLE_HINTS: Record<TeamRole, string> = {
  implementer: "Code chaque tâche dans son worktree",
  reviewer: "Vérifie chaque tâche avec un regard neuf",
};

function saveTeam(composer: PluginComposer, team: ComposerTeam | null): Promise<void> {
  return composer.setMetadata({ [COMPOSER_TEAM_KEY]: team as MetadataValue });
}

/**
 * Turns orchestration on for the agent this composer creates: the model and reasoning picked beside it become
 * the planner, which runs read-only. Hidden on a running agent, whose role is set at creation.
 */
export function OrchestrateToggle() {
  const composer = useComposer();
  const paseo = usePaseo();
  const settings = useSettings(orchestratorSettings);
  const team = composerTeamOf(composer.agent.metadata);
  const provider = composer.agent.provider;
  const readOnlyMode = useReadOnlyModes(provider ? [provider] : []).get(provider ?? "");
  const enabled = team !== null;

  // Another model, or another mode picked by hand, must not leave the planner able to write.
  useEffect(() => {
    if (enabled && readOnlyMode && composer.agent.mode !== readOnlyMode) {
      void composer.setMode(readOnlyMode).catch(() => undefined);
    }
  }, [enabled, readOnlyMode, composer.agent.mode, composer]);

  if (composer.context === "agent") return null;
  return (
    <Toggle
      title="Orchestrer : ce modèle planifie, une équipe implémente et relit"
      icon="Workflow"
      value={enabled}
      disabled={settings.status !== "ready"}
      onValueChange={async ({ value }) => {
        if (!value) {
          await saveTeam(composer, null);
          if (team?.previousMode) await composer.setMode(team.previousMode).catch(() => undefined);
          return;
        }
        if (settings.status !== "ready") return;
        if (!provider) throw new Error("Choisis d'abord le modèle qui planifiera.");
        const mode = pickMode((await paseo.providers.listModes(provider)).modes ?? [], "read");
        if (!mode) throw new Error(`${provider} n'a pas de mode lecture seule : choisis un autre modèle pour planifier.`);
        // Both roles start on the default team, which a repository's .agents/orchestrator.json can set.
        await saveTeam(composer, { implementer: null, reviewer: null, previousMode: composer.agent.mode });
        await composer.setMode(mode);
      }}
    />
  );
}

/** Wide layouts: one "Équipe" control that opens the whole team, planner included, in a dialog. */
export function TeamButton({ theme, layout }: PluginComposerItemProps) {
  const composer = useComposer();
  const team = composerTeamOf(composer.agent.metadata);
  const [open, setOpen] = useState(false);
  // On a phone the item lives in the composer's overflow sheet; the per-role pickers serve there.
  if (!team || layout.compact) return null;
  return (
    <>
      <Action title="Équipe" icon="Users" onPress={() => setOpen(true)} />
      <Modal title="Équipe" open={open} onOpenChange={setOpen}>
        <Modal.Content>
          <Text style={{ color: theme.colors.foregroundMuted }}>Le modèle et l'effort de chaque rôle, pour cette demande.</Text>
          <ComposerTeamEditor composer={composer} team={team} theme={theme} />
          <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <Button theme={theme} label="Terminé" onPress={() => setOpen(false)} />
          </View>
        </Modal.Content>
      </Modal>
    </>
  );
}

function ComposerTeamEditor({
  composer,
  team,
  theme,
}: {
  composer: PluginComposer;
  team: ComposerTeam;
  theme: PluginComposerItemProps["theme"];
}) {
  const settings = useSettings(orchestratorSettings);
  const profiles = settings.status === "ready" ? settings.values.profiles : [];
  const providers = useProviders();
  const readOnlyModes = useReadOnlyModes([...new Set(profiles.map((profile) => profile.provider))]);

  const plannerProvider = composer.agent.provider;
  const plannerModel = composer.agent.model;
  const plannerModels = useModels(plannerProvider);
  const plannerListed = plannerModels.data?.find((entry) => entry.id === plannerModel);
  const plannerLevels = useThinkingLevels(plannerProvider, plannerModel);
  const plannerProfile = profiles.find((profile) => profile.provider === plannerProvider && profile.model === plannerModel);
  // A running agent keeps its provider; its model is set for good, its reasoning still moves.
  const plannerFixed = composer.context === "agent";
  const planner: TeamRow = {
    key: "planner",
    title: ROLE_LABELS.planner,
    hint: "Conçoit le plan : c'est le modèle de ce composer",
    icon: "Map",
    access: "read",
    options: profiles
      .filter((profile) => canRun(providers, profile.provider) && readOnlyModes.get(profile.provider))
      .map((profile) => profileOption(profile, providers)),
    current: plannerProvider
      ? {
          id: plannerProfile?.id ?? `${plannerProvider}/${plannerModel ?? ""}`,
          label: plannerListed?.label ?? plannerProfile?.label ?? plannerModel ?? plannerProvider,
          detail: plannerModel ?? "modèle par défaut",
          group: providers.labels.get(plannerProvider) ?? plannerProvider,
        }
      : null,
    onSelect: plannerFixed
      ? undefined
      : async (option) => {
          const profile = profiles.find((entry) => entry.id === option.id);
          if (!profile) return;
          if (profile.provider !== plannerProvider) await composer.setProvider(profile.provider);
          await composer.setModel(profile.model);
          if (profile.thinking) await composer.setThinking(profile.thinking);
        },
    levels: plannerLevels,
    level: composer.agent.thinking,
    levelIsDefault: composer.agent.thinking === null,
    onLevel: (level) => composer.setThinking(level),
  };

  const implementer = useTeamRow("implementer", composer, team, profiles, providers);
  const reviewer = useTeamRow("reviewer", composer, team, profiles, providers);
  return <TeamEditor rows={[planner, implementer, reviewer]} theme={theme} compact={false} />;
}

function useTeamRow(
  role: TeamRole,
  composer: PluginComposer,
  team: ComposerTeam,
  profiles: Profile[],
  providers: Providers,
): TeamRow {
  const choice = team[role];
  const profile = choice ? profiles.find((candidate) => candidate.id === choice.profile) : undefined;
  const levels = useThinkingLevels(profile?.provider, profile?.model);
  const update = (next: RoleChoice | null) => saveTeam(composer, { ...team, [role]: next });
  return {
    key: role,
    title: ROLE_LABELS[role],
    hint: ROLE_HINTS[role],
    icon: ROLE_ICONS[role],
    access: role === "implementer" ? "write" : "read",
    options: [
      TEAM_DEFAULT,
      ...profiles
        .filter((candidate) => canRun(providers, candidate.provider))
        .map((candidate) => profileOption(candidate, providers)),
    ],
    current: !choice
      ? TEAM_DEFAULT
      : profile
        ? profileOption(profile, providers)
        : { id: choice.profile, label: choice.profile, detail: "Profil introuvable dans les réglages" },
    // A level belongs to a model: a new profile starts from its own.
    onSelect: (option) => update(option.id === TEAM_DEFAULT.id ? null : { profile: option.id, thinking: null }),
    levels: choice ? levels : [],
    levelNote: choice ? undefined : "celui de l'équipe par défaut",
    level: choice?.thinking ?? profile?.thinking ?? null,
    levelIsDefault: !choice?.thinking,
    onLevel: (level) => (choice ? update({ profile: choice.profile, thinking: level }) : undefined),
  };
}

function useCompactRole(role: TeamRole) {
  const composer = useComposer();
  const settings = useSettings(orchestratorSettings);
  const team = composerTeamOf(composer.agent.metadata);
  const profiles = settings.status === "ready" ? settings.values.profiles : [];
  const choice = team?.[role] ?? null;
  const profile = profiles.find((candidate) => candidate.id === choice?.profile);
  const update = (next: RoleChoice | null) => (team ? saveTeam(composer, { ...team, [role]: next }) : Promise.resolve());
  return { team, profiles, choice, profile, update };
}

/** Phones: the implementer's or reviewer's profile, as a row of the composer's overflow sheet. */
function CompactProfileSelect({ role, layout }: { role: TeamRole; layout: PluginComposerItemProps["layout"] }) {
  const { team, profiles, choice, update } = useCompactRole(role);
  if (!team || !layout.compact) return null;
  const options = [
    { value: TEAM_DEFAULT.id, label: `${ROLE_SHORT[role]} · par défaut`, description: TEAM_DEFAULT.detail },
    ...profiles.map((profile) => ({
      value: profile.id,
      label: `${ROLE_SHORT[role]} · ${profile.label}`,
      description: `${profile.provider} · ${profile.model}`,
    })),
  ];
  if (choice && !options.some((option) => option.value === choice.profile)) {
    options.push({ value: choice.profile, label: `${ROLE_SHORT[role]} · ${choice.profile}`, description: "Profil introuvable" });
  }
  return (
    <Select
      title={ROLE_LABELS[role]}
      icon={ROLE_ICONS[role]}
      value={choice?.profile ?? TEAM_DEFAULT.id}
      options={options}
      onValueChange={({ value }) => update(value === TEAM_DEFAULT.id ? null : { profile: value, thinking: null })}
    />
  );
}

/** Phones: the implementer's or reviewer's reasoning, as a row of the composer's overflow sheet. */
function CompactThinkingSelect({ role, layout }: { role: TeamRole; layout: PluginComposerItemProps["layout"] }) {
  const { team, choice, profile, update } = useCompactRole(role);
  const levels = useThinkingLevels(profile?.provider, profile?.model);
  if (!team || !choice || !layout.compact || levels.length === 0) return null;
  return (
    <Select
      title={THINKING_LABELS[role]}
      icon="Brain"
      value={choice.thinking ?? ""}
      options={thinkingChoices(levels, profile?.thinking)}
      onValueChange={({ value }) => update({ profile: choice.profile, thinking: value || null })}
    />
  );
}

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
