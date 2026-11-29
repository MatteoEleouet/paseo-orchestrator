import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { stripAccents } from "../shared/format";
import type { ModelOption } from "./catalog";

/** A list longer than this gets a search field. */
const SEARCH_FROM = 8;
const MENU_MAX_HEIGHT = 320;

/** Case and accents aside, so « equipe » finds « Équipe ». */
function fold(text: string): string {
  return stripAccents(text).toLowerCase();
}

/**
 * The options under the field: a search, one chip per provider, and the list, gathered by provider
 * in the order they first appear. It opens on the current model's provider; typing searches them all.
 */
export function ModelMenu({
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
            <FilterChip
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

function FilterChip({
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
