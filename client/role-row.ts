import { usePaseo } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import {
  defaultModeOf,
  FULL_ACCESS,
  fullAccessMode,
  isDangerousMode,
  isReadOnlyMode,
  modeForNewModel,
  modeLabel,
  type ModeInfo,
} from "../shared/provider";
import { MENU_ACCESS, resolveProfile, ROLE_ACCESS, UNSET_ROLE, type Profile, type Role, type RoleChoice } from "../shared/settings";
import { hostQueries, useThinkingLevels, type ModelCatalog } from "./catalog";
import { useText, type Translate } from "./i18n";
import type { TeamRow } from "./team-editor";

export const ROLE_ICONS: Record<Role, string> = { planner: "Map", implementer: "Hammer", reviewer: "ScanSearch" };

export interface RoleRowInput {
  profiles: readonly Profile[];
  catalog: ModelCatalog;
  /** Null while the team loads, or when the role follows a default chosen elsewhere. */
  choice: RoleChoice | null;
  onChange(choice: RoleChoice): void | Promise<void>;
  /** False where no composer exists to plan: the panel's planner must be a model. */
  composerPlanner?: boolean;
}

/** One role of the team editor: any model of the host in its menu, the model's reasoning levels on its slider. */
export function useRoleRow(role: Role, { profiles, catalog, choice, onChange, composerPlanner = true }: RoleRowInput): TeamRow {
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
  // A run works unattended: only the modes that act without asking are offered.
  const acting = all.filter((mode) => !isReadOnlyMode(mode) && isDangerousMode(mode));
  const autoId = (access === "write" ? profile?.writeMode : profile?.readMode) ?? defaultModeOf(all, access);
  const fullId = fullAccessMode(all);
  return {
    key: role,
    title: t(`role.${role}`),
    hint: t(`roleHint.${role}`),
    icon: ROLE_ICONS[role],
    access,
    options: [...(role === "planner" && !composerPlanner ? [] : [unsetOption(role, t)]), ...catalog.options(MENU_ACCESS[role])],
    menuNote: catalog.note(MENU_ACCESS[role]),
    menuLoading: catalog.loading,
    menuError: catalog.error,
    current: !choice
      ? null
      : choice.profile !== UNSET_ROLE
        ? catalog.describeRef(choice.profile)
        : role === "planner" && !composerPlanner
          ? { id: UNSET_ROLE, label: t("editor.choosePlanner"), detail: "" }
          : unsetOption(role, t),
    // A level and a mode belong to a model and its provider: a new model starts from its own, unless the
    // role has full access, which holds on any provider.
    onSelect: (option) => onChange({ profile: option.id, thinking: null, mode: modeForNewModel(choice?.mode) }),
    levels,
    level: choice?.thinking ?? profile?.thinking ?? null,
    levelIsDefault: !choice?.thinking,
    onLevel: (level) => (choice ? onChange({ ...choice, thinking: level }) : undefined),
    modes: pickable && choice ? withStored(acting, all, choice.mode) : undefined,
    mode: choice?.mode ?? null,
    autoMode: modeLabel(all, autoId),
    autoModeId: autoId,
    fullMode: modeLabel(all, fullId),
    fullModeId: fullId,
    onMode: (mode) => (choice ? onChange({ ...choice, mode }) : undefined),
  };
}

/** The modes offered, plus the one stored for the role when it is no longer among them, so it stays visible. */
function withStored(offered: ModeInfo[], all: ModeInfo[], stored: string | null | undefined) {
  const modes = offered.map((mode) => ({ id: mode.id, label: mode.label }));
  if (!stored || stored === FULL_ACCESS || modes.some((mode) => mode.id === stored)) return modes;
  return [...modes, { id: stored, label: modeLabel(all, stored) ?? stored }];
}

/** A role left unset: the planner takes the composer's model, the other roles the planner's. */
function unsetOption(role: Role, t: Translate) {
  return role === "planner"
    ? { id: UNSET_ROLE, label: t("editor.composerModel"), detail: t("editor.composerModelDetail") }
    : { id: UNSET_ROLE, label: t("editor.samePlanner"), detail: t("editor.samePlannerDetail") };
}

/** The whole team's rows, each role from its own input. */
export function useRoleRows(inputOf: (role: Role) => RoleRowInput): TeamRow[] {
  return [
    useRoleRow("planner", inputOf("planner")),
    useRoleRow("implementer", inputOf("implementer")),
    useRoleRow("reviewer", inputOf("reviewer")),
  ];
}
