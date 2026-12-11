import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useRef, useState, type ReactNode } from "react";
import { Modal as NativeModal, Pressable, ScrollView, Switch, Text, View } from "react-native";
import { DELIVERIES, type Delivery } from "../shared/settings";
import type { ModelCatalog } from "./catalog";
import { useText } from "./i18n";
import { Button, ChoiceChip } from "./kit";
import { ModelMenu } from "./model-menu";
import { deliveryLabel } from "./presentation";
import { RoleControls, SIDE_BY_SIDE_MIN_WIDTH, StepCard, type TeamRow } from "./team-editor";

/**
 * Paseo's plugin dialog is capped at 520 px and takes no width, too narrow for four steps with a model each.
 * This one is drawn with React Native's own modal: as wide as the window allows, up to `MAX_WIDTH`.
 */
const MAX_WIDTH = 1040;
/** From this inner width a step shows its role on the left and its options on the right. */
const TWO_COLUMNS_MIN_WIDTH = 760;
/** A dimmed backdrop reads the same in light and dark themes. */
const BACKDROP = "rgba(0, 0, 0, 0.55)";

export function WideDialog({
  open,
  title,
  icon,
  theme,
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  icon: string;
  theme: PluginTheme;
  onClose(): void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useText();
  return (
    <NativeModal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("workflow.close")}
          onPress={onClose}
          style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: BACKDROP }}
        />
        <View
          accessibilityViewIsModal
          style={{
            width: "100%",
            maxWidth: MAX_WIDTH,
            maxHeight: "92%",
            borderRadius: 16,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              paddingHorizontal: 20,
              paddingVertical: 14,
              borderBottomWidth: 1,
              borderBottomColor: theme.colors.border,
            }}
          >
            <Icon name={icon} size={18} color={theme.colors.accent} />
            <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: 16, fontWeight: "700" }}>{title}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("workflow.close")}
              onPress={onClose}
              style={({ pressed }) => ({ padding: 6, borderRadius: 8, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}
            >
              <Icon name="X" size={18} color={theme.colors.foregroundMuted} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>{children}</ScrollView>
          {footer ? (
            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                paddingHorizontal: 20,
                paddingVertical: 12,
                borderTopWidth: 1,
                borderTopColor: theme.colors.border,
              }}
            >
              {footer}
            </View>
          ) : null}
        </View>
      </View>
    </NativeModal>
  );
}

/** One step of the workflow: its role's model when it has one, and its options. */
export interface WorkflowStep {
  key: string;
  title: string;
  hint: string;
  icon: string;
  badge?: string;
  row?: TeamRow;
  options: ReactNode;
  /** The options most runs leave alone, folded under "Advanced options" until asked for. */
  advanced?: ReactNode;
  /** One of the advanced options differs from the default: the fold says so. */
  advancedChanged?: boolean;
  /** A card of the whole run rather than one of its steps: it takes no number. */
  unnumbered?: boolean;
  /** The switch that turns the step on or off, shown beside its title. */
  toggle?: ReactNode;
  /** A step turned off: its settings stay, greyed out and inert, under a line that says so. */
  off?: { note: string };
}

/** The steps in their order, each a card; a wide room puts the role on the left and the options on the right. */
export function WorkflowEditor({ steps, theme }: { steps: WorkflowStep[]; theme: PluginTheme }) {
  const { t } = useText();
  const [width, setWidth] = useState(0);
  // One model menu open at a time.
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  // The steps whose advanced options are unfolded.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const twoColumns = width >= TWO_COLUMNS_MIN_WIDTH;
  // The left column takes about three fifths of the card, minus its padding.
  const roleWidth = twoColumns ? width * 0.58 - 32 : width - 32;
  const toggleFold = (key: string) =>
    setUnfolded((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  let number = 0;
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ gap: 12 }}>
      {steps.map((step) => (
        <StepCard
          key={step.key}
          theme={theme}
          compact={false}
          icon={step.icon}
          title={step.title}
          hint={step.hint}
          badge={step.off ? undefined : step.badge}
          number={step.unnumbered ? undefined : ++number}
          trailing={step.toggle}
        >
          {step.off ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{step.off.note}</Text> : null}
          <View
            pointerEvents={step.off ? "none" : "auto"}
            accessibilityElementsHidden={Boolean(step.off)}
            style={{ flexDirection: twoColumns ? "row" : "column", gap: twoColumns ? 24 : 16, opacity: step.off ? 0.35 : 1 }}
          >
            {step.row ? (
              <View style={{ flex: twoColumns ? 1.4 : undefined, minWidth: 0 }}>
                <RoleControls
                  row={step.row}
                  theme={theme}
                  compact={false}
                  sideBySide={roleWidth >= SIDE_BY_SIDE_MIN_WIDTH}
                  menuOpen={openMenu === step.key}
                  onMenuOpen={(open) => setOpenMenu(open ? step.key : null)}
                />
              </View>
            ) : null}
            <View style={{ flex: twoColumns ? 1 : undefined, minWidth: 0, gap: 14 }}>
              {step.options}
              {step.advanced ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: unfolded.has(step.key) }}
                  onPress={() => toggleFold(step.key)}
                  hitSlop={6}
                  style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" }}
                >
                  <Icon name={unfolded.has(step.key) ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.accent} />
                  <Text style={{ color: theme.colors.accent, fontSize: 13, fontWeight: "600" }}>
                    {unfolded.has(step.key)
                      ? t("workflow.hideAdvanced")
                      : t(step.advancedChanged ? "workflow.advancedChanged" : "workflow.advanced")}
                  </Text>
                </Pressable>
              ) : null}
              {step.advanced && unfolded.has(step.key) ? step.advanced : null}
            </View>
          </View>
        </StepCard>
      ))}
    </View>
  );
}

