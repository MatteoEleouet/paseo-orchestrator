import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ROLES, type Role, type Workflow } from "../shared/settings";
import { addUsage, cachedShare, runTotalTokens, type RoleUsage, type RunUsage } from "../shared/usage";
import { useText } from "./i18n";
import { localCount, workflowChips } from "./presentation";

/** The notes a run card shows before "Show all": the latest, which say where the run stands. */
const NOTES_SHOWN = 3;

/** Small building blocks shared by the panel and the timeline card, all drawn from theme tokens. */

export function StatusDot({ color }: { color: string }) {
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />;
}

export function Chip({ theme, label, value }: { theme: PluginTheme; label: string; value: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{value}</Text>
    </View>
  );
}

/** One choice among a few, such as a provider filter or a mode; the danger tone flags a risky one. */
export function ChoiceChip({
  label,
  accessibilityLabel,
  selected,
  theme,
  onPress,
  tone = "neutral",
  disabled = false,
}: {
  label: string;
  accessibilityLabel?: string;
  selected: boolean;
  theme: PluginTheme;
  onPress(): void;
  tone?: "neutral" | "danger";
  disabled?: boolean;
}) {
  const color = tone === "danger" ? theme.colors.statusDanger : theme.colors.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: selected || tone === "danger" ? color : theme.colors.border,
        backgroundColor: selected ? color : pressed ? theme.colors.surface2 : "transparent",
        opacity: disabled ? 0.5 : 1,
      })}
    >
      <Text
        style={{
          fontSize: 12,
          fontWeight: "600",
          color: selected ? theme.colors.accentForeground : tone === "danger" ? color : theme.colors.foregroundMuted,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Who plays each role of a run, as `roleLabel` names them, and with the run's workflow what each step does:
 * whether the plan waited for approval, the reviewer, the fix rounds, the delivery.
 */
export function RoleChips({
  theme,
  roles,
  workflow,
  parallelism,
}: {
  theme: PluginTheme;
  roles: Record<Role, string>;
  workflow?: Workflow;
  /** What the plan chose, once there is one: it replaces the setting on the implementer's chip, with its reason. */
  parallelism?: { count: number; reason?: string };
}) {
  const { t } = useText();
  const details = workflow ? workflowChips(t, workflow, parallelism) : null;
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {ROLES.map((role) => (
          <Chip key={role} theme={theme} label={t(`roleShort.${role}`)} value={details ? `${roles[role]} · ${details[role]}` : roles[role]} />
        ))}
        {details ? <Chip theme={theme} label={t("workflow.delivery")} value={details.delivery} /> : null}
      </View>
      {parallelism?.reason ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }} numberOfLines={2}>
          {t("workflow.parallelismReason", { count: parallelism.count, reason: parallelism.reason })}
        </Text>
      ) : null}
    </View>
  );
}

/** A pressable pill with a status dot: what a team is doing, in the composer. */
export function ActivityPill({
  theme,
  color,
  border = color,
  label,
  accessibilityLabel,
  onPress,
}: {
  theme: PluginTheme;
  color: string;
  border?: string;
  label: string;
  accessibilityLabel: string;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: border,
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
      })}
    >
      <StatusDot color={color} />
      <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A small text link, such as one that unfolds a detail. */
export function TextLink({ theme, label, onPress, expanded }: { theme: PluginTheme; label: string; onPress(): void; expanded?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      hitSlop={6}
      style={{ alignSelf: "flex-start" }}
    >
      <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

/**
 * A run's tokens on one line, "1.2 M tokens · 85% from cache", the line per role on request; then its budget,
 * coloured as it nears its limit.
 */
export function UsageSummary({ theme, usage, budget }: { theme: PluginTheme; usage: RunUsage | undefined; budget: number }) {
  const { t, locale } = useText();
  const [detail, setDetail] = useState(false);
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };
  const used = runTotalTokens(usage);
  const roles = ROLES.flatMap((role) => {
    const entry = usage?.[role];
    return entry ? [{ role, usage: entry }] : [];
  });
  const all = roles.reduce<RoleUsage | undefined>((sum, entry) => addUsage(sum, entry.usage), undefined);
  const share = all ? cachedShare(all) : null;
  const tokens = localCount(used, locale);
  return (
    <>
      {used > 0 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Text style={muted}>{share === null ? t("run.taskTokens", { tokens }) : t("run.tokensSummary", { tokens, share })}</Text>
          {roles.length > 0 ? (
            <TextLink
              theme={theme}
              label={t(detail ? "run.hideTokenDetail" : "run.showTokenDetail")}
              expanded={detail}
              onPress={() => setDetail((was) => !was)}
            />
          ) : null}
        </View>
      ) : null}
      {detail
        ? roles.map(({ role, usage: entry }) => {
            const roleShare = cachedShare(entry);
            return roleShare === null ? null : (
              <Text key={role} style={[muted, { paddingLeft: 12 }]}>
                {t("run.cacheUsage", { role: t(`role.${role}`), tokens: localCount(entry.promptTokens, locale), share: roleShare })}
              </Text>
            );
          })
        : null}
      {budget > 0 ? (
        <Text
          style={
            used >= budget
              ? { color: theme.colors.statusDanger, fontSize: 13 }
              : used >= budget * 0.8
                ? { color: theme.colors.statusWarning, fontSize: 13 }
                : muted
          }
        >
          {t(used >= budget ? "run.budgetExceeded" : "run.budgetUsage", { used: localCount(used, locale), limit: localCount(budget, locale) })}
        </Text>
      ) : null}
    </>
  );
}

/** A run's notes: the latest few, and all of them on request. */
export function RunNotes({ theme, notes }: { theme: PluginTheme; notes: readonly string[] }) {
  const { t } = useText();
  const [all, setAll] = useState(false);
  if (notes.length === 0) return null;
  const folded = notes.length > NOTES_SHOWN && !all;
  const shown = folded ? notes.slice(-NOTES_SHOWN) : notes;
  return (
    <View style={{ gap: 4 }}>
      {notes.length > NOTES_SHOWN ? (
        <TextLink
          theme={theme}
          label={all ? t("run.hideNotes") : t("run.showNotes", { count: notes.length })}
          expanded={all}
          onPress={() => setAll((was) => !was)}
        />
      ) : null}
      {shown.map((note, index) => (
        <Text key={`${index}-${note}`} style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          {note}
        </Text>
      ))}
    </View>
  );
}

export function Button({
  theme,
  label,
  onPress,
  tone = "primary",
  disabled = false,
}: {
  theme: PluginTheme;
  label: string;
  onPress(): void;
  tone?: "primary" | "secondary" | "danger";
  disabled?: boolean;
}) {
  const background = tone === "primary" ? theme.colors.accent : theme.colors.surface2;
  const foreground =
    tone === "primary"
      ? theme.colors.accentForeground
      : tone === "danger"
        ? theme.colors.statusDanger
        : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 8,
        backgroundColor: background,
        opacity: disabled ? 0.5 : 1,
        alignSelf: "flex-start",
      }}
    >
      <Text style={{ color: foreground, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}
