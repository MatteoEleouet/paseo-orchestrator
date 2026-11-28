import type { PluginServerContext } from "@getpaseo/plugin/server";
import { approveRun, cancelRun, startRun, watchRuns } from "./shared/run";
import { neonSettings } from "./shared/settings";
import { Engine } from "./server/engine";
import { RunStore } from "./server/store";

export default function contribute(server: PluginServerContext) {
  const store = new RunStore();
  const engine = new Engine(server.registerSettings(neonSettings), store);

  server.handle(startRun, async (input, { paseo }) => ({ runId: await engine.start(input, paseo) }));
  server.handle(approveRun, async ({ runId }, { paseo }) => {
    await engine.approve(runId, paseo);
    return { runId };
  });
  server.handle(cancelRun, async ({ runId }, { paseo }) => {
    await engine.cancel(runId, paseo);
    return { runId };
  });

  // Resolving the promise would close the subscription, so the handler waits for the client to leave.
  server.handle(watchRuns, async ({ workspaceId }, { paseo, push, signal }) => {
    const { gitDir } = await engine.repoOf(paseo, workspaceId);
    const publish = () => void push({ runs: store.list(gitDir) });
    const stop = store.onChange((run) => {
      if (run.gitDir === gitDir) publish();
    });
    publish();
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    stop();
  });

  return () => engine.dispose();
}
