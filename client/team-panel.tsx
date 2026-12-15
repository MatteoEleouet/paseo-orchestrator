import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginAgentPanelProps, useAgent, usePaseo, useSubscription } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { isActive, liveRunOf, watchRuns, type Run, type TaskState } from "../shared/run";
import { activityLine } from "./activity";
import { AgentPill, type Navigation } from "./agent-pill";
import { useText, type Translate } from "./i18n";
import { StatusDot } from "./kit";
import { feedOf, type FeedItem } from "./feed";
import { statusColor, taskStatusLabel } from "./presentation";

/** Metadata keys the daemon sets on a lead or an executor for its helpers (see server/agents.ts). */
const HELPER_KEYS = {
  sidekicks: "orchestrator.sidekicks",
  sidekick: "orchestrator.sidekick",
  advisor: "orchestrator.advisor",
  reviewer: "orchestrator.reviewer",
} as const;

/** How often a working agent's feed is read again. */
const FEED_POLL_MS = 2_500;
/**
 * Beside a planner, lead or executor conversation: its team at work, live. Each task of its latest run with its
 * implementer and reviewers, the helpers of the other ways of working, and for each agent what it is doing now
 * (its reasoning summaries, messages, tools, errors), without opening the hidden workers one by one.
 */
export function TeamPanel({ params, workspaceId, theme, navigation }: PluginAgentPanelProps) {
  const { t } = useText();
  const ownerId = params.agentId;
  const [runs, setRuns] = useState<Run[]>([]);
  const subscription = useSubscription(watchRuns, { workspaceId }, (event) => setRuns(event.runs));
  const run = useMemo(
    () => runs.filter((entry) => entry.plannerAgentId === ownerId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0],
    [runs, ownerId],
  );
  const helpers = useHelpers(ownerId, t);
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: 12, gap: 12 }}>
      {run ? (
        <View style={{ gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <StatusDot color={statusColor(theme, run.status)} />
            <Text style={{ color: theme.colors.foreground, fontWeight: "700" }}>{t(`runStatus.${run.status}`)}</Text>
          </View>
          {isActive(run.status) || run.status === "plan_ready" ? <Text style={muted}>{activityLine(t, liveRunOf(run))}</Text> : null}
          {run.plan?.goal ? <Text style={muted}>{run.plan.goal}</Text> : null}
        </View>
      ) : helpers.length === 0 ? (
        <Text style={muted}>{subscription.status === "connecting" ? t("recent.loading") : t("teamPanel.empty")}</Text>
      ) : null}

      {run?.tasks.map((task) => <TaskBlock key={task.id} task={task} theme={theme} navigation={navigation} />)}

      {helpers.map((helper) => (
        <AgentFeed key={helper.agentId} agentId={helper.agentId} label={helper.label} theme={theme} navigation={navigation} />
      ))}
    </ScrollView>
  );
}

/** One task: its state, then its implementer's and latest reviewer's feeds. */
function TaskBlock({ task, theme, navigation }: { task: TaskState; theme: PluginTheme; navigation: Navigation }) {
  const { t } = useText();
  const reviewer = task.reviewerAgentIds.at(-1);
  return (
    <View style={{ gap: 6, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <StatusDot color={statusColor(theme, task.status, task.waitingPermission)} />
        <Text style={{ color: theme.colors.foreground, fontWeight: "600", flexShrink: 1 }} numberOfLines={2}>
          {task.title}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginLeft: "auto" }}>{taskStatusLabel(t, task)}</Text>
      </View>
      {task.error ? <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{task.error}</Text> : null}
      {task.implementerAgentId ? (
        <AgentFeed agentId={task.implementerAgentId} label={t("roleShort.implementer")} theme={theme} navigation={navigation} />
      ) : null}
      {reviewer ? <AgentFeed agentId={reviewer} label={t("roleShort.reviewer")} theme={theme} navigation={navigation} /> : null}
    </View>
  );
}

