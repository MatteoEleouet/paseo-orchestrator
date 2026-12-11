import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { stripAccents } from "../shared/format";
import { isFreeModelRef } from "../shared/provider";
import type { ModelOption } from "./catalog";
import { useText } from "./i18n";
import { ChoiceChip } from "./kit";

/** A list longer than this gets a search field. */
const SEARCH_FROM = 8;
const INITIAL_VISIBLE = 60;
const MENU_MAX_HEIGHT = 320;

/** Case and accents aside, so « equipe » finds « Équipe ». */
function fold(text: string): string {
  return stripAccents(text).toLowerCase();
}

/**
 * The options under the field: a search, one chip per provider (plus a Free filter when present), and a paginated list
 * gathered by provider in the order they first appear. It opens on the current model's provider; typing searches all.
 */
export function ModelMenu({
  options,
  current,
  note,
  loading = false,
  error = null,
  theme,
  compact,
  onSelect,
}: {
  options: ModelOption[];
  current: ModelOption | null;
  note?: string;
  /** The host is still listing its models: the list may grow. */
  loading?: boolean;
  /** Why the host could not list its models. */
  error?: string | null;
  theme: PluginTheme;
  compact: boolean;
  onSelect(option: ModelOption): void;
}) {
  const { t } = useText();
  const groupNames = useMemo(
    () => [...new Set(options.flatMap((option) => (option.group ? [option.group] : [])))],
    [options],
  );
  const indexed = useMemo(
    () =>
      options.map((option) => ({
        option,
        haystack: fold(`${option.label} ${option.detail} ${option.group ?? ""}`),
        free: isFreeModelRef(option.id, option.label),
      })),
    [options],
  );
  const hasFree = useMemo(() => indexed.some((entry) => entry.free), [indexed]);
  const [group, setGroup] = useState<string | null>(
    current?.group && groupNames.length > 1 && groupNames.includes(current.group) ? current.group : null,
  );
  const [freeOnly, setFreeOnly] = useState(false);
  const [limit, setLimit] = useState(INITIAL_VISIBLE);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const words = fold(query).split(/\s+/).filter(Boolean);
  // Options outside any provider, such as the default team, stay above whatever chip is on.
  const visible = indexed
    .filter(
      (entry) =>
        (group === null || entry.option.group === undefined || entry.option.group === group) &&
        (!freeOnly || entry.option.group === undefined || entry.free) &&
        words.every((word) => entry.haystack.includes(word)),
    )
    .map((entry) => entry.option);
  const shown = visible.slice(0, limit);
  const remaining = Math.max(0, visible.length - shown.length);
  const groups: { name: string | undefined; options: ModelOption[] }[] = [];
  for (const option of shown) {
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
              setLimit(INITIAL_VISIBLE);
              setQuery(text);
            }}
            placeholder={loading ? t("editor.loadingModels") : t("editor.searchPlaceholder", { count: options.length })}
            placeholderTextColor={theme.colors.foregroundMuted}
            accessibilityLabel={t("editor.searchLabel")}
            autoFocus={!compact}
            autoCorrect={false}
            autoCapitalize="none"
            onFocus={() => setSearching(true)}
            onBlur={() => setSearching(false)}
            // The field's border shows the focus; the browser's own outline would draw a second box.
            style={{ flex: 1, minWidth: 0, paddingVertical: 8, fontSize: 14, color: theme.colors.foreground, outlineStyle: "solid", outlineWidth: 0 }}
          />
          {query !== "" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("editor.clearSearch")}
              onPress={() => {
                setQuery("");
                setLimit(INITIAL_VISIBLE);
              }}
              style={{ padding: 4 }}
            >
              <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {groupNames.length > 1 || hasFree ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {groupNames.length > 1
            ? [null, ...groupNames].map((name) => (
                <ChoiceChip
                  key={name ?? ""}
                  label={name ?? t("editor.all")}
                  selected={group === name}
                  theme={theme}
                  onPress={() => {
                    setGroup(name);
                    setLimit(INITIAL_VISIBLE);
                  }}
                />
              ))
            : null}
          {hasFree ? (
            <ChoiceChip
              label={t("editor.freeOnly")}
              selected={freeOnly}
              theme={theme}
              onPress={() => {
                setFreeOnly((was) => !was);
                setLimit(INITIAL_VISIBLE);
              }}
            />
          ) : null}
        </View>
      ) : null}
      <ScrollView style={{ maxHeight: MENU_MAX_HEIGHT }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
        {groups.length === 0 && !loading ? (
          <Text style={{ padding: 10, fontSize: 13, color: theme.colors.foregroundMuted }}>{t("editor.noMatch")}</Text>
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
        {remaining > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setLimit((was) => was + INITIAL_VISIBLE)}
            style={({ pressed }) => ({
              alignItems: "center",
              paddingVertical: 8,
              borderRadius: 8,
              backgroundColor: pressed ? theme.colors.surface2 : "transparent",
            })}
          >
            <Text style={{ color: theme.colors.accent, fontSize: 13, fontWeight: "600" }}>
              {t("editor.showMore", { count: remaining })}
            </Text>
          </Pressable>
        ) : null}
        {loading ? (
          <Text style={{ padding: 10, fontSize: 13, color: theme.colors.foregroundMuted }}>{t("editor.loadingModels")}</Text>
        ) : null}
      </ScrollView>
      {error ? (
        <Text style={{ paddingHorizontal: 4, fontSize: 12, color: theme.colors.statusDanger }}>{t("editor.modelsError", { error })}</Text>
      ) : null}
      {note ?<Text style={{ paddingHorizontal: 4, fontSize: 12, color: theme.colors.foregroundMuted }}>{note}</Text> : null}
    </View>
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
