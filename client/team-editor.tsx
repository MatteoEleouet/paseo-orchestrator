import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ThinkingLevel } from "./catalog";

/** A model a role can switch to, as the team editor shows it. */
export interface ModelOption {
  id: string;
  label: string;
  /** Second line: the model id, what the option stands for, or why it cannot run. */
  detail: string;
  /** The provider's name, which the menu lists the option under. */
  group?: string;
  /** Listed but not selectable, such as a model whose provider this host cannot run. */
  disabled?: boolean;
}

/** One role of the team: its model menu and its reasoning slider. */
export interface TeamRow {
  key: string;
  title: string;
  hint: string;
  icon: string;
  /** What the role may do in its working tree, shown as a badge. */
  access: "read" | "write";
  /** What the model menu lists. */
  options: ModelOption[];
  /** A line under the menu, such as why some providers are missing from it. */
  menuNote?: string;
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

/** The whole team on one surface: per role, a model menu and an effort slider over the model's levels. */
export function TeamEditor({ rows, theme, compact }: { rows: TeamRow[]; theme: PluginTheme; compact: boolean }) {
  // The host sizes its dialog and panels, so the editor measures the room it was given.
  const [width, setWidth] = useState(0);
  const sideBySide = !compact && width >= SIDE_BY_SIDE_MIN_WIDTH;
  // One menu open at a time: opening a role's menu closes the other's.
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ gap: compact ? 10 : 12 }}>
      {rows.map((row) => (
        <RoleCard
          key={row.key}
          row={row}
          theme={theme}
          compact={compact}
          sideBySide={sideBySide}
          menuOpen={openMenu === row.key}
          onMenuOpen={(open) => setOpenMenu(open ? row.key : null)}
        />
      ))}
    </View>
  );
}

