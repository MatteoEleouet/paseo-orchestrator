import {
  type PluginComposerItemProps,
  type PluginWorkspaceRowBadgeItemProps,
  useAgent,
  useAgents,
  useComposer,
  useSubscription,
} from "@getpaseo/plugin/client";
import { SELF_KEY } from "../shared/settings";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { isActive, LIVE_RUN_KEY, LiveRunSchema, liveRunOf, watchRecentRuns, type LiveRun, type Run } from "../shared/run";
import { useText, type Translate } from "./i18n";
import { StatusDot } from "./kit";
import { openRunsPanel, openTeamPanel } from "./panels";

/** What a run's team is doing, in a few words: who codes, who is reviewed, what waits on the user, and progress. */
export function activityLine(t: Translate, live: LiveRun): string {
  if (live.status === "plan_ready") return t("activity.planReady");
  const parts = [
    live.waiting > 0 ? t("activity.waiting", { count: live.waiting }) : null,
    live.working > 0 ? t("activity.working", { count: live.working }) : null,
    live.reviewing > 0 ? t("activity.reviewing", { count: live.reviewing }) : null,
    live.merging > 0 ? t("activity.merging", { count: live.merging }) : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) parts.push(t(live.status === "planning" ? "activity.starting" : "activity.paused"));
  if (live.total > 0) parts.push(t("activity.progress", { done: live.done, total: live.total }));
  return parts.join(" · ");
}

/** Whether a run's team is worth showing: it works, or waits for the user to approve its plan. */
function showsActivity(live: LiveRun): boolean {
  return isActive(live.status) || live.status === "plan_ready";
}

/**
 * In a planner's composer, while its run goes on: the team at work, live, since the workers are hidden from tabs
 * and the run's card scrolls away. Pressing it opens the run with every agent's state.
 */
export function RunActivity({ theme }: PluginComposerItemProps) {
  const composer = useComposer();
  const { t } = useText();
  const live = composer.context === "agent" ? LiveRunSchema.safeParse(composer.agent.metadata[LIVE_RUN_KEY]).data : undefined;
  if (!live || !showsActivity(live)) return <HelpersActivity theme={theme} />;
  const line = activityLine(t, live);
  const color = live.waiting > 0 || live.status === "plan_ready" ? theme.colors.statusWarning : theme.colors.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t("activity.open")}: ${line}`}
      onPress={() => (live.plannerAgentId ? openTeamPanel(live.workspaceId, live.plannerAgentId) : openRunsPanel(live.workspaceId))}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: color,
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
      })}
    >
      <StatusDot color={color} />
      <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }} numberOfLines={1}>
        {line}
      </Text>
    </Pressable>
  );
}

/** On a workspace's row in the sidebar: how many of its runs' agents are at work, or that one waits on you. */
export function RunsWorkspaceBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { t } = useText();
  const [runs, setRuns] = useState<Run[]>([]);
  useSubscription(watchRecentRuns, {}, (event) => setRuns(event.runs));
  const lives = runs.filter((run) => run.workspaceId === workspaceId).map(liveRunOf).filter(showsActivity);
  if (lives.length === 0) return null;
  const waiting = lives.some((live) => live.waiting > 0 || live.status === "plan_ready");
  const atWork = lives.reduce((sum, live) => sum + live.working + live.reviewing + live.merging, 0);
  const label = waiting ? activityLine(t, lives.find((live) => live.waiting > 0 || live.status === "plan_ready")!) : t("activity.badge", { count: atWork });
  return (
    <View>
      <WorkspaceRowBadge icon="Network" label={label} tone={waiting ? "warning" : "muted"} />
    </View>
  );
}

/** Metadata keys the daemon sets on a lead or an executor for its helpers (see server/agents.ts). */
const HELPER_KEYS = ["orchestrator.sidekicks", "orchestrator.sidekick", "orchestrator.advisor", "orchestrator.reviewer"] as const;

/** The helpers' agent ids a lead or an executor keeps in its metadata. */
export function helperIdsOf(metadata: Readonly<Record<string, unknown>>): string[] {
  const ids = new Set<string>();
  const add = (value: unknown) => {
    const id = typeof value === "object" && value !== null ? (value as { id?: unknown }).id : undefined;
    if (typeof id === "string") ids.add(id);
  };
  const slots = metadata[HELPER_KEYS[0]];
  if (typeof slots === "object" && slots !== null) Object.values(slots).forEach(add);
  HELPER_KEYS.slice(1).forEach((key) => add(metadata[key]));
  return [...ids];
}

/**
 * A lead's or an executor's composer: its sidekicks, advisor or reviewer, once it has any, with how many are at work;
 * pressing it opens them beside the conversation.
 */
function HelpersActivity({ theme }: { theme: PluginComposerItemProps["theme"] }) {
  const composer = useComposer();
  const { t } = useText();
  const self = composer.context === "agent" ? composer.agent.metadata[SELF_KEY] : undefined;
  const ids = composer.context === "agent" ? helperIdsOf(composer.agent.metadata) : [];
  const working = useAgents({ where: (agent) => ids.includes(agent.id) && agent.status === "running" }).length;
  const workspaceId = useAgent(typeof self === "string" ? self : "", (agent) => agent.workspaceId);
  if (typeof self !== "string" || ids.length === 0 || !workspaceId) return null;
  const line = working > 0 ? t("activity.badge", { count: working }) : t("activity.helpers", { count: ids.length });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t("activity.open")}: ${line}`}
      onPress={() => openTeamPanel(workspaceId, self)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: working > 0 ? theme.colors.accent : theme.colors.border,
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
      })}
    >
      <StatusDot color={working > 0 ? theme.colors.accent : theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }} numberOfLines={1}>
        {line}
      </Text>
    </Pressable>
  );
}
