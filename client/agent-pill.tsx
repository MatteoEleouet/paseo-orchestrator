import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginSurfaceProps, useAgent } from "@getpaseo/plugin/client";
import { Pressable, Text } from "react-native";
import { agentBadge } from "./presentation";

export type Navigation = PluginSurfaceProps["navigation"];

/** One agent of a run, with its live state from the app's cache; pressing it opens the agent. */
export function AgentPill({
  agentId,
  label,
  theme,
  navigation,
}: {
  agentId: string;
  label: string;
  theme: PluginTheme;
  navigation: Navigation;
}) {
  const agent = useAgent(agentId, ({ status, attentionReason }) => ({ status, attention: attentionReason }));
  const badge = agentBadge(theme, agent);
  const open = navigation ? () => navigation.openAgent({ agentId }) : undefined;
  return (
    <Pressable
      accessibilityRole={open ? "button" : undefined}
      accessibilityLabel={`${label}, ${badge.description}`}
      disabled={!open}
      onPress={open}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: badge.color,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <Text style={{ color: badge.color, fontWeight: "700", fontSize: 12 }}>{badge.symbol}</Text>
      <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}
