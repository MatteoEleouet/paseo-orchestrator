import { usePaseo } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { fullAccessMode, isDangerousMode, isReadOnlyMode, modeForNewModel, modeLabel, pickMode } from "../shared/provider";
import { resolveProfile, ROLE_ACCESS, type Profile, type Role, type RoleChoice } from "../shared/settings";
import { hostQueries, useThinkingLevels, type ModelCatalog } from "./catalog";
import { useText } from "./i18n";
import type { TeamRow } from "./team-editor";

export const ROLE_ICONS: Record<Role, string> = { planner: "Map", implementer: "Hammer", reviewer: "ScanSearch" };

export interface RoleRowInput {
  profiles: readonly Profile[];
  catalog: ModelCatalog;
  /** Null while the team loads, or when the role follows a default chosen elsewhere. */
  choice: RoleChoice | null;
  onChange(choice: RoleChoice): void | Promise<void>;
}

/** One role of the team editor: any model of the host in its menu, the model's reasoning levels on its slider. */
export function useRoleRow(role: Role, { profiles, catalog, choice, onChange }: RoleRowInput): TeamRow {
  const { t } = useText();
  const paseo = usePaseo();
  const profile = choice ? resolveProfile(profiles, choice.profile) : undefined;
  const levels = useThinkingLevels(profile?.provider, profile?.model);
  const access = ROLE_ACCESS[role];
  // The planner always plans read-only. The implementer and the reviewer may get a mode that acts, the
  // reviewer to run checks such as the tests: what it changes is undone before the merge.
  const pickable = role !== "planner";
  const modes = useQuery({ ...hostQueries.modes(paseo, profile?.provider ?? ""), enabled: pickable && Boolean(profile) });
  const all = modes.data ?? [];
  const acting = all.filter((mode) => !isReadOnlyMode(mode));
  return {
    key: role,
    title: t(`role.${role}`),
    hint: t(`roleHint.${role}`),
    icon: ROLE_ICONS[role],
    access,
    options: catalog.options(access),
    menuNote: catalog.note(access),
    current: choice ? catalog.describeRef(choice.profile) : null,
    // A level and a mode belong to a model and its provider: a new model starts from its own, unless the
    // role has full access, which holds on any provider.
    onSelect: (option) => onChange({ profile: option.id, thinking: null, mode: modeForNewModel(choice?.mode) }),
    levels,
    level: choice?.thinking ?? profile?.thinking ?? null,
    levelIsDefault: !choice?.thinking,
    onLevel: (level) => (choice ? onChange({ ...choice, thinking: level }) : undefined),
    modes:
      pickable && choice
        ? acting.map((mode) => ({ id: mode.id, label: mode.label, dangerous: isDangerousMode(mode) }))
        : undefined,
    mode: choice?.mode ?? null,
    autoMode: modeLabel(all, (access === "write" ? profile?.writeMode : profile?.readMode) ?? pickMode(all, access)),
    fullMode: modeLabel(all, fullAccessMode(all)),
    modeNote: role === "reviewer" ? t("editor.reviewerModeNote") : undefined,
    modeDangerNote: role === "reviewer" ? t("editor.reviewerModeDangerous") : t("editor.modeDangerous"),
    onMode: (mode) => (choice ? onChange({ ...choice, mode }) : undefined),
  };
}

/** The whole team's rows, each role from its own input. */
export function useRoleRows(inputOf: (role: Role) => RoleRowInput): TeamRow[] {
  return [
    useRoleRow("planner", inputOf("planner")),
    useRoleRow("implementer", inputOf("implementer")),
    useRoleRow("reviewer", inputOf("reviewer")),
  ];
}