/**
 * A labelled option, with what it does under its label and whether it still follows the default. A switch or a
 * stepper sits beside the label; a group of chips, `stacked`, goes under it, where it has the whole width.
 */
export function OptionRow({
  theme,
  label,
  hint,
  isDefault,
  onReset,
  stacked = false,
  children,
}: {
  theme: PluginTheme;
  label: string;
  hint?: string;
  isDefault: boolean;
  onReset(): void;
  stacked?: boolean;
  children: ReactNode;
}) {
  const { t } = useText();
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{label}</Text>
        {stacked ? null : children}
      </View>
      {stacked ? children : null}
      {hint ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{hint}</Text> : null}
      {/* Quiet while it follows the settings; once changed, a link brings the settings' value back. */}
      {isDefault ? null : (
        <Pressable accessibilityRole="button" onPress={onReset} style={{ alignSelf: "flex-start" }}>
          <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>{t("workflow.reset")}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** A switch, named for screen readers after the option it turns on or off. */
export function OptionSwitch({
  theme,
  label,
  value,
  onChange,
}: {
  theme: PluginTheme;
  label: string;
  value: boolean;
  onChange(value: boolean): void;
}) {
  return (
    <Switch
      accessibilityLabel={label}
      value={value}
      onValueChange={onChange}
      trackColor={{ false: theme.colors.border, true: theme.colors.accent }}
      thumbColor={value ? theme.colors.accentForeground : theme.colors.foregroundMuted}
    />
  );
}

/** A whole number between two bounds, one step at a time. */
export function Stepper({
  theme,
  label,
  value,
  min,
  max,
  onChange,
}: {
  theme: PluginTheme;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange(value: number): void;
}) {
  const { t } = useText();
  const button = (icon: string, next: number, accessibilityLabel: string) => {
    const disabled = next < min || next > max;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => onChange(next)}
        style={({ pressed }) => ({
          width: 30,
          height: 30,
          borderRadius: 8,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface0,
          opacity: disabled ? 0.4 : 1,
        })}
      >
        <Icon name={icon} size={14} color={theme.colors.foreground} />
      </Pressable>
    );
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {button("Minus", value - 1, t("workflow.decrease", { label }))}
      <Text style={{ minWidth: 20, textAlign: "center", color: theme.colors.foreground, fontSize: 15, fontWeight: "700" }}>
        {value}
      </Text>
      {button("Plus", value + 1, t("workflow.increase", { label }))}
    </View>
  );
}

/** The ways to deliver, one chip each; the hint under them tells what the picked one does. */
export function DeliveryChoice({ theme, value, onChange }: { theme: PluginTheme; value: Delivery; onChange(value: Delivery): void }) {
  const { t } = useText();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {DELIVERIES.map((delivery) => (
        <ChoiceChip
          key={delivery}
          theme={theme}
          label={deliveryLabel(t, delivery)}
          selected={value === delivery}
          onPress={() => onChange(delivery)}
        />
      ))}
    </View>
  );
}

/**
 * The user's own words for a role, saved when the field loses focus rather than on every key. Empty follows the
 * settings' words for the role.
 */
export function InstructionsField({
  theme,
  value,
  placeholder,
  label,
  onSave,
}: {
  theme: PluginTheme;
  value: string;
  placeholder: string;
  label: string;
  onSave(text: string): void;
}) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  // A value changed elsewhere (a workflow picked) replaces what is shown, unless it is being typed.
  if (value !== shown) {
    setShown(value);
    setText(value);
  }
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{label}</Text>
      <TextInput
        multiline
        value={text}
        onChangeText={setText}
        onBlur={() => {
          if (text !== value) onSave(text);
        }}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        accessibilityLabel={label}
        maxLength={4000}
        style={{
          minHeight: 64,
          padding: 10,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          color: theme.colors.foreground,
          fontSize: 13,
          textAlignVertical: "top",
        }}
      />
    </View>
  );
}

