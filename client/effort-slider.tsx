import type { PluginTheme } from "@getpaseo/plugin";
import { Pressable, Text, View } from "react-native";
import type { ThinkingLevel } from "./catalog";
import { useText } from "./i18n";

const STOP = 16;
const TRACK = 4;
const LABEL_WIDTH = 76;

export function EffortSlider({
  levels,
  note,
  level,
  isDefault,
  theme,
  disabled,
  onLevel,
}: {
  levels: ThinkingLevel[];
  note?: string;
  level: string | null;
  isDefault: boolean;
  theme: PluginTheme;
  disabled: boolean;
  onLevel?: (level: string) => void;
}) {
  const { t } = useText();
  const selected = levels.findIndex((entry) => entry.id === level);
  // The chosen level already stands out under the track; the header only says when nothing is forced.
  let summary = "";
  if (levels.length === 0) summary = note ?? t("editor.effortNone");
  else if (isDefault) summary = t("editor.effortDefault");
  const header = (
    <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>{t("editor.effort")}</Text>
      <Text
        style={{ flexShrink: 1, color: theme.colors.foregroundMuted, fontSize: 12, fontStyle: "italic" }}
        numberOfLines={1}
      >
        {summary}
      </Text>
    </View>
  );
  if (levels.length === 0) return header;

  const color = isDefault ? theme.colors.foregroundMuted : theme.colors.accent;
  const position = (index: number) => (levels.length === 1 ? 50 : (index / (levels.length - 1)) * 100);
  const enabled = Boolean(onLevel) && !disabled;

  return (
    <View style={{ gap: 6 }}>
      {header}
      {/* Each stop sits at its exact share of the track, which starts and ends half a stop in. */}
      <View style={{ height: STOP + 8, justifyContent: "center", marginHorizontal: STOP / 2 }}>
        <View style={{ height: TRACK, borderRadius: TRACK / 2, backgroundColor: theme.colors.border }} />
        {selected > 0 ? (
          <View
            style={{
              position: "absolute",
              left: 0,
              width: `${position(selected)}%`,
              height: TRACK,
              borderRadius: TRACK / 2,
              backgroundColor: color,
            }}
          />
        ) : null}
        {levels.map((entry, index) => {
          const isSelected = index === selected;
          const reached = selected !== -1 && index < selected;
          return (
            <Pressable
              key={entry.id}
              accessibilityRole="button"
              accessibilityLabel={t("editor.effortLevel", { level: entry.label })}
              accessibilityState={{ selected: isSelected, disabled: !enabled }}
              disabled={!enabled}
              onPress={() => onLevel?.(entry.id)}
              hitSlop={10}
              style={{
                position: "absolute",
                left: `${position(index)}%`,
                marginLeft: -STOP / 2,
                width: STOP,
                height: STOP,
                borderRadius: STOP / 2,
                borderWidth: isSelected ? 4 : 2,
                borderColor: isSelected || reached ? color : theme.colors.border,
                backgroundColor: reached ? color : theme.colors.surface0,
              }}
            />
          );
        })}
      </View>
      <View style={{ height: 18, marginHorizontal: STOP / 2 }}>
        {levels.map((entry, index) => {
          const first = index === 0;
          const last = index === levels.length - 1 && levels.length > 1;
          return (
            <Pressable
              key={entry.id}
              accessibilityElementsHidden
              importantForAccessibility="no"
              disabled={!enabled}
              onPress={() => onLevel?.(entry.id)}
              style={{
                position: "absolute",
                left: `${position(index)}%`,
                width: LABEL_WIDTH,
                marginLeft: first ? -STOP / 2 : last ? -LABEL_WIDTH + STOP / 2 : -LABEL_WIDTH / 2,
              }}
            >
              <Text
                style={{
                  textAlign: first ? "left" : last ? "right" : "center",
                  fontSize: 12,
                  color: index === selected ? color : theme.colors.foregroundMuted,
                  fontWeight: index === selected ? "700" : "400",
                }}
                numberOfLines={1}
              >
                {entry.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
