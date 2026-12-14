/**
 * Opens the Orchestrator panel of a workspace from a component that has no navigation of its own, such as a
 * composer item or a timeline card. Set once by the plugin's entry; a no-op before that.
 */
let opener: ((workspaceId: string) => void) | null = null;

export function setRunsPanelOpener(open: (workspaceId: string) => void): void {
  opener = open;
}

export function openRunsPanel(workspaceId: string): void {
  opener?.(workspaceId);
}