/** Single-line command input that normalizes whitespace and commits once per change on blur/submit. */
export function CommandField({
  theme,
  value,
  placeholder,
  label,
  hint,
  isDefault = true,
  onReset,
  onSave,
}: {
  theme: PluginTheme;
  value: string;
  placeholder: string;
  label?: string;
  hint?: string;
  isDefault?: boolean;
  onReset?: () => void;
  onSave(text: string): void;
}) {
  const { t } = useText();
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  const committed = useRef(value);
  if (value !== shown) {
    setShown(value);
    setText(value);
    committed.current = value;
  }
  const commit = () => {
    const trimmed = text.trim();
    if (trimmed !== text) setText(trimmed);
    if (trimmed === committed.current) return;
    committed.current = trimmed;
    onSave(trimmed);
  };
  return (
    <View style={{ gap: 6 }}>
      {label ? <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{label}</Text> : null}
      <TextInput
        value={text}
        onChangeText={setText}
        onBlur={commit}
        onSubmitEditing={commit}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        accessibilityLabel={label ?? placeholder}
        maxLength={1000}
        autoCapitalize="none"
        autoCorrect={false}
        style={{
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          color: theme.colors.foreground,
          fontSize: 13,
        }}
      />
      {hint ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{hint}</Text> : null}
      {isDefault || !onReset ? null : (
        <Pressable accessibilityRole="button" onPress={onReset} style={{ alignSelf: "flex-start" }}>
          <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>{t("workflow.reset")}</Text>
        </Pressable>
      )}
    </View>
  );
}

/**
 * Ordered list of fallback models for one role, edited with the searchable ModelMenu and removable chips.
 */
export function FallbackEditor({
  theme,
  label,
  hint,
  compact = false,
  disabled = false,
  excludeRef,
  value,
  catalog,
  isDefault = true,
  onReset,
  onChange,
}: {
  theme: PluginTheme;
  label: string;
  hint?: string;
  compact?: boolean;
  disabled?: boolean;
  excludeRef?: string;
  value: readonly string[];
  catalog: ModelCatalog;
  isDefault?: boolean;
  onReset?: () => void;
  onChange(next: string[]): void;
}) {
  const { t } = useText();
  const [open, setOpen] = useState(false);
  const taken = new Set([
    ...value.map((ref) => catalog.canonicalRef(ref)),
    ...(excludeRef ? [catalog.canonicalRef(excludeRef)] : []),
  ]);
  const options = catalog.options("write").filter((option) => !taken.has(catalog.canonicalRef(option.id)) && !option.disabled);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{label}</Text>
        <Button
          theme={theme}
          tone="secondary"
          disabled={disabled}
          label={t(open && !disabled ? "workflow.closeFallback" : "workflow.addFallback")}
          onPress={() => setOpen((was) => !was)}
        />
      </View>
      {hint ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{hint}</Text> : null}
      {value.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("settings.fallbacksEmpty")}</Text>
      ) : (
        <View style={{ gap: 6 }}>
          {value.map((ref, index) => {
            const move = (delta: -1 | 1) => {
              const target = index + delta;
              if (target < 0 || target >= value.length) return;
              const next = [...value];
              [next[index], next[target]] = [next[target], next[index]];
              onChange(next);
            };
            const actionStyle = (btnDisabled: boolean) => ({
              padding: 4,
              borderRadius: 6,
              opacity: btnDisabled ? 0.35 : 1,
            });
            return (
              <View
                key={`${ref}-${index}`}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingVertical: 5,
                  paddingHorizontal: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface0,
                }}
              >
                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>
                  {`${index + 1}. ${catalog.describeRef(ref).label}`}
                </Text>
                {value.length > 1 ? (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("workflow.moveUp")}
                      disabled={disabled || index === 0}
                      onPress={() => move(-1)}
                      style={() => actionStyle(disabled || index === 0)}
                    >
                      <Icon name="ArrowUp" size={14} color={theme.colors.foregroundMuted} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("workflow.moveDown")}
                      disabled={disabled || index === value.length - 1}
                      onPress={() => move(1)}
                      style={() => actionStyle(disabled || index === value.length - 1)}
                    >
                      <Icon name="ArrowDown" size={14} color={theme.colors.foregroundMuted} />
                    </Pressable>
                  </>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("workflow.removeFallback")}
                  disabled={disabled}
                  onPress={() => onChange(value.filter((_, idx) => idx !== index))}
                  style={() => actionStyle(disabled)}
                >
                  <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
                </Pressable>
              </View>
            );
          })}
        </View>
      )}
      {open && !disabled ? (
        <ModelMenu
          options={options}
          current={null}
          loading={catalog.loading}
          error={catalog.error}
          theme={theme}
          compact={compact}
          onSelect={(option) => {
            setOpen(false);
            if (!taken.has(catalog.canonicalRef(option.id))) onChange([...value, option.id]);
          }}
        />
      ) : null}
      {isDefault || !onReset ? null : (
        <Pressable accessibilityRole="button" disabled={disabled} onPress={onReset} style={{ alignSelf: "flex-start", opacity: disabled ? 0.5 : 1 }}>
          <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>{t("workflow.reset")}</Text>
        </Pressable>
      )}
    </View>
  );
}