function RoleCard({
  row,
  theme,
  compact,
  sideBySide,
  menuOpen,
  onMenuOpen,
}: {
  row: TeamRow;
  theme: PluginTheme;
  compact: boolean;
  sideBySide: boolean;
  menuOpen: boolean;
  onMenuOpen(open: boolean): void;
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
  // Under its field when stacked; across the whole card when the field sits beside the slider.
  const menu =
    menuOpen && onSelect ? (
      <ModelMenu
        options={row.options}
        current={row.current}
        note={row.menuNote}
        theme={theme}
        compact={compact}
        onSelect={(option) => {
          onMenuOpen(false);
          if (option.id !== row.current?.id) run(() => onSelect(option));
        }}
      />
    ) : null;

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
          <ModelField
            row={row}
            theme={theme}
            open={menuOpen}
            disabled={pending}
            onPress={onSelect ? () => onMenuOpen(!menuOpen) : undefined}
          />
        </View>
        {sideBySide ? null : menu}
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
      {sideBySide ? menu : null}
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

function ModelField({
  row,
  theme,
  open,
  disabled,
  onPress,
}: {
  row: TeamRow;
  theme: PluginTheme;
  open: boolean;
  disabled: boolean;
  onPress?: () => void;
}) {
  const current = row.current;
  const second = current ? [current.group, current.detail].filter(Boolean).join(" · ") : "";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Choisir le modèle : ${row.title}`}
      accessibilityState={{ expanded: open, disabled: !onPress || disabled }}
      disabled={!onPress || disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: open ? theme.colors.accent : theme.colors.border,
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface0,
      })}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        {/* A long name wraps rather than losing its end. */}
        <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "600" }} numberOfLines={2}>
          {current?.label ?? "Aucun modèle"}
        </Text>
        {second ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }} numberOfLines={2}>
            {second}
          </Text>
        ) : null}
      </View>
      {onPress ? (
        <Icon name={open ? "ChevronUp" : "ChevronDown"} size={18} color={theme.colors.foregroundMuted} />
      ) : (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>fixé</Text>
      )}
    </Pressable>
  );
}

/** A list longer than this gets a search field. */
const SEARCH_FROM = 8;
const MENU_MAX_HEIGHT = 320;

/** Case and accents aside, so « equipe » finds « Équipe ». */
function fold(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/**
 * The options under the field: a search, one chip per provider, and the list, gathered by provider
 * in the order they first appear. It opens on the current model's provider; typing searches them all.
 */
function ModelMenu({
  options,
  current,
  note,
  theme,
  compact,
  onSelect,
}: {
  options: ModelOption[];
  current: ModelOption | null;
  note?: string;
  theme: PluginTheme;
  compact: boolean;
  onSelect(option: ModelOption): void;
}) {
  const groupNames = [...new Set(options.flatMap((option) => (option.group ? [option.group] : [])))];
  const [group, setGroup] = useState<string | null>(
    current?.group && groupNames.length > 1 && groupNames.includes(current.group) ? current.group : null,
  );
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const words = fold(query).split(/\s+/).filter(Boolean);
  // Options outside any provider, such as the default team, stay above whatever chip is on.
  const visible = options.filter(
    (option) =>
      (group === null || option.group === undefined || option.group === group) &&
      words.every((word) => fold(`${option.label} ${option.detail} ${option.group ?? ""}`).includes(word)),
  );
  const groups: { name: string | undefined; options: ModelOption[] }[] = [];
  for (const option of visible) {
    const entry = groups.find((candidate) => candidate.name === option.group);
    if (entry) entry.options.push(option);
    else groups.push({ name: option.group, options: [option] });
  }

  return (
    <View
      accessibilityRole="menu"
      style={{
        gap: 8,
        padding: 8,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      }}
    >
      {options.length > SEARCH_FROM ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 10,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: searching ? theme.colors.accent : theme.colors.border,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Icon name="Search" size={14} color={theme.colors.foregroundMuted} />
          <TextInput
            value={query}
            onChangeText={(text) => {
              // Starting a search looks through every provider; a chip can narrow it again.
              if (query === "" && text !== "") setGroup(null);
              setQuery(text);
            }}
            placeholder={`Rechercher parmi ${options.length} modèles`}
            placeholderTextColor={theme.colors.foregroundMuted}
            accessibilityLabel="Rechercher un modèle"
            autoFocus={!compact}
            autoCorrect={false}
            autoCapitalize="none"
            onFocus={() => setSearching(true)}
            onBlur={() => setSearching(false)}
            // The field's border shows the focus; the browser's own outline would draw a second box.
            style={{ flex: 1, minWidth: 0, paddingVertical: 8, fontSize: 14, color: theme.colors.foreground, outlineStyle: "solid", outlineWidth: 0 }}
          />
        </View>
      ) : null}
      {groupNames.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {[null, ...groupNames].map((name) => (
            <Chip
              key={name ?? ""}
              label={name ?? "Tous"}
              selected={group === name}
              theme={theme}
              onPress={() => setGroup(name)}
            />
          ))}
        </View>
      ) : null}
      <ScrollView style={{ maxHeight: MENU_MAX_HEIGHT }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
        {groups.length === 0 ? (
          <Text style={{ padding: 10, fontSize: 13, color: theme.colors.foregroundMuted }}>Aucun modèle ne correspond.</Text>
        ) : null}
        {groups.map((entry) => (
          <View key={entry.name ?? ""} style={{ gap: 2 }}>
            {/* With one provider shown, its chip already names it. */}
            {entry.name && group === null ? (
              <Text
                style={{
                  paddingHorizontal: 10,
                  paddingTop: 8,
                  paddingBottom: 2,
                  fontSize: 11,
                  fontWeight: "700",
                  letterSpacing: 0.6,
                  textTransform: "uppercase",
                  color: theme.colors.foregroundMuted,
                }}
              >
                {entry.name}
              </Text>
            ) : null}
            {entry.options.map((option) => (
              <MenuRow
                key={option.id}
                option={option}
                selected={option.id === current?.id}
                theme={theme}
                onSelect={onSelect}
              />
            ))}
          </View>
        ))}
      </ScrollView>
      {note ? <Text style={{ paddingHorizontal: 4, fontSize: 12, color: theme.colors.foregroundMuted }}>{note}</Text> : null}
    </View>
  );
}

function Chip({
  label,
  selected,
  theme,
  onPress,
}: {
  label: string;
  selected: boolean;
  theme: PluginTheme;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: selected ? theme.colors.accent : theme.colors.border,
        backgroundColor: selected ? theme.colors.accent : pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <Text
        style={{
          fontSize: 12,
          fontWeight: "600",
          color: selected ? theme.colors.accentForeground : theme.colors.foregroundMuted,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function MenuRow({
  option,
  selected,
  theme,
  onSelect,
}: {
  option: ModelOption;
  selected: boolean;
  theme: PluginTheme;
  onSelect(option: ModelOption): void;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityState={{ selected, disabled: option.disabled }}
      disabled={option.disabled}
      onPress={() => onSelect(option)}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingVertical: 8,
        paddingHorizontal: 10,
        borderRadius: 8,
        backgroundColor: pressed || hovered ? theme.colors.surface2 : "transparent",
        opacity: option.disabled ? 0.45 : 1,
      })}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: selected ? theme.colors.accent : theme.colors.foreground, fontSize: 14, fontWeight: selected ? "700" : "500" }}>
          {option.label}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{option.detail}</Text>
      </View>
      {selected ? <Icon name="Check" size={16} color={theme.colors.accent} /> : null}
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
