import { type PluginTimelineItemProps, useAgent, useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { Text, View } from "react-native";
import { errorMessage } from "../shared/format";
import { approveRun, cancelRun, isActive, pauseRunDispatch, resumeRunDispatch, syncComposerTeam, type RunCard } from "../shared/run";
import { COMPOSER_TEAM_KEY, ROLES } from "../shared/settings";
import { cachedShare, compactCount, runTotalTokens } from "../shared/usage";
import { useText } from "./i18n";
import { FollowUpActions } from "./follow-up-actions";
import { Button, RoleChips, StatusDot } from "./kit";
import { statusColor, taskStatusLabel } from "./presentation";

/** Live run summary that the daemon keeps up to date in the planner's timeline, with the run's actions. */
export function RunCardView({ agentId, item, theme, layout }: PluginTimelineItemProps<RunCard>) {
  const card = item.data;
  const approve = useRpc(approveRun);
  const cancel = useRpc(cancelRun);
  const pause = useRpc(pauseRunDispatch);
  const resume = useRpc(resumeRunDispatch);
  const syncTeam = useRpc(syncComposerTeam);
  const toast = useToast();
  const { t, locale } = useText();
  const act = useMutation({
    mutationFn: (action: "approve" | "cancel" | "pause" | "resume") => {
      const ref = { runId: card.runId ?? "", workspaceId: card.workspaceId, locale };
      if (action === "approve") return approve(ref);
      if (action === "pause") return pause(ref);
      if (action === "resume") return resume(ref);
      return cancel(ref);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  // The planner's composer can change the team until the plan runs; the card follows it.
  const team = useAgent(agentId, (agent) => JSON.stringify(agent.metadata[COMPOSER_TEAM_KEY] ?? null));
  const waiting = card.status === "plan_ready";
  useEffect(() => {
    if (!waiting || !team || team === "null") return;
    // The card keeps showing the last team it got; the next change of team tries again.
    void syncTeam({ agentId, locale }).catch((error: unknown) => console.error("Orchestrator: team sync failed", errorMessage(error)));
  }, [waiting, team, agentId, syncTeam, locale]);

  const styles = useMemo(
    () => ({
      card: {
        gap: 10,
        padding: layout.compact ? 12 : 16,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      header: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      title: { color: theme.colors.foreground, fontWeight: "700" as const, fontSize: 15 },
      status: { color: statusColor(theme, card.status), marginLeft: "auto" as const, fontSize: 13 },
      request: { color: theme.colors.foreground },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
      row: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6 },
      task: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      taskTitle: { color: theme.colors.foreground, flexShrink: 1 },
      error: { color: theme.colors.statusDanger, fontSize: 13 },
    }),
    [theme, layout.compact, card.status],
  );
  const cancellable = waiting || isActive(card.status);
  const usedTokens = runTotalTokens(card.usage);
  const budgetLimit = card.workflow?.maxRunTokens ?? 0;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Icon name="Workflow" size={16} color={theme.colors.accent} />
        <Text style={styles.title}>{t("app.name")}</Text>
        <Text style={styles.status}>{t(`runStatus.${card.status}`)}</Text>
      </View>
      <Text style={styles.request} numberOfLines={3}>
        {card.request}
      </Text>
      <RoleChips theme={theme} roles={card.roles} workflow={card.workflow} />
      {card.goal ? <Text style={styles.muted}>{card.goal}</Text> : null}
      {card.tasks.map((task) => (
        <View key={task.id} style={{ gap: 2 }}>
          <View style={styles.task}>
            <StatusDot color={statusColor(theme, task.status, task.waitingPermission)} />
            <Text style={styles.taskTitle} numberOfLines={1}>
              {task.title}
            </Text>
            <Text style={styles.muted}>
              {taskStatusLabel(t, task)}
              {task.tokens ? ` · ${t("run.taskTokens", { tokens: compactCount(task.tokens) })}` : ""}
            </Text>
          </View>
          {task.error && (task.status === "failed" || task.status === "blocked") ? (
            <Text style={[styles.error, { paddingLeft: 16, fontSize: 12 }]} numberOfLines={2}>
              {task.error}
            </Text>
          ) : null}
        </View>
      ))}
      {card.integrationBranch ? <Text style={styles.muted}>{t("run.branch", { branch: card.integrationBranch })}</Text> : null}
      {card.usage
        ? ROLES.map((role) => {
            const usage = card.usage?.[role];
            const share = usage ? cachedShare(usage) : null;
            if (!usage || share === null) return null;
            return (
              <Text key={role} style={styles.muted}>
                {t("run.cacheUsage", { role: t(`role.${role}`), tokens: compactCount(usage.promptTokens), share })}
              </Text>
            );
          })
        : null}
      {budgetLimit > 0 ? (
        <Text
          style={
            usedTokens >= budgetLimit
              ? styles.error
              : usedTokens >= budgetLimit * 0.8
                ? { color: theme.colors.statusWarning, fontSize: 13 }
                : styles.muted
          }
        >
          {t(usedTokens >= budgetLimit ? "run.budgetExceeded" : "run.budgetUsage", {
            used: compactCount(usedTokens),
            limit: compactCount(budgetLimit),
          })}
        </Text>
      ) : null}
      {card.status === "running" && card.dispatchPaused ? (
        <Text style={{ color: theme.colors.statusWarning, fontSize: 13 }}>{t("run.dispatchPausedBadge")}</Text>
      ) : null}
      {card.steeringCount ? (
        <Text style={styles.muted}>{t("run.steeringCount", { count: card.steeringCount })}</Text>
      ) : null}
      {card.error ? <Text style={styles.error}>{card.error}</Text> : null}
      {card.checks?.plan ? (
        <Text style={styles.muted}>{t("workflow.checkLine", { check: t("workflow.checkPlan"), state: t(`check.${card.checks.plan}`) })}</Text>
      ) : null}
      {card.checks?.integration ? (
        <Text style={styles.muted}>{t("workflow.checkLine", { check: t("workflow.checkIntegration"), state: t(`check.${card.checks.integration}`) })}</Text>
      ) : null}
      {card.checks?.final ? (
        <Text style={styles.muted}>{t("workflow.checkLine", { check: t("workflow.checkFinal"), state: t(`check.${card.checks.final}`) })}</Text>
      ) : null}
      {card.notes?.map((note, index) => (
        <Text key={index} style={styles.muted}>
          {note}
        </Text>
      ))}
      <FollowUpActions card={card} theme={theme} />
      {card.runId && (waiting || cancellable) ? (
        <View style={styles.row}>
          {waiting ? (
            <Button
              theme={theme}
              label={act.isPending && act.variables === "approve" ? t("run.starting") : t("run.startImplementation")}
              disabled={act.isPending}
              onPress={() => act.mutate("approve")}
            />
          ) : null}
          {card.status === "running" ? (
            <Button
              theme={theme}
              tone="secondary"
              label={t(card.dispatchPaused ? "run.resumeDispatch" : "run.pauseDispatch")}
              disabled={act.isPending}
              onPress={() => act.mutate(card.dispatchPaused ? "resume" : "pause")}
            />
          ) : null}
          <Button theme={theme} tone="danger" label={t("run.cancel")} disabled={act.isPending} onPress={() => act.mutate("cancel")} />
        </View>
      ) : null}
      {waiting && card.origin === "composer" ? (
        <Text style={styles.muted}>{t("run.changePlanHint")}</Text>
      ) : null}
    </View>
  );
}
