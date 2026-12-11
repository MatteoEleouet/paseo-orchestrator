import type { PluginTheme } from "@getpaseo/plugin";
import { Pressable, Text, View } from "react-native";
import { ROLES, type Role, type Workflow } from "../shared/settings";
import { useText } from "./i18n";
import { workflowChips } from "./presentation";

/** Small building blocks shared by the panel and the timeline card, all drawn from theme tokens. */

export function StatusDot({ color }: { color: string }) {
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />;
}

export function Chip({ theme, label, value }: { theme: PluginTheme; label: string; value: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{value}</Text>
    </View>
  );
}

/** One choice among a few, such as a provider filter or a mode; the danger tone flags a risky one. */
export function ChoiceChip({
  label,
  accessibilityLabel,
  selected,
  theme,
  onPress,
  tone = "neutral",
  disabled = false,
}: {
  label: string;
  accessibilityLabel?: string;
  selected: boolean;
  theme: PluginTheme;
  onPress(): void;
  tone?: "neutral" | "danger";
  disabled?: boolean;
}) {
  const color = tone === "danger" ? theme.colors.statusDanger : theme.colors.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: selected || tone === "danger" ? color : theme.colors.border,
        backgroundColor: selected ? color : pressed ? theme.colors.surface2 : "transparent",
        opacity: disabled ? 0.5 : 1,
      })}
    >
      <Text
        style={{
          fontSize: 12,
          fontWeight: "600",
          color: selected ? theme.colors.accentForeground : tone === "danger" ? color : theme.colors.foregroundMuted,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Who plays each role of a run, as `roleLabel` names them, and with the run's workflow what each step does:
 * whether the plan waited for approval, the reviewer, the fix rounds, the delivery.
 */
export function RoleChips({ theme, roles, workflow }: { theme: PluginTheme; roles: Record<Role, string>; workflow?: Workflow }) {
  const { t } = useText();
  const details = workflow ? workflowChips(t, workflow) : null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {ROLES.map((role) => (
        <Chip key={role} theme={theme} label={t(`roleShort.${role}`)} value={details ? `${roles[role]} · ${details[role]}` : roles[role]} />
      ))}
      {details ? <Chip theme={theme} label={t("workflow.delivery")} value={details.delivery} /> : null}
    </View>
  );
}

export function Button({
  theme,
  label,
  onPress,
  tone = "primary",
  disabled = false,
}: {
  theme: PluginTheme;
  label: string;
  onPress(): void;
  tone?: "primary" | "secondary" | "danger";
  disabled?: boolean;
}) {
  const background = tone === "primary" ? theme.colors.accent : theme.colors.surface2;
  const foreground =
    tone === "primary"
      ? theme.colors.accentForeground
      : tone === "danger"
        ? theme.colors.statusDanger
        : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 8,
        backgroundColor: background,
        opacity: disabled ? 0.5 : 1,
        alignSelf: "flex-start",
      }}
    >
      <Text style={{ color: foreground, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}
