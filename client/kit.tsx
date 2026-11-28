import type { PluginTheme } from "@getpaseo/plugin";
import { Pressable, Text, View } from "react-native";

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
