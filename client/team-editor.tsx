import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ThinkingLevel } from "./catalog";

/** A model a role can switch to, as the team editor shows it. */
export interface ModelOption {
  id: string;
  label: string;
  /** Second line: provider and model, or why it cannot run. */
  detail: string;
}

/** One role of the team: its model switcher and its reasoning slider. */
export interface TeamRow {
  key: string;
  title: string;
  hint: string;
  icon: string;
  /** What ◂ ▸ cycle through. */
  options: ModelOption[];
  /** The role's model now; it may sit outside `options`, such as a model picked elsewhere. */
  current: ModelOption | null;
  /** Absent when the model is fixed here. */
  onSelect?: (option: ModelOption) => void | Promise<void>;
  levels: ThinkingLevel[];
  /** Shown instead of the slider when the row has no levels; defaults to the model offering none. */
  levelNote?: string;
  /** The level in effect, the role's own or its model's default. */
  level: string | null;
  /** True when no level is forced and `level` is only the default. */
  levelIsDefault: boolean;
  onLevel?: (level: string) => void | Promise<void>;
}

/**
 * The whole team on one surface, one row per role: ◂ model ▸ with its position, then a notched
 * effort slider with one stop per reasoning level the model offers.
 */
export function TeamEditor({ rows, theme, compact }: { rows: TeamRow[]; theme: PluginTheme; compact: boolean }) {
  return (
    <View style={{ gap: 10 }}>
      {rows.map((row) => (
        <TeamRowView key={row.key} row={row} theme={theme} compact={compact} />
      ))}
    </View>
  );
}

function TeamRowView({ row, theme, compact }: { row: TeamRow; theme: PluginTheme; compact: boolean }) {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const run = (work: () => void | Promise<void>) => {
    setPending(true);
    Promise.resolve()
      .then(work)
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)))
      .finally(() => setPending(false));
  };
  const onSelect = row.onSelect;
  const onLevel = row.onLevel;

  return (
    <View
      style={{
        flexDirection: compact ? "column" : "row",
        alignItems: compact ? "stretch" : "center",
        gap: compact ? 10 : 16,
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        opacity: pending ? 0.6 : 1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, width: compact ? undefined : 150 }}>
        <Icon name={row.icon} size={18} color={theme.colors.accent} />
        <View style={{ flexShrink: 1 }}>
          <Text style={{ color: theme.colors.foreground, fontWeight: "700" }}>{row.title}</Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{row.hint}</Text>
        </View>
      </View>
      <ModelSwitcher
        row={row}
        theme={theme}
        disabled={pending}
        onSelect={onSelect ? (option) => run(() => onSelect(option)) : undefined}
      />
      <EffortSlider
        levels={row.levels}
        note={row.levelNote}
        level={row.level}
        isDefault={row.levelIsDefault}
        theme={theme}
        disabled={pending}
        onLevel={onLevel ? (level) => run(() => onLevel(level)) : undefined}
      />
    </View>
  );
}

function ModelSwitcher({
  row,
  theme,
  disabled,
  onSelect,
}: {
  row: TeamRow;
  theme: PluginTheme;
  disabled: boolean;
  onSelect?: (option: ModelOption) => void;
}) {
  const index = row.options.findIndex((option) => option.id === row.current?.id);
  const count = row.options.length;
  const canCycle = Boolean(onSelect) && count > 0 && !(count === 1 && index === 0);
  const step = (delta: number) => {
    if (!onSelect || count === 0) return;
    const from = index === -1 ? (delta > 0 ? -1 : 0) : index;
    onSelect(row.options[(from + delta + count) % count]);
  };
  const arrow = (name: string, delta: number, label: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label} : ${row.title}`}
      disabled={disabled || !canCycle}
      onPress={() => step(delta)}
      hitSlop={8}
      style={({ pressed }) => ({
        padding: 4,
        borderRadius: 6,
        opacity: canCycle ? 1 : 0.25,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <Icon name={name} size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
      {arrow("ChevronLeft", -1, "Modèle précédent")}
      <View style={{ flex: 1, minWidth: 0, alignItems: "center" }}>
        <Text style={{ color: theme.colors.accent, fontWeight: "700" }} numberOfLines={1}>
          {row.current?.label ?? "Aucun modèle"}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }} numberOfLines={1}>
          {row.current?.detail ?? ""}
        </Text>
      </View>
      {arrow("ChevronRight", 1, "Modèle suivant")}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, minWidth: 40, textAlign: "right" }}>
        {onSelect ? `${index === -1 ? "–" : index + 1} / ${count}` : "fixé"}
      </Text>
    </View>
  );
}

const STOP = 14;

function EffortSlider({
  levels,
  note = "non réglable pour ce modèle",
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
  if (levels.length === 0) {
    return (
      <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Effort</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontStyle: "italic" }}>{note}</Text>
      </View>
    );
  }
  const selected = levels.findIndex((entry) => entry.id === level);
  const active = isDefault ? theme.colors.foregroundMuted : theme.colors.accent;
  const label = selected === -1 ? "par défaut" : `${levels[selected].label}${isDefault ? " (défaut)" : ""}`;

  return (
    <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Effort</Text>
      <View style={{ flex: 1, flexDirection: "row", alignItems: "center", minWidth: 80 }}>
        {levels.map((entry, index) => {
          const reached = selected !== -1 && index <= selected;
          return (
            <View key={entry.id} style={{ flexDirection: "row", alignItems: "center", flex: index === 0 ? 0 : 1 }}>
              {index > 0 ? (
                <View style={{ flex: 1, height: 2, backgroundColor: reached ? active : theme.colors.border }} />
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Effort ${entry.label}`}
                accessibilityState={{ selected: index === selected, disabled: disabled || !onLevel }}
                disabled={disabled || !onLevel}
                onPress={() => onLevel?.(entry.id)}
                hitSlop={10}
                style={{
                  width: STOP,
                  height: STOP,
                  borderRadius: STOP / 2,
                  borderWidth: 2,
                  borderColor: reached ? active : theme.colors.border,
                  backgroundColor: index === selected ? active : reached ? active : theme.colors.surface0,
                  transform: [{ scale: index === selected ? 1.25 : 1 }],
                }}
              />
            </View>
          );
        })}
      </View>
      <Text
        style={{ color: isDefault ? theme.colors.foregroundMuted : theme.colors.foreground, fontSize: 12, minWidth: 64, textAlign: "right" }}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  );
}