/** The helpers a lead or an executor keeps in its metadata: its sidekick slots, its advisor, its reviewer. */
function useHelpers(ownerId: string, t: Translate): { agentId: string; label: string }[] {
  const raw = useAgent(ownerId, (agent) =>
    JSON.stringify([
      agent.metadata[HELPER_KEYS.sidekicks] ?? null,
      agent.metadata[HELPER_KEYS.sidekick] ?? null,
      agent.metadata[HELPER_KEYS.advisor] ?? null,
      agent.metadata[HELPER_KEYS.reviewer] ?? null,
    ]),
  );
  return useMemo(() => {
    if (!raw) return [];
    const [slots, sidekick, advisor, reviewer] = JSON.parse(raw) as unknown[];
    const idOf = (value: unknown) =>
      typeof value === "object" && value !== null && typeof (value as { id?: unknown }).id === "string" ? (value as { id: string }).id : null;
    const found: { agentId: string; label: string }[] = [];
    if (typeof slots === "object" && slots !== null) {
      for (const [slot, entry] of Object.entries(slots)) {
        const id = idOf(entry);
        if (id) found.push({ agentId: id, label: t("teamPanel.sidekick", { slot }) });
      }
    }
    const single = idOf(sidekick);
    if (single && !found.some((entry) => entry.agentId === single)) found.push({ agentId: single, label: t("workflow.sidekick") });
    const advisorId = idOf(advisor);
    if (advisorId) found.push({ agentId: advisorId, label: t("workflow.advisor") });
    const reviewerId = idOf(reviewer);
    if (reviewerId) found.push({ agentId: reviewerId, label: t("roleShort.reviewer") });
    return found;
  }, [raw, t]);
}

/**
 * One agent: its live state, and once unfolded (at once while it works) what it did last. Read again every few
 * seconds while it works, once more when it stops.
 */
function AgentFeed({ agentId, label, theme, navigation }: { agentId: string; label: string; theme: PluginTheme; navigation: Navigation }) {
  const { t } = useText();
  const paseo = usePaseo();
  const status = useAgent(agentId, (agent) => agent.status);
  const working = status === "running";
  const [open, setOpen] = useState<boolean | null>(null);
  const unfolded = open ?? working;
  const [items, setItems] = useState<FeedItem[] | null>(null);

  useEffect(() => {
    if (!unfolded) return;
    let stopped = false;
    const read = async () => {
      const page = await paseo.agents
        .ref(agentId)
        .timeline.refetch({ direction: "tail", limit: 60 })
        .catch(() => null);
      if (!stopped && page) setItems(feedOf(page.entries.map((entry) => entry.item)));
    };
    void read();
    if (!working) return () => void (stopped = true);
    const timer = setInterval(() => void read(), FEED_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [unfolded, working, agentId, paseo]);

  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <AgentPill agentId={agentId} label={label} theme={theme} navigation={navigation} />
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: unfolded }} onPress={() => setOpen(!unfolded)} hitSlop={6}>
          <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>{t(unfolded ? "teamPanel.hide" : "teamPanel.show")}</Text>
        </Pressable>
      </View>
      {unfolded ? (
        <View style={{ gap: 4, paddingLeft: 10, borderLeftWidth: 2, borderLeftColor: theme.colors.border }}>
          {items === null ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("recent.loading")}</Text>
          ) : items.length === 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("teamPanel.noActivity")}</Text>
          ) : (
            items.map((item, index) => <FeedLine key={index} item={item} theme={theme} />)
          )}
        </View>
      ) : null}
    </View>
  );
}

function FeedLine({ item, theme }: { item: FeedItem; theme: PluginTheme }) {
  const { t } = useText();
  if (item.kind === "tool") {
    return (
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
        {`${t("teamPanel.tool")} · ${item.name}${item.status === "running" ? " …" : item.status === "failed" ? " ✕" : ""}`}
      </Text>
    );
  }
  const style =
    item.kind === "reasoning"
      ? { color: theme.colors.foregroundMuted, fontSize: 12, fontStyle: "italic" as const }
      : item.kind === "error"
        ? { color: theme.colors.statusDanger, fontSize: 12 }
        : item.kind === "notice"
          ? { color: theme.colors.statusWarning, fontSize: 12 }
          : { color: theme.colors.foreground, fontSize: 13 };
  return (
    <Text style={style} selectable>
      {item.kind === "reasoning" ? `${t("teamPanel.thinking")} · ${item.text}` : item.text}
    </Text>
  );
}
