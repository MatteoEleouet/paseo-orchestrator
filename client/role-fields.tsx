import { SettingsSelect } from "@getpaseo/plugin/client/ui";
import { ROLE_LABELS, type Profile, type Role, type RoleChoice } from "../shared/settings";
import { thinkingChoices, useThinkingLevels } from "./catalog";

export const THINKING_LABELS: Record<Role, string> = {
  planner: "Réflexion du planificateur",
  implementer: "Réflexion de l'implémenteur",
  reviewer: "Réflexion du relecteur",
};

/** A role's profile picker, followed by its reasoning picker when the profile's model has levels. */
export function RoleFields({
  role,
  profiles,
  choice,
  hint,
  onChange,
}: {
  role: Role;
  profiles: Profile[];
  choice: RoleChoice;
  hint?: string;
  onChange(choice: RoleChoice): void;
}) {
  const profile = profiles.find((candidate) => candidate.id === choice.profile);
  const levels = useThinkingLevels(profile?.provider, profile?.model);
  return (
    <>
      <SettingsSelect
        label={ROLE_LABELS[role]}
        hint={hint}
        value={choice.profile}
        options={profiles.map((candidate) => ({ label: candidate.label, value: candidate.id }))}
        // A level belongs to a model: a new profile starts from its own.
        onValueChange={(profileId) => onChange({ profile: profileId, thinking: null })}
      />
      {levels.length > 0 ? (
        <SettingsSelect
          label={THINKING_LABELS[role]}
          value={choice.thinking ?? ""}
          options={thinkingChoices(levels, profile?.thinking)}
          onValueChange={(level) => onChange({ profile: choice.profile, thinking: level || null })}
        />
      ) : null}
    </>
  );
}
