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
  /** What the role may do in its working tree, shown as a badge. */
  access: "read" | "write";
  /** What ‹ › cycle through. */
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

/** Below this width a model name beside the slider gets cut, so the two stack. */
const SIDE_BY_SIDE_MIN_WIDTH = 620;

/** The whole team on one surface: per role, a model stepper and an effort slider over the model's levels. */
export function TeamEditor({ rows, theme, compact }: { rows: TeamRow[]; theme: PluginTheme; compact: boolean }) {
  // The host sizes its dialog and panels, so the editor measures the room it was given.
  const [width, setWidth] = useState(0);
  const sideBySide = !compact && width >= SIDE_BY_SIDE_MIN_WIDTH;
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ gap: compact ? 10 : 12 }}>
      {rows.map((row) => (
        <RoleCard key={row.key} row={row} theme={theme} compact={compact} sideBySide={sideBySide} />
      ))}
    </View>
  );
}

function RoleCard({
  row,
  theme,
  compact,
  sideBySide,
}: {
  row: TeamRow;
  theme: PluginTheme;
  compact: boolean;
  sideBySide: boolean;
}) {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const run = (work: () => void | Promise<void>) => {
    setPending(true);
    Promise.resolve()
      .then(work)
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)))
      .finally(() => setPending(false));
  };
  const { onSelect, onLevel } = row;

  return (
    <View
      style={{
        gap: 14,
        padding: compact ? 12 : 16,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        opacity: pending ? 0.6 : 1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View
          style={{
            width: 34,
            height: 34,
            borderRadius: 17,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: theme.colors.surface2,
          }}
        >
          <Icon name={row.icon} size={17} color={theme.colors.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.colors.foreground, fontWeight: "700", fontSize: 15 }}>{row.title}</Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
            {row.hint}
          </Text>
        </View>
        <Badge theme={theme} label={row.access === "read" ? "Lecture seule" : "Écrit le code"} />
      </View>
      <View
        style={{
          flexDirection: sideBySide ? "row" : "column",
          alignItems: sideBySide ? "center" : "stretch",
          gap: sideBySide ? 20 : 12,
        }}
      >
        <View style={{ flex: sideBySide ? 1.15 : undefined, minWidth: 0 }}>
          <ModelStepper
            row={row}
            theme={theme}
            disabled={pending}
            onSelect={onSelect ? (option) => run(() => onSelect(option)) : undefined}
          />
        </View>
        <View style={{ flex: sideBySide ? 1 : undefined, minWidth: 0 }}>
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
      </View>
    </View>
  );
}

function Badge({ theme, label }: { theme: PluginTheme; label: string }) {
  return (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
    </View>
  );
}

function ModelStepper({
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

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        padding: 6,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      }}
    >
      {canCycle ? (
        <StepButton theme={theme} icon="ChevronLeft" label={`Modèle précédent : ${row.title}`} disabled={disabled} onPress={() => step(-1)} />
      ) : null}
      <View style={{ flex: 1, minWidth: 0, paddingVertical: 4, paddingLeft: canCycle ? 0 : 8 }}>
        {/* A long name wraps rather than losing its end. */}
        <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "600" }} numberOfLines={2}>
          {row.current?.label ?? "Aucun modèle"}
        </Text>
        {row.current?.detail ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }} numberOfLines={2}>
            {row.current.detail}
          </Text>
        ) : null}
      </View>
      <Text
        style={{
          color: theme.colors.foregroundMuted,
          fontSize: 12,
          fontVariant: ["tabular-nums"],
          paddingRight: canCycle ? 0 : 8,
        }}
      >
        {onSelect ? `${index === -1 ? "–" : index + 1} / ${count}` : "fixé"}
      </Text>
      {canCycle ? (
        <StepButton theme={theme} icon="ChevronRight" label={`Modèle suivant : ${row.title}`} disabled={disabled} onPress={() => step(1)} />
      ) : null}
    </View>
  );
}

function StepButton({
  theme,
  icon,
  label,
  disabled,
  onPress,
}: {
  theme: PluginTheme;
  icon: string;
  label: string;
  disabled: boolean;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => ({
        width: 34,
        height: 34,
        borderRadius: 9,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed ? theme.colors.border : theme.colors.surface2,
      })}
    >
      <Icon name={icon} size={16} color={theme.colors.foreground} />
    </Pressable>
  );
}

const STOP = 16;
const TRACK = 4;
const LABEL_WIDTH = 76;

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
  const selected = levels.findIndex((entry) => entry.id === level);
  // The chosen level already stands out under the track; the header only says when nothing is forced.
  const summary = levels.length === 0 ? note : isDefault ? "par défaut" : "";
  const header = (
    <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>Effort</Text>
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
              accessibilityLabel={`Effort ${entry.label}`}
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
