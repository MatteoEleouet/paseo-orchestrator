import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { BUILT_IN_WORKFLOWS, sameLabel, type WorkflowPreset } from "../shared/settings";
import { useText } from "./i18n";
import { Button, ChoiceChip } from "./kit";
import { builtInWorkflowText } from "./presentation";

/**
 * The named workflows, one chip each, the one in use marked and flagged when changed since; under them, the
 * field that saves what the dialog holds under a name. Saving under a name already taken replaces that one.
 */
export function WorkflowPicker({
  theme,
  presets,
  current,
  modified,
  saving,
  onPick,
  onSave,
  onRestore,
}: {
  theme: PluginTheme;
  /** The default workflow first, then the saved ones. */
  presets: WorkflowPreset[];
  current: string;
  modified: boolean;
  saving: boolean;
  onPick(preset: WorkflowPreset): void;
  onSave(label: string): void;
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
  const nameOf = (preset: WorkflowPreset) => builtIn.get(preset.id)?.name ?? preset.label;
  const replaces = presets.some((preset) => !builtIn.has(preset.id) && sameLabel(preset.label, label));
  // A built-in workflow keeps its name: a saved one cannot take it.
  const savable = label !== "" && !saving && ![...builtIn.values()].some((entry) => sameLabel(label, entry.name));
  const submit = () => {
    if (!savable) return;
    onSave(label);
    setName("");
  };
  return (
    <View
      style={{
        gap: 10,
        padding: 14,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>{t("workflow.presets")}</Text>
        {modified ? (
          <>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("workflow.modified")} ·</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t("workflow.restore")} onPress={onRestore}>
              <Text style={{ color: theme.colors.accent, fontSize: 12, textDecorationLine: "underline" }}>{t("workflow.restore")}</Text>
            </Pressable>
          </>
        ) : null}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {presets.map((preset) => (
          <ChoiceChip
            key={preset.id}
            theme={theme}
            label={nameOf(preset)}
            selected={preset.id === current}
            onPress={() => onPick(preset)}
          />
        ))}
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        {builtIn.get(current)?.hint ?? t("workflow.presetHint")}
      </Text>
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
