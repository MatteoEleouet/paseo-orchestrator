import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { BUILT_IN_WORKFLOWS, sameLabel, type Pattern, type WorkflowPreset } from "../shared/settings";
import { useText, type Translate } from "./i18n";
import { Button, ChoiceChip } from "./kit";
import { builtInWorkflowText } from "./presentation";

/** What each way of working's card says: what it does, and when it fits. */
function cardText(t: Translate, pattern: Pattern): { text: string; best: string } {
  if (pattern === "lead") return { text: t("workflow.leadCard"), best: t("workflow.leadBest") };
  if (pattern === "advisor") return { text: t("workflow.advisorCard"), best: t("workflow.advisorBest") };
  return { text: t("workflow.delegateCard"), best: t("workflow.delegateBest") };
}

/**
 * The ways of working as three cards, the one in use marked and flagged when changed since; the workflows the user
 * saved as chips under them; then the field that saves what the dialog holds under a name. Saving under a name
 * already taken replaces that one.
 */
export function WorkflowPicker({
  theme,
  presets,
  current,
  pattern,
  active,
  modified,
  saving,
  onPick,
  onSave,
  onRestore,
}: {
  theme: PluginTheme;
  /** The built-in workflows first, then the saved ones. */
  presets: WorkflowPreset[];
  current: string;
  /** The way of working the dialog shows. */
  pattern: Pattern;
  /** A started conversation's way of working; null for a new one, which any card sets freely. */
  active: Pattern | null;
  modified: boolean;
  saving: boolean;
  onPick(preset: WorkflowPreset): void;
  /** Resolves to whether the workflow was stored; the name typed stays until it was. */
  onSave(label: string): Promise<boolean>;
  /** Drops the changes made since the workflow in use was picked. */
  onRestore(): void;
}) {
  const { t } = useText();
  const [name, setName] = useState("");
  const label = name.trim();
  const builtIn = new Map(
    BUILT_IN_WORKFLOWS.flatMap((preset) => {
      const text = builtInWorkflowText(t, preset.id);
      return text ? [[preset.id, text] as const] : [];
    }),
  );
  const saved = presets.filter((preset) => !builtIn.has(preset.id));
  const replaces = saved.some((preset) => sameLabel(preset.label, label));
  // A built-in workflow keeps its name: a saved one cannot take it.
  const savable = label !== "" && !saving && ![...builtIn.values()].some((entry) => sameLabel(label, entry.name));
  const submit = () => {
    if (!savable) return;
    // Cleared once stored only: a refused save keeps the name, to try again.
    void onSave(label).then((stored) => {
      if (stored) setName((typed) => (typed.trim() === label ? "" : typed));
    });
  };
  const restore = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("workflow.modified")} ·</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t("workflow.restore")} onPress={onRestore} hitSlop={6}>
        <Text style={{ color: theme.colors.accent, fontSize: 12, textDecorationLine: "underline" }}>{t("workflow.restore")}</Text>
      </Pressable>
    </View>
  );
  const sectionTitle = (text: string) => (
    <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>{text}</Text>
  );
  const savedInUse = saved.some((preset) => preset.id === current);
  return (
    <View
      style={{
        gap: 12,
        padding: 14,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      {sectionTitle(t("workflow.waysOfWorking"))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {BUILT_IN_WORKFLOWS.map((preset) => {
          const way = preset.workflow.pattern ?? "delegate";
          const { text, best } = cardText(t, way);
          // The card of the way of working shown is marked, whether a built-in or a saved workflow set it.
          const selected = way === pattern;
          const tag = active === null ? best : way === active ? t("workflow.activeHere") : t("workflow.reloadsHere");
          return (
            <Pressable
              key={preset.id}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={builtIn.get(preset.id)?.name}
              onPress={() => onPick(preset)}
              style={({ pressed }) => ({
                flexGrow: 1,
                flexBasis: 220,
                gap: 6,
                padding: 12,
                borderRadius: 12,
                borderWidth: selected ? 2 : 1,
                borderColor: selected ? theme.colors.accent : theme.colors.border,
                backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface0,
              })}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "700" }}>{builtIn.get(preset.id)?.name}</Text>
              <Text style={{ color: selected ? theme.colors.accent : theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                {tag}
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{text}</Text>
            </Pressable>
          );
        })}
      </View>
      {/* Beside the cards, not inside one: a button within a button is not allowed. */}
      {modified && !savedInUse ? restore : null}
      {saved.length > 0 ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {sectionTitle(t("workflow.savedWorkflows"))}
            {modified && savedInUse ? restore : null}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {saved.map((preset) => (
              <ChoiceChip
                key={preset.id}
                theme={theme}
                label={preset.label}
                selected={preset.id === current}
                onPress={() => onPick(preset)}
              />
            ))}
          </View>
        </View>
      ) : null}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("workflow.presetHint")}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <TextInput
          value={name}
          onChangeText={setName}
          maxLength={60}
          placeholder={t("workflow.savePlaceholder")}
          placeholderTextColor={theme.colors.foregroundMuted}
          accessibilityLabel={t("workflow.saveLabel")}
          onSubmitEditing={submit}
          style={{
            flex: 1,
            minWidth: 0,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            color: theme.colors.foreground,
            fontSize: 14,
          }}
        />
        <Button
          theme={theme}
          tone="secondary"
          label={replaces ? t("workflow.replace") : t("workflow.save")}
          disabled={!savable}
          onPress={submit}
        />
      </View>
    </View>
  );
}
