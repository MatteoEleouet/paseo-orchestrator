import type { PluginTheme } from "@getpaseo/plugin";
import { Text, View } from "react-native";
import { FULL_ACCESS } from "../shared/provider";
import { useText } from "./i18n";
import { ChoiceChip } from "./kit";

/** A mode the role can run in, as its provider declares it. */
export interface ModeChoice {
  id: string;
  label: string;
}

/**
 * A role's mode: its default, full access whatever the model, or one of its provider's modes that act
 * without asking. A run works unattended, so modes that stop to ask are not offered; each mode shows once.
 */
export function ModePicker({
  modes,
  mode,
  autoMode,
  autoModeId,
  fullMode,
  fullModeId,
  theme,
  disabled,
  onMode,
}: {
  modes: ModeChoice[];
  /** Null for the default mode. */
  mode: string | null;
  /** The name and id of the mode the default resolves to on this provider, when known. */
  autoMode: string | undefined;
  autoModeId: string | undefined;
  /** The name and id of the mode full access resolves to on this provider, when known. */
  fullMode: string | undefined;
  fullModeId: string | undefined;
  theme: PluginTheme;
  disabled: boolean;
  onMode(mode: string | null): void;
}) {
  const { t } = useText();
  // Full access and the default may be the same mode: one chip then, the default's.
  const fullIsDefault = fullModeId !== undefined && fullModeId === autoModeId;
  const others = modes.filter((entry) => entry.id !== autoModeId && entry.id !== fullModeId);
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>{t("editor.mode")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <ChoiceChip
          label={autoMode ? t("editor.modeAutoWith", { mode: autoMode }) : t("editor.modeAuto")}
          selected={mode === null || mode === autoModeId || (fullIsDefault && mode === FULL_ACCESS)}
          theme={theme}
          disabled={disabled}
          onPress={() => onMode(null)}
        />
        {fullIsDefault ? null : (
          <ChoiceChip
            label={fullMode ? t("editor.modeFullWith", { mode: fullMode }) : t("editor.modeFull")}
            selected={mode === FULL_ACCESS || (mode !== null && mode === fullModeId && mode !== autoModeId)}
            theme={theme}
            disabled={disabled}
            onPress={() => onMode(FULL_ACCESS)}
          />
        )}
        {others.map((entry) => (
          <ChoiceChip
            key={entry.id}
            label={entry.label}
            selected={entry.id === mode}
            theme={theme}
            disabled={disabled}
            onPress={() => onMode(entry.id)}
          />
        ))}
      </View>
    </View>
  );
}
