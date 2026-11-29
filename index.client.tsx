import type { PluginClientContext } from "@getpaseo/plugin/client";
import {
  CompactImplementerSelect,
  CompactImplementerThinking,
  CompactReviewerSelect,
  CompactReviewerThinking,
  TeamButton,
  OrchestrateToggle,
} from "./client/composer-controls";
import { RunsSidebarItem, RECENT_RUNS_SCREEN, RecentRunsScreen } from "./client/recent-runs";
import { RunCardView } from "./client/run-card";
import { RunsPanel } from "./client/runs-panel";
import { SettingsScreen } from "./client/settings-screen";
import { RUN_CARD_KIND, RUN_CARD_VERSION, RunCardSchema, startRun } from "./shared/run";

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: RECENT_RUNS_SCREEN, title: "Orchestrateur", Component: RecentRunsScreen });
  client.addSidebarHeaderItem({ id: "runs", title: "Orchestrateur", Component: RunsSidebarItem });
  client.addWorkspacePanel({ id: "runs", title: "Orchestrateur", icon: "Workflow", Component: RunsPanel });
  client.addSettingsScreen({ id: "settings", title: "Orchestrateur", icon: "Workflow", Component: SettingsScreen });
  client.addTimelineRenderer({
    kind: RUN_CARD_KIND,
    version: RUN_CARD_VERSION,
    schema: RunCardSchema,
    Component: RunCardView,
  });

  // In the composer: the model and reasoning picked there plan; "Équipe" opens the whole team.
  // Phones get one picker per setting instead, since a dialog cannot open from the overflow sheet.
  client.addComposerItem({ id: "orchestrate", Component: OrchestrateToggle });
  client.addComposerItem({ id: "team", Component: TeamButton });
  client.addComposerItem({ id: "implementer", Component: CompactImplementerSelect });
  client.addComposerItem({ id: "implementer-thinking", Component: CompactImplementerThinking });
  client.addComposerItem({ id: "reviewer", Component: CompactReviewerSelect });
  client.addComposerItem({ id: "reviewer-thinking", Component: CompactReviewerThinking });

  for (const planOnly of [false, true]) {
    client.addSlashCommand({
      name: planOnly ? "planifier" : "orchestrer",
      description: planOnly
        ? "Un modèle conçoit le plan ; tu le valides avant l'implémentation"
        : "Un modèle conçoit le plan, d'autres l'implémentent en parallèle et le relisent",
      argumentHint: "<demande>",
      context: "workspace",
      async onSubmit({ args, workspace, rpc, openPanel }) {
        if (args === "") throw new Error("Écris la demande après la commande, par exemple : /orchestrer ajoute un export CSV");
        await rpc(startRun, { workspaceId: workspace.id, request: args, planOnly });
        openPanel("runs");
      },
    });
  }

  client.addCommandCenterItem({
    id: "open-runs",
    title: "Orchestrateur : exécutions",
    icon: "Workflow",
    keywords: ["orchestrateur", "orchestrator", "équipe", "plan", "agents"],
    context: "workspace",
    onSelect: ({ openPanel }) => openPanel("runs"),
  });
  client.addCommandCenterItem({
    id: "open-settings",
    title: "Orchestrateur : rôles et profils",
    icon: "Settings2",
    keywords: ["orchestrateur", "orchestrator", "équipe", "planificateur", "implémenteur", "relecteur", "modèle"],
    context: "global",
    onSelect: () => client.openSettings("settings"),
  });

  return () => {};
}
