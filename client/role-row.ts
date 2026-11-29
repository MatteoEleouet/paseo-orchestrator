import { resolveProfile, ROLE_ACCESS, ROLE_LABELS, type Profile, type Role, type RoleChoice } from "../shared/settings";
import { useThinkingLevels, type ModelCatalog } from "./catalog";
import type { TeamRow } from "./team-editor";

export const ROLE_ICONS: Record<Role, string> = { planner: "Map", implementer: "Hammer", reviewer: "ScanSearch" };

/** One role of the team editor: any model of the host in its menu, the model's reasoning levels on its slider. */
export function useRoleRow(
  role: Role,
  {
    hint,
    profiles,
    catalog,
    choice,
    onChange,
  }: {
    hint: string;
    profiles: readonly Profile[];
    catalog: ModelCatalog;
    /** Null while the team loads, or when the role follows a default chosen elsewhere. */
    choice: RoleChoice | null;
    onChange(choice: RoleChoice): void | Promise<void>;
  },
): TeamRow {
  const profile = choice ? resolveProfile(profiles, choice.profile) : undefined;
  const levels = useThinkingLevels(profile?.provider, profile?.model);
  const access = ROLE_ACCESS[role];
  return {
    key: role,
    title: ROLE_LABELS[role],
    hint,
    icon: ROLE_ICONS[role],
    access,
    options: catalog.options(access),
    menuNote: catalog.note(access),
    current: profile
      ? catalog.describe(profile)
      : choice
        ? { id: choice.profile, label: choice.profile, detail: "Ni un profil ni un modèle de cet hôte" }
        : null,
    // A level belongs to a model: a new model starts from its own.
    onSelect: (option) => onChange({ profile: option.id, thinking: null }),
    levels,
    level: choice?.thinking ?? profile?.thinking ?? null,
    levelIsDefault: !choice?.thinking,
    onLevel: (level) => (choice ? onChange({ profile: choice.profile, thinking: level }) : undefined),
  };
}
