import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { DEFAULT_WORKFLOW_ID, sameLabel, type WorkflowPreset } from "../shared/settings";
import { useText } from "./i18n";
import { Button, ChoiceChip } from "./kit";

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
}: {
  theme: PluginTheme;
  /** The default workflow first, then the saved ones. */
  presets: WorkflowPreset[];
  current: string;
  modified: boolean;
  saving: boolean;
  onPick(preset: WorkflowPreset): void;
  onSave(label: string): void;
}) {
  const { t } = useText();
  const [name, setName] = useState("");
  const label = name.trim();
  const nameOf = (preset: WorkflowPreset) => (preset.id === DEFAULT_WORKFLOW_ID ? t("workflow.defaultName") : preset.label);
  const replaces = presets.some((preset) => preset.id !== DEFAULT_WORKFLOW_ID && sameLabel(preset.label, label));
  // The default follows the settings: a saved workflow cannot take its name.
  const savable = label !== "" && !saving && !sameLabel(label, t("workflow.defaultName"));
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
        {modified ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("workflow.modified")}</Text> : null}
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
        {current === DEFAULT_WORKFLOW_ID ? t("workflow.defaultHint") : t("workflow.presetHint")}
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
