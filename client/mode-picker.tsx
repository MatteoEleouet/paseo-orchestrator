import type { PluginTheme } from "@getpaseo/plugin";
import { Text, View } from "react-native";
import { FULL_ACCESS } from "../shared/provider";
import { useText } from "./i18n";
import { ChoiceChip } from "./kit";

/** A mode the implementer can run in, as its provider declares it. */
export interface ModeChoice {
  id: string;
  label: string;
  /** Lets the agent act without asking for permission. */
  dangerous: boolean;
}

/**
 * A role's mode: automatic by default, full access whatever the model, or one of its provider's modes
 * that can act.
 */
export function ModePicker({
  modes,
  mode,
  autoMode,
  fullMode,
  note,
  dangerNote,
  theme,
  disabled,
  onMode,
}: {
  modes: ModeChoice[];
  /** Null for the automatic mode. */
  mode: string | null;
  /** What the automatic mode resolves to on this provider, when known. */
  autoMode: string | undefined;
  /** What full access resolves to on this provider, when known. */
  fullMode: string | undefined;
  /** Shown under a mode picked by hand. */
  note?: string;
  /** Shown, in red, under a mode that acts without asking. */
  dangerNote: string;
  theme: PluginTheme;
  disabled: boolean;
  onMode(mode: string | null): void;
}) {
  const { t } = useText();
  const auto = modes.find((entry) => entry.id === autoMode)?.label ?? autoMode;
  const full = modes.find((entry) => entry.id === fullMode)?.label ?? fullMode;
  const picked = modes.find((entry) => entry.id === mode);
  const fullAccess = mode === FULL_ACCESS;
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>{t("editor.mode")}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <ChoiceChip
          label={auto ? t("editor.modeAutoWith", { mode: auto }) : t("editor.modeAuto")}
          selected={mode === null}
          theme={theme}
          disabled={disabled}
          onPress={() => onMode(null)}
        />
        <ChoiceChip
          label={full ? t("editor.modeFullWith", { mode: full }) : t("editor.modeFull")}
          selected={fullAccess}
          tone="danger"
          theme={theme}
          disabled={disabled}
          onPress={() => onMode(FULL_ACCESS)}
        />
        {modes.map((entry) => (
          <ChoiceChip
            key={entry.id}
            label={entry.label}
            selected={entry.id === mode}
            tone={entry.dangerous ? "danger" : "neutral"}
            theme={theme}
            disabled={disabled}
            onPress={() => onMode(entry.id)}
          />
        ))}
      </View>
      {picked?.dangerous || fullAccess ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{dangerNote}</Text>
      ) : null}
      {fullAccess ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("editor.modeFullNote")}</Text> : null}
      {picked && !picked.dangerous && note ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{note}</Text>
      ) : null}
    </View>
  );
}
