import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import { errorMessage } from "../shared/format";
import { canRetry, canShip, mergeRun, openPullRequest, retryRun, type RunCard } from "../shared/run";
import { useText } from "./i18n";
import { Button } from "./kit";

type FollowUp = "retry" | "pullRequest" | "merge";

/**
 * What comes after a run stops: retry its unfinished tasks, or ship a finished one as a pull request or
 * a merge into the branch it started from. Shared by the run card and the panel.
 */
export function FollowUpActions({ card, theme }: { card: RunCard; theme: PluginTheme }) {
  const retry = useRpc(retryRun);
  const pullRequest = useRpc(openPullRequest);
  const merge = useRpc(mergeRun);
  const toast = useToast();
  const { t, locale } = useText();
  const base = card.baseRef ?? "";
  const act = useMutation({
    mutationFn: async (action: FollowUp) => {
      const ref = { runId: card.runId ?? "", workspaceId: card.workspaceId, locale };
      if (action === "retry") await retry(ref);
      else if (action === "pullRequest") await openExternalUrl((await pullRequest(ref)).url);
      else {
        await merge(ref);
        toast.show(t("run.mergedInto", { base }), { variant: "success" });
      }
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  // Cards written before runs could ship lack what these actions need.
  if (!card.runId) return null;
  const retryable = canRetry(card);
  const shippable = canShip(card) && card.baseRef !== undefined;
  if (!retryable && !shippable) return null;
  const label = (action: FollowUp, idle: string) => (act.isPending && act.variables === action ? t("run.working") : idle);
  const doneCount = card.tasks.filter((task) => task.status === "done").length;
  const resumable = retryable && card.status === "interrupted" && doneCount > 0;
  const pullRequestUrl = card.pullRequestUrl;
  // A repository with no remote has nowhere to push the branch.
  const canOpen = shippable && !pullRequestUrl && card.remote !== null;
  const canMerge = shippable && !card.mergedAt;

  return (
    <View style={{ gap: 8 }}>
      {resumable ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          {t("run.resumableHint", { done: doneCount, total: card.tasks.length })}
        </Text>
      ) : null}
      {pullRequestUrl ? (
        <Pressable
          accessibilityRole="link"
          onPress={() => void openExternalUrl(pullRequestUrl).catch((error: unknown) => toast.error(errorMessage(error)))}
        >
          <Text style={{ color: theme.colors.accent, fontSize: 13 }}>{t("run.viewPullRequest")}</Text>
        </Pressable>
      ) : null}
      {card.mergedAt ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("run.mergedInto", { base })}</Text>
      ) : null}
      {retryable || canOpen || canMerge ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {retryable ? (
            <Button
              theme={theme}
              label={label("retry", t(card.status === "interrupted" ? "run.resume" : "run.retry"))}
              disabled={act.isPending}
              onPress={() => act.mutate("retry")}
            />
          ) : null}
          {canOpen ? (
            <Button
              theme={theme}
              label={label("pullRequest", t("run.openPullRequest"))}
              disabled={act.isPending}
              onPress={() => act.mutate("pullRequest")}
            />
          ) : null}
          {canMerge ? (
            <Button
              theme={theme}
              tone="secondary"
              label={label("merge", t("run.mergeInto", { base }))}
              disabled={act.isPending}
              onPress={() => act.mutate("merge")}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
