import type { PluginTheme } from "@getpaseo/plugin";
import { Text, View } from "react-native";
import { useText } from "./i18n";
import { ChoiceChip } from "./kit";

/** A mode the implementer can run in, as its provider declares it. */
export interface ModeChoice {
  id: string;
  label: string;
  /** Lets the agent act without asking for permission. */
  dangerous: boolean;
}

/** The implementer's mode: automatic by default, or one of its provider's writing modes. */
export function ModePicker({
  modes,
  mode,
  autoMode,
  theme,
  disabled,
  onMode,
}: {
  modes: ModeChoice[];
  /** Null for the automatic mode. */
  mode: string | null;
  /** What the automatic mode resolves to on this provider, when known. */
  autoMode: string | undefined;
  theme: PluginTheme;
  disabled: boolean;
  onMode(mode: string | null): void;
}) {
  const { t } = useText();
  const auto = modes.find((entry) => entry.id === autoMode)?.label ?? autoMode;
  const picked = modes.find((entry) => entry.id === mode);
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
      {picked?.dangerous ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{t("editor.modeDangerous")}</Text>
      ) : null}
    </View>
  );
}
