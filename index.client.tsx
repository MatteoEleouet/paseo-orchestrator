import type { PluginClientContext } from "@getpaseo/plugin/client";
import { NeonSidebarItem, RECENT_RUNS_SCREEN, RecentRunsScreen } from "./client/recent-runs";
import { RunCardView } from "./client/run-card";
import { RunsPanel } from "./client/runs-panel";
import { SettingsScreen } from "./client/settings-screen";
import { RUN_CARD_KIND, RUN_CARD_VERSION, RunCardSchema, startRun } from "./shared/run";

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: RECENT_RUNS_SCREEN, title: "Neon", Component: RecentRunsScreen });
  client.addSidebarHeaderItem({ id: "neon", title: "Neon", Component: NeonSidebarItem });
  client.addWorkspacePanel({ id: "runs", title: "Neon", icon: "Workflow", Component: RunsPanel });
  client.addSettingsScreen({ id: "settings", title: "Neon", icon: "Workflow", Component: SettingsScreen });
  client.addTimelineRenderer({
    kind: RUN_CARD_KIND,
    version: RUN_CARD_VERSION,
    schema: RunCardSchema,
    Component: RunCardView,
  });

  for (const planOnly of [false, true]) {
    client.addSlashCommand({
      name: planOnly ? "neon-plan" : "neon",
      description: planOnly
        ? "Neon conçoit le plan ; tu le valides avant l'implémentation"
        : "Neon conçoit, d'autres modèles implémentent en parallèle et relisent",
      argumentHint: "<demande>",
      context: "workspace",
      async onSubmit({ args, workspace, rpc, openPanel }) {
        if (args === "") throw new Error("Écris la demande après la commande, par exemple : /neon ajoute un export CSV");
        await rpc(startRun, { workspaceId: workspace.id, request: args, planOnly });
        openPanel("runs");
      },
    });
  }

  client.addCommandCenterItem({
    id: "open-runs",
    title: "Neon : exécutions",
    icon: "Workflow",
    keywords: ["neon", "orchestrateur", "plan", "agents"],
    context: "workspace",
    onSelect: ({ openPanel }) => openPanel("runs"),
  });
  client.addCommandCenterItem({
    id: "open-settings",
    title: "Neon : rôles et profils",
    icon: "Settings2",
    keywords: ["neon", "planificateur", "implémenteur", "relecteur", "modèle"],
    context: "global",
    onSelect: () => client.openSettings("settings"),
  });

  return () => {};
}
