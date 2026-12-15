import type { PluginClientContext } from "@getpaseo/plugin/client";
import {
  CompactAdvisorSelect,
  CompactAdvisorThinking,
  CompactImplementerMode,
  CompactImplementerSelect,
  CompactImplementerThinking,
  CompactReviewerSelect,
  CompactReviewerThinking,
  CompactSidekickMode,
  CompactSidekickSelect,
  CompactSidekickThinking,
  WorkflowButton,
  OrchestrateToggle,
} from "./client/composer-controls";
import { RunsSidebarItem, RECENT_RUNS_SCREEN, RecentRunsScreen } from "./client/recent-runs";
import { RunActivity, RunsWorkspaceBadge } from "./client/activity";
import { setRunsPanelOpener, setTeamPanelOpener } from "./client/panels";
import { TeamPanel } from "./client/team-panel";
import { RunCardView } from "./client/run-card";
import { RunsPanel } from "./client/runs-panel";
import { SettingsScreen } from "./client/settings-screen";
import { text } from "./client/i18n";
import { localeOf } from "./shared/locale";
import { RUN_CARD_KIND, RUN_CARD_VERSION, RunCardSchema, startRun } from "./shared/run";

export default function contribute(client: PluginClientContext) {
  const name = text.message("app.name");
  client.addScreen({ id: RECENT_RUNS_SCREEN, title: name, Component: RecentRunsScreen });
  client.addSidebarHeaderItem({ id: "runs", title: name, Component: RunsSidebarItem });
  client.addWorkspacePanel({ id: "runs", title: name, icon: "Workflow", Component: RunsPanel });
  setRunsPanelOpener((workspaceId) => client.openPanel("runs", { workspaceId }));
  // Beside a conversation: its team at work, each agent's reasoning, messages and tools, live.
  client.addAgentPanel({ id: "team", title: text.message("teamPanel.title"), icon: "Users", Component: TeamPanel });
  setTeamPanelOpener((workspaceId, agentId) => client.openPanel("team", { workspaceId, agentId }));
  // The team at work, seen without opening anything: on the workspace's row, and in its planner's composer.
  client.addWorkspaceRowBadgeItem({ id: "runs", title: name, icon: "Workflow", Component: RunsWorkspaceBadge });
  client.addSettingsScreen({ id: "settings", title: name, icon: "Workflow", Component: SettingsScreen });
  client.addTimelineRenderer({
    kind: RUN_CARD_KIND,
    version: RUN_CARD_VERSION,
    schema: RunCardSchema,
    Component: RunCardView,
  });

  // In the composer: the model and reasoning picked there plan, lead or execute; "Workflow" opens every step.
  // Phones get one picker per setting instead, since a dialog cannot open from the overflow sheet; each shows
  // only for the way of working that uses its role.
  client.addComposerItem({ id: "orchestrate", Component: OrchestrateToggle });
  client.addComposerItem({ id: "activity", Component: RunActivity });
  client.addComposerItem({ id: "team", Component: WorkflowButton });
  client.addComposerItem({ id: "sidekick", Component: CompactSidekickSelect });
  client.addComposerItem({ id: "sidekick-thinking", Component: CompactSidekickThinking });
  client.addComposerItem({ id: "sidekick-mode", Component: CompactSidekickMode });
  client.addComposerItem({ id: "advisor", Component: CompactAdvisorSelect });
  client.addComposerItem({ id: "advisor-thinking", Component: CompactAdvisorThinking });
  client.addComposerItem({ id: "implementer", Component: CompactImplementerSelect });
  client.addComposerItem({ id: "implementer-thinking", Component: CompactImplementerThinking });
  client.addComposerItem({ id: "implementer-mode", Component: CompactImplementerMode });
  client.addComposerItem({ id: "reviewer", Component: CompactReviewerSelect });
  client.addComposerItem({ id: "reviewer-thinking", Component: CompactReviewerThinking });

  for (const planOnly of [false, true]) {
    client.addSlashCommand({
      name: planOnly ? "orchestrate-plan" : "orchestrate",
      description: text.message(planOnly ? "commands.orchestratePlan" : "commands.orchestrate"),
      argumentHint: text.message("commands.argumentHint"),
      context: "workspace",
      async onSubmit({ args, workspace, rpc, openPanel }) {
        const locale = localeOf(client.i18n.locale);
        if (args === "") throw new Error(client.i18n.t(text, "commands.needRequest"));
        await rpc(startRun, { workspaceId: workspace.id, request: args, planOnly, locale });
        openPanel("runs");
      },
    });
  }

  client.addCommandCenterItem({
    id: "open-runs",
    title: text.message("commands.openRuns"),
    icon: "Workflow",
    keywords: ["orchestrator", "team", "plan", "agents", "orchestrateur", "équipe"],
    context: "workspace",
    onSelect: ({ openPanel }) => openPanel("runs"),
  });
  client.addCommandCenterItem({
    id: "open-settings",
    title: text.message("commands.openSettings"),
    icon: "Settings2",
    keywords: ["orchestrator", "team", "planner", "implementer", "reviewer", "model", "orchestrateur", "équipe", "modèle"],
    context: "global",
    onSelect: () => client.openSettings("settings"),
  });

  return () => {};
}
