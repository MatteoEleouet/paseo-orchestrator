import type { PluginClientOpenPanelOptions } from "@getpaseo/plugin/client";

/**
 * Opens one of the plugin's panels from a component that has no navigation of its own, such as a composer item or
 * a timeline card. The plugin's entry hands over Paseo's opener once; a no-op before that.
 */
let opener: ((id: string, options: PluginClientOpenPanelOptions) => void) | null = null;

export function setPanelOpener(open: (id: string, options: PluginClientOpenPanelOptions) => void): void {
  opener = open;
}

/** The Orchestrator panel of a workspace: its runs. */
export function openRunsPanel(workspaceId: string): void {
  opener?.("runs", { workspaceId });
}

/** The team at work beside a planner, lead or executor conversation. */
export function openTeamPanel(workspaceId: string, agentId: string): void {
  opener?.("team", { workspaceId, agentId });
}
