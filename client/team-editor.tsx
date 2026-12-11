import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { errorMessage } from "../shared/format";
import type { ModelOption, ThinkingLevel } from "./catalog";
import { EffortSlider } from "./effort-slider";
import { useText } from "./i18n";
import { ModelMenu } from "./model-menu";
import { ModePicker, type ModeChoice } from "./mode-picker";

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
  /** The host is still listing its models, or could not: the menu says so. */
  menuLoading?: boolean;
  menuError?: string | null;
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
  /** The modes the role may run in besides its automatic one; absent for the planner and the default team. */
  modes?: ModeChoice[];
  /** The mode picked, or null for the default one. */
  mode?: string | null;
  /** The name and id of the mode the default resolves to on this provider. */
  autoMode?: string;
  autoModeId?: string;
  /** The name and id of the mode full access resolves to on this provider. */
  fullMode?: string;
  fullModeId?: string;
  onMode?: (mode: string | null) => void | Promise<void>;
}

/** Below this width a model name beside the slider gets cut, so the two stack. */
export const SIDE_BY_SIDE_MIN_WIDTH = 620;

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
  const { t } = useText();
  return (
    <StepCard theme={theme} compact={compact} icon={row.icon} title={row.title} hint={row.hint} badge={t(`access.${row.access}`)}>
      <RoleControls row={row} theme={theme} compact={compact} sideBySide={sideBySide} menuOpen={menuOpen} onMenuOpen={onMenuOpen} />
    </StepCard>
  );
}

/** A card of the team or the workflow: an icon, a title, a one-line hint, an optional badge, then its content. */
export function StepCard({
  theme,
  compact,
  icon,
  title,
  hint,
  badge,
  number,
  trailing,
  children,
}: {
  theme: PluginTheme;
  compact: boolean;
  icon: string;
  title: string;
  hint: string;
  badge?: string;
  /** The step's place in the workflow, shown before its title. */
  number?: number;
  /** A control at the right of the title, such as the switch that turns the step on or off. */
  trailing?: ReactNode;
  children: ReactNode;
}) {
  return (
    <View
      style={{
        gap: 14,
        padding: compact ? 12 : 16,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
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
          <Icon name={icon} size={17} color={theme.colors.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.colors.foreground, fontWeight: "700", fontSize: 15 }}>
            {number === undefined ? title : `${number}. ${title}`}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }} numberOfLines={3}>
            {hint}
          </Text>
        </View>
        {badge ? <Badge theme={theme} label={badge} /> : null}
        {trailing}
      </View>
      {children}
    </View>
  );
}

/** A role's model menu, effort slider and mode picker. */
export function RoleControls({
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
  /** The model field and the slider on one line, for a wide enough room. */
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
      .catch((error: unknown) => toast.error(errorMessage(error)))
      .finally(() => setPending(false));
  };
  const { onSelect, onLevel, onMode } = row;
  // Under its field when stacked; across the whole width when the field sits beside the slider.
  const menu =
    menuOpen && onSelect ? (
      <ModelMenu
        options={row.options}
        current={row.current}
        note={row.menuNote}
        loading={row.menuLoading}
        error={row.menuError}
        theme={theme}
        compact={compact}
        onSelect={(option) => {
          onMenuOpen(false);
          if (option.id !== row.current?.id) run(() => onSelect(option));
        }}
      />
    ) : null;

  return (
    <View style={{ gap: 14, opacity: pending ? 0.6 : 1 }}>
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
      {row.modes && onMode ? (
        <ModePicker
          modes={row.modes}
          mode={row.mode ?? null}
          autoMode={row.autoMode}
          autoModeId={row.autoModeId}
          fullMode={row.fullMode}
          fullModeId={row.fullModeId}
          theme={theme}
          disabled={pending}
          onMode={(mode) => run(() => onMode(mode))}
        />
      ) : null}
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
  const { t } = useText();
  const current = row.current;
  const second = current ? [current.group, current.detail].filter(Boolean).join(" · ") : "";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("editor.chooseModel", { role: row.title })}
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
          {current?.label ?? t("editor.noModel")}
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
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("editor.fixed")}</Text>
      )}
    </Pressable>
  );
}
