import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Markdown, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { errorMessage } from "../shared/format";
import { ROLES } from "../shared/settings";
import { cachedShare, compactCount, runTotalTokens } from "../shared/usage";
import {
  approveRun,
  cancelRun,
  canRetry,
  cleanupRun,
  isActive,
  pauseRunDispatch,
  resumeRunDispatch,
  roleLabel,
  steerRun,
  TERMINAL_RUN_STATUSES,
  toRunCard,
  type Run,
  type TaskState,
} from "../shared/run";
import { AgentPill, type Navigation } from "./agent-pill";
import { FollowUpActions } from "./follow-up-actions";
import { useText, type Translate } from "./i18n";
import { Button, RoleChips, StatusDot } from "./kit";
import { statusColor, taskStatusLabel } from "./presentation";

type Action = "approve" | "cancel" | "cleanup" | "pause" | "resume";

export function RunView({
  run,
  theme,
  compact,
  navigation,
}: {
  run: Run;
  theme: PluginTheme;
  compact: boolean;
  navigation: Navigation;
}) {
  const approve = useRpc(approveRun);
  const cancel = useRpc(cancelRun);
  const cleanup = useRpc(cleanupRun);
  const pause = useRpc(pauseRunDispatch);
  const resume = useRpc(resumeRunDispatch);
  const steerRpc = useRpc(steerRun);
  const toast = useToast();
  const { t, locale } = useText();
  const [steeringDraft, setSteeringDraft] = useState("");
  const act = useMutation({
    mutationFn: async (action: Action) => {
      const ref = { runId: run.id, workspaceId: run.workspaceId, locale };
      if (action === "approve") await approve(ref);
      else if (action === "cancel") await cancel(ref);
      else if (action === "pause") await pause(ref);
      else if (action === "resume") await resume(ref);
      else {
        const { archived } = await cleanup(ref);
        toast.show(t("run.cleaned", { count: archived }), { variant: "success" });
      }
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const submitSteering = useMutation({
    mutationFn: async (instruction: string) => {
      await steerRpc({ runId: run.id, workspaceId: run.workspaceId, locale, instruction });
    },
    onSuccess: () => {
      setSteeringDraft("");
      toast.show(t("run.steeredToast"), { variant: "success" });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const styles = useMemo(
    () => ({
      card: {
        gap: 10,
        padding: compact ? 12 : 16,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      wrap: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6 },
      status: { color: statusColor(theme, run.status), fontWeight: "600" as const },
      text: { color: theme.colors.foreground },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
      danger: { color: theme.colors.statusDanger, fontSize: 13 },
    }),
    [theme, compact, run.status],
  );
  const active = isActive(run.status);
  const finished = TERMINAL_RUN_STATUSES.includes(run.status);
  const leftovers = run.integration !== null || run.tasks.some((task) => task.workspaceId !== null);
  const usedTokens = runTotalTokens(run.usage);
  const budgetLimit = run.workflow?.maxRunTokens ?? 0;
  const card = toRunCard(run);
  const canSteer = (run.status === "planning" || run.status === "plan_ready" || run.status === "running" || canRetry(card)) && run.steering.length < 20;

  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <StatusDot color={statusColor(theme, run.status)} />
        <Text style={styles.status}>{t(`runStatus.${run.status}`)}</Text>
        <Text style={[styles.muted, { marginLeft: "auto" }]}>{new Date(run.createdAt).toLocaleString(locale)}</Text>
      </View>
      <Text style={styles.text} selectable>
        {run.request}
      </Text>
      <RoleChips
        theme={theme}
        roles={{
          planner: roleLabel(run.roles.planner),
          implementer: roleLabel(run.roles.implementer),
          reviewer: roleLabel(run.roles.reviewer),
        }}
        workflow={run.workflow}
      />
      {run.plannerAgentId ? (
        <View style={styles.wrap}>
          <AgentPill agentId={run.plannerAgentId} label={t("role.planner")} theme={theme} navigation={navigation} />
        </View>
      ) : null}
      {run.notes.map((note, index) => (
        <Text key={`${index}-${note}`} style={styles.muted}>
          {note}
        </Text>
      ))}
      {run.plan ? <Markdown>{planMarkdown(t, run)}</Markdown> : null}
      {run.tasks.map((task) => (
        <TaskRow key={task.id} task={task} theme={theme} navigation={navigation} />
      ))}
      {run.integration ? (
        <Text style={styles.muted} selectable>
          {t("run.integrationBranch", { branch: run.integration.branch })}
        </Text>
      ) : null}
      {ROLES.map((role) => {
        const usage = run.usage[role];
        const share = usage ? cachedShare(usage) : null;
        if (!usage || share === null) return null;
        return (
          <Text key={role} style={styles.muted}>
            {t("run.cacheUsage", { role: t(`role.${role}`), tokens: compactCount(usage.promptTokens), share })}
          </Text>
        );
      })}
      {budgetLimit > 0 ? (
        <Text
          style={
            usedTokens >= budgetLimit
              ? styles.danger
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
      {run.planReview ? (
        <Text style={styles.muted}>{t("workflow.checkLine", { check: t("workflow.checkPlan"), state: t(`check.${run.planReview.status}`) })}</Text>
      ) : null}
      {run.integrationVerify ? (
        <Text style={styles.muted}>{t("workflow.checkLine", { check: t("workflow.checkIntegration"), state: t(`check.${run.integrationVerify.status}`) })}</Text>
      ) : null}
      {run.finalReview ? (
        <Text style={styles.muted}>{t("workflow.checkLine", { check: t("workflow.checkFinal"), state: t(`check.${run.finalReview.status}`) })}</Text>
      ) : null}
      {run.status === "running" && run.dispatchPaused ? (
        <Text style={{ color: theme.colors.statusWarning, fontSize: 13 }}>{t("run.dispatchPausedBadge")}</Text>
      ) : null}
      {run.steering.length > 0 ? (
        <View style={{ gap: 4 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{t("run.steeringHeader")}</Text>
          {run.steering.map((entry, index) => (
            <Text key={`${index}-${entry}`} style={styles.muted}>
              • {entry}
            </Text>
          ))}
        </View>
      ) : null}
      {run.error ? <Text style={styles.danger}>{run.error}</Text> : null}
      <FollowUpActions card={card} theme={theme} />
      {canSteer ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{t("run.steerLabel")}</Text>
          <View style={styles.row}>
            <TextInput
              value={steeringDraft}
              editable={!submitSteering.isPending}
              onChangeText={setSteeringDraft}
              onSubmitEditing={() => {
                const trimmed = steeringDraft.trim();
                if (trimmed && !submitSteering.isPending) submitSteering.mutate(trimmed);
              }}
              placeholder={t("run.steerPlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel={t("run.steerLabel")}
              maxLength={1000}
              style={{
                flex: 1,
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface0,
                color: theme.colors.foreground,
                fontSize: 13,
              }}
            />
            <Button
              theme={theme}
              tone="secondary"
              label={t("run.steerSend")}
              disabled={submitSteering.isPending || steeringDraft.trim() === ""}
              onPress={() => {
                const trimmed = steeringDraft.trim();
                if (trimmed) submitSteering.mutate(trimmed);
              }}
            />
          </View>
        </View>
      ) : null}
      <View style={styles.wrap}>
        {run.status === "plan_ready" ? (
          <Button
            theme={theme}
            label={t("run.startImplementation")}
            disabled={act.isPending}
            onPress={() => act.mutate("approve")}
          />
        ) : null}
        {run.status === "running" ? (
          <Button
            theme={theme}
            tone="secondary"
            label={t(run.dispatchPaused ? "run.resumeDispatch" : "run.pauseDispatch")}
            disabled={act.isPending}
            onPress={() => act.mutate(run.dispatchPaused ? "resume" : "pause")}
          />
        ) : null}
        {run.status === "plan_ready" || active ? (
          <Button theme={theme} tone="danger" label={t("run.cancel")} disabled={act.isPending} onPress={() => act.mutate("cancel")} />
        ) : null}
        {run.integration && navigation && !run.cleanedAt ? (
          <Button
            theme={theme}
            tone="secondary"
            label={t("run.openIntegration")}
            onPress={() => navigation.openWorkspace({ workspaceId: run.integration?.workspaceId ?? run.workspaceId })}
          />
        ) : null}
        {finished && leftovers && !run.cleanedAt ? (
          <Button
            theme={theme}
            tone="secondary"
            label={t("run.cleanup")}
            disabled={act.isPending}
            onPress={() => act.mutate("cleanup")}
          />
        ) : null}
      </View>
    </View>
  );
}

function TaskRow({ task, theme, navigation }: { task: TaskState; theme: PluginTheme; navigation: Navigation }) {
  const { t } = useText();
  const findings = task.verdict?.verdict === "CHANGES_REQUESTED" ? task.verdict.findings : [];
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <StatusDot color={statusColor(theme, task.status, task.waitingPermission)} />
        <Text style={{ color: theme.colors.foreground, flexShrink: 1 }}>{task.title}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, marginLeft: "auto" }}>
          {taskStatusLabel(t, task)}
          {task.tokens > 0 ? ` · ${t("run.taskTokens", { tokens: compactCount(task.tokens) })}` : ""}
        </Text>
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginLeft: 16 }}>{task.files.join(", ")}</Text>
      {task.implementerAgentId ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginLeft: 16 }}>
          <AgentPill agentId={task.implementerAgentId} label={t("roleShort.implementer")} theme={theme} navigation={navigation} />
          {task.reviewerAgentIds.map((agentId, index) => (
            <AgentPill
              key={agentId}
              agentId={agentId}
              label={t("agent.reviewRound", { round: index + 1 })}
              theme={theme}
              navigation={navigation}
            />
          ))}
        </View>
      ) : null}
      {findings.map((finding, index) => (
        <Text key={index} style={{ color: theme.colors.statusWarning, fontSize: 12, marginLeft: 16 }}>
          [{t(`severity.${finding.severity}`)}] {finding.location} {finding.problem}
        </Text>
      ))}
      {task.error ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 12, marginLeft: 16 }}>{task.error}</Text>
      ) : null}
    </View>
  );
}

function planMarkdown(t: Translate, run: Run): string {
  const plan = run.plan;
  if (!plan) return "";
  const decisions = plan.decisions.map((decision) => `- ${decision}`).join("\n");
  return `**${t("run.goal")}** ${plan.goal}${decisions ? `\n\n**${t("run.decisions")}**\n\n${decisions}` : ""}`;
}
