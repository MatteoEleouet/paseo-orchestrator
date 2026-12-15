import {
  type PluginComposerItemProps,
  type PluginWorkspaceRowBadgeItemProps,
  useAgent,
  useAgents,
  useComposer,
  useSubscription,
} from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { LIVE_RUN_KEY, LiveRunSchema, liveRunOf, showsActivity, watchRecentRuns, type LiveRun, type Run } from "../shared/run";
import { helpersOf, SELF_KEY } from "../shared/settings";
import { useText, type Translate } from "./i18n";
import { ActivityPill } from "./kit";
import { openRunsPanel, openTeamPanel } from "./panels";
import { statusColor } from "./presentation";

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

/** A run that waits on the user: its plan to approve, or a worker's permission. */
function waitsOnUser(live: LiveRun): boolean {
  return live.status === "plan_ready" || live.waiting > 0;
}

/**
 * In a planner's composer, while its run goes on: the team at work, live, since the workers are hidden from tabs
 * and the run's card scrolls away. Pressing it opens the team beside the conversation. A lead's or an executor's
 * composer shows its helpers instead.
 */
export function RunActivity({ theme }: PluginComposerItemProps) {
  const composer = useComposer();
  const { t } = useText();
  const raw = composer.context === "agent" ? composer.agent.metadata[LIVE_RUN_KEY] : undefined;
  const live = useMemo(() => LiveRunSchema.safeParse(raw).data, [raw]);
  if (!live) return <HelpersActivity theme={theme} />;
  const plannerAgentId = live.plannerAgentId;
  if (!showsActivity(live.status)) {
    // Once the run is over its team stays one press away, to read what each agent did.
    if (!plannerAgentId || live.total === 0) return <HelpersActivity theme={theme} />;
    const label = t("activity.finished", { done: live.done, total: live.total });
    return (
      <ActivityPill
        theme={theme}
        color={theme.colors.foregroundMuted}
        border={theme.colors.border}
        label={label}
        accessibilityLabel={`${t("activity.open")}: ${label}`}
        onPress={() => openTeamPanel(live.workspaceId, plannerAgentId)}
      />
    );
  }
  const line = activityLine(t, live);
  return (
    <ActivityPill
      theme={theme}
      color={statusColor(theme, live.status, live.waiting > 0)}
      label={line}
      accessibilityLabel={`${t("activity.open")}: ${line}`}
      onPress={() => (plannerAgentId ? openTeamPanel(live.workspaceId, plannerAgentId) : openRunsPanel(live.workspaceId))}
    />
  );
}

/** On a workspace's row in the sidebar: how many of its runs' agents are at work, or that one waits on you. */
export function RunsWorkspaceBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { t } = useText();
  const [runs, setRuns] = useState<Run[]>([]);
  useSubscription(watchRecentRuns, {}, (event) => setRuns(event.runs));
  const lives = useMemo(
    () => runs.filter((run) => run.workspaceId === workspaceId).map(liveRunOf).filter((live) => showsActivity(live.status)),
    [runs, workspaceId],
  );
  if (lives.length === 0) return null;
  const waiting = lives.find(waitsOnUser);
  const atWork = lives.reduce((sum, live) => sum + live.working + live.reviewing + live.merging, 0);
  return (
    <View>
      <WorkspaceRowBadge
        icon="Network"
        label={waiting ? activityLine(t, waiting) : t("activity.badge", { count: atWork })}
        tone={waiting ? "warning" : "muted"}
      />
    </View>
  );
}

/** A lead's or an executor's helpers, once it has any: a conversation without helpers reads no agent store at all. */
function HelpersActivity({ theme }: { theme: PluginComposerItemProps["theme"] }) {
  const composer = useComposer();
  const metadata = composer.context === "agent" ? composer.agent.metadata : null;
  const self = metadata?.[SELF_KEY];
  const key = metadata ? helpersOf(metadata).map((helper) => helper.agentId).join(",") : "";
  const ids = useMemo(() => (key === "" ? [] : key.split(",")), [key]);
  if (typeof self !== "string" || ids.length === 0) return null;
  return <HelpersPill theme={theme} self={self} ids={ids} />;
}

/** How many of a conversation's helpers are at work; pressing it opens them beside the conversation. */
function HelpersPill({ theme, self, ids }: { theme: PluginComposerItemProps["theme"]; self: string; ids: readonly string[] }) {
  const { t } = useText();
  const where = useMemo(() => (agent: { id: string; status: string }) => ids.includes(agent.id) && agent.status === "running", [ids]);
  const working = useAgents({ where }).length;
  const workspaceId = useAgent(self, (agent) => agent.workspaceId);
  if (!workspaceId) return null;
  const line = working > 0 ? t("activity.badge", { count: working }) : t("activity.helpers", { count: ids.length });
  return (
    <ActivityPill
      theme={theme}
      color={working > 0 ? theme.colors.accent : theme.colors.foregroundMuted}
      border={working > 0 ? undefined : theme.colors.border}
      label={line}
      accessibilityLabel={`${t("activity.open")}: ${line}`}
      onPress={() => openTeamPanel(workspaceId, self)}
    />
  );
}
