import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  approveRun,
  cancelRun,
  cleanupRun,
  getTeam,
  startRun,
  syncComposerTeam,
  watchRecentRuns,
  watchRuns,
  type Run,
} from "./shared/run";
import { orchestratorSettings } from "./shared/settings";
import { registerComposerPlanner } from "./server/composer";
import { Engine } from "./server/engine";
import { RunStore } from "./server/store";

export default function contribute(server: PluginServerContext) {
  const store = new RunStore();
  const engine = new Engine(server.registerSettings(orchestratorSettings), store);

  registerComposerPlanner(server, engine);

  server.handle(getTeam, ({ workspaceId }, { paseo }) => engine.team(paseo, workspaceId));
  server.handle(syncComposerTeam, async ({ agentId }, { paseo }) => ({
    runId: await engine.syncComposerTeam(agentId, paseo),
  }));
  server.handle(startRun, async (input, { paseo }) => ({ runId: await engine.start(input, paseo) }));
  server.handle(approveRun, async ({ runId, workspaceId }, { paseo }) => {
    await engine.approve(runId, paseo, workspaceId);
    return { runId };
  });
  server.handle(cancelRun, async ({ runId, workspaceId }, { paseo }) => {
    await engine.cancel(runId, paseo, workspaceId);
    return { runId };
  });
  server.handle(cleanupRun, async ({ runId, workspaceId }, { paseo }) => ({
    runId,
    archived: await engine.cleanup(runId, paseo, workspaceId),
  }));

  server.handle(watchRuns, async ({ workspaceId }, { paseo, push, signal }) => {
    const { gitDir } = await engine.repoOf(paseo, workspaceId);
    if (signal.aborted) return;
    await streamRuns(store, signal, (run) => run.gitDir === gitDir, () => push({ runs: store.list(gitDir) }));
  });
  server.handle(watchRecentRuns, async (_input, { push, signal }) => {
    await streamRuns(store, signal, () => true, () => push({ runs: engine.recentRuns() }));
  });

  return () => engine.dispose();
}

/**
 * Pushes a fresh list now and after every matching change, until the client leaves. The handler
 * must not resolve earlier: a settled handler closes its subscription.
 */
async function streamRuns(
  store: RunStore,
  signal: AbortSignal,
  matches: (run: Run) => boolean,
  publish: () => Promise<void>,
): Promise<void> {
  // A push fails once the client is gone; the abort below ends the stream.
  const send = () => void publish().catch(() => undefined);
  const stop = store.onChange((run) => {
    if (matches(run)) send();
  });
  send();
  await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
  stop();
}
