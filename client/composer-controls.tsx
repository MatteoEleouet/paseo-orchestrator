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
import { pickMode } from "../shared/provider";
import {
  COMPOSER_TEAM_KEY,
  composerTeamOf,
  modelRef,
  orchestratorSettings,
  resolveProfile,
  ROLE_ACCESS,
  ROLE_LABELS,
  type ComposerTeam,
  type Profile,
  type RoleChoice,
} from "../shared/settings";
import { thinkingChoices, useModelCatalog, useReadOnlyModes, useThinkingLevels, type ModelCatalog } from "./catalog";
import { Button } from "./kit";
import { ROLE_ICONS, useRoleRow } from "./role-row";
import type { ModelOption } from "./catalog";
import { TeamEditor, type TeamRow } from "./team-editor";

type TeamRole = "implementer" | "reviewer";
type MetadataValue = Parameters<PluginComposer["setMetadata"]>[0][string];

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

const THINKING_LABELS: Record<TeamRole, string> = {
  implementer: "Réflexion de l'implémenteur",
  reviewer: "Réflexion du relecteur",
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
  const catalog = useModelCatalog(profiles);

  const plannerProvider = composer.agent.provider;
  const plannerModel = composer.agent.model;
  const plannerLevels = useThinkingLevels(plannerProvider, plannerModel);
  // A running agent keeps its provider; its model is set for good, its reasoning still moves.
  const plannerFixed = composer.context === "agent";
  const planner: TeamRow = {
    key: "planner",
    title: ROLE_LABELS.planner,
    hint: "Conçoit le plan : c'est le modèle de ce composer",
    icon: ROLE_ICONS.planner,
    access: "read",
    options: catalog.options("read"),
    menuNote: catalog.note("read"),
    current: plannerProvider
      ? plannerModel
        ? catalog.describe({ id: modelRef(plannerProvider, plannerModel), label: plannerModel, provider: plannerProvider, model: plannerModel })
        : { id: plannerProvider, label: "Modèle par défaut", detail: plannerProvider }
      : null,
    onSelect: plannerFixed
      ? undefined
      : async (option) => {
          // A profile brings its reasoning level along; a bare model keeps the composer's.
          const picked = resolveProfile(profiles, option.id);
          if (!picked) return;
          if (picked.provider !== plannerProvider) await composer.setProvider(picked.provider);
          await composer.setModel(picked.model);
          if (picked.thinking) await composer.setThinking(picked.thinking);
        },
    levels: plannerLevels,
    level: composer.agent.thinking,
    levelIsDefault: composer.agent.thinking === null,
    onLevel: (level) => composer.setThinking(level),
  };

  const implementer = useTeamRow("implementer", composer, team, profiles, catalog);
  const reviewer = useTeamRow("reviewer", composer, team, profiles, catalog);
  return <TeamEditor rows={[planner, implementer, reviewer]} theme={theme} compact={false} />;
}

/** The implementer or the reviewer: any model of the host, or the default team. */
function useTeamRow(
  role: TeamRole,
  composer: PluginComposer,
  team: ComposerTeam,
  profiles: Profile[],
  catalog: ModelCatalog,
): TeamRow {
  const choice = team[role];
  const update = (next: RoleChoice | null) => saveTeam(composer, { ...team, [role]: next });
  const row = useRoleRow(role, { hint: ROLE_HINTS[role], profiles, catalog, choice, onChange: update });
  return {
    ...row,
    options: [TEAM_DEFAULT, ...row.options],
    current: choice ? row.current : TEAM_DEFAULT,
    onSelect: (option) => update(option.id === TEAM_DEFAULT.id ? null : { profile: option.id, thinking: null }),
    levels: choice ? row.levels : [],
    levelNote: choice ? undefined : "celui de l'équipe par défaut",
  };
}

function useCompactRole(role: TeamRole) {
  const composer = useComposer();
  const settings = useSettings(orchestratorSettings);
  const team = composerTeamOf(composer.agent.metadata);
  const profiles = settings.status === "ready" ? settings.values.profiles : [];
  const choice = team?.[role] ?? null;
  const profile = choice ? resolveProfile(profiles, choice.profile) : undefined;
  const update = (next: RoleChoice | null) => (team ? saveTeam(composer, { ...team, [role]: next }) : Promise.resolve());
  return { team, profiles, choice, profile, update };
}

/** Phones: the implementer's or reviewer's model, as a row of the composer's overflow sheet. */
function CompactProfileSelect({ role, layout }: { role: TeamRole; layout: PluginComposerItemProps["layout"] }) {
  const { team, profiles, choice, profile, update } = useCompactRole(role);
  const catalog = useModelCatalog(profiles);
  if (!team || !layout.compact) return null;
  const options: ModelOption[] = [TEAM_DEFAULT, ...catalog.options(ROLE_ACCESS[role])];
  // A stored choice that no longer resolves shows as such, not as the default team.
  const current = profile
    ? catalog.describe(profile)
    : choice
      ? { id: choice.profile, label: choice.profile, detail: "Ni un profil ni un modèle de cet hôte" }
      : undefined;
  if (current && !options.some((option) => option.id === current.id)) options.push(current);
  return (
    <Select
      title={ROLE_LABELS[role]}
      icon={ROLE_ICONS[role]}
      value={current?.id ?? TEAM_DEFAULT.id}
      options={options.map((option) => ({
        value: option.id,
        label: `${ROLE_SHORT[role]} · ${option.label}`,
        description: option.group ? `${option.group} · ${option.detail}` : option.detail,
      }))}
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
