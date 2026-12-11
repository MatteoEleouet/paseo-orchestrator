import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  approveRun,
  cancelRun,
  cleanupRun,
  getTeam,
  mergeRun,
  openPullRequest,
  pauseRunDispatch,
  resumeRunDispatch,
  retryRun,
  startRun,
  steerRun,
  syncComposerTeam,
  watchRecentRuns,
  watchRuns,
  type Run,
} from "./shared/run";
import { orchestratorSettings } from "./shared/settings";
import { registerComposerPlanner } from "./server/composer";
import { Engine } from "./server/engine";
import { RunStore } from "./server/store";
import { inLocale } from "./server/text";

export default function contribute(server: PluginServerContext) {
  const store = new RunStore();
  const engine = new Engine(server.registerSettings(orchestratorSettings), store);

  registerComposerPlanner(server, engine);

  // Each call names the app's language, so its error reads in it.
  server.handle(getTeam, ({ workspaceId, locale }, { paseo }) => inLocale(locale, () => engine.team(paseo, workspaceId)));
  server.handle(syncComposerTeam, ({ agentId, locale }, { paseo }) =>
    inLocale(locale, async () => ({ runId: await engine.syncComposerTeam(agentId, paseo) })),
  );
  server.handle(startRun, (input, { paseo }) => inLocale(input.locale, async () => ({ runId: await engine.start(input, paseo) })));
  server.handle(approveRun, ({ runId, workspaceId, locale }, { paseo }) =>
    inLocale(locale, async () => {
      await engine.approve(runId, paseo, workspaceId);
      return { runId };
    }),
  );
  server.handle(cancelRun, ({ runId, workspaceId, locale }, { paseo }) =>
    inLocale(locale, async () => {
      await engine.cancel(runId, paseo, workspaceId);
      return { runId };
    }),
  );
  server.handle(retryRun, ({ runId, workspaceId, locale }, { paseo }) =>
    inLocale(locale, async () => {
      await engine.retry(runId, paseo, workspaceId);
      return { runId };
    }),
  );
  server.handle(openPullRequest, ({ runId, workspaceId, locale }, { paseo }) =>
    inLocale(locale, async () => ({ runId, url: await engine.openPullRequest(runId, paseo, workspaceId) })),
  );
  server.handle(mergeRun, ({ runId, workspaceId, locale }, { paseo }) =>
    inLocale(locale, async () => {
      await engine.mergeIntoBase(runId, paseo, workspaceId);
      return { runId };
    }),
  );
  server.handle(cleanupRun, ({ runId, workspaceId, locale }, { paseo }) =>
    inLocale(locale, async () => ({ runId, archived: await engine.cleanup(runId, paseo, workspaceId) })),
  );
  server.handle(pauseRunDispatch, ({ runId, workspaceId, locale }, { paseo }) =>
    inLocale(locale, async () => {
      await engine.pauseDispatch(runId, paseo, workspaceId);
      return { runId };
    }),
  );
  server.handle(resumeRunDispatch, ({ runId, workspaceId, locale }, { paseo }) =>
    inLocale(locale, async () => {
      await engine.resumeDispatch(runId, paseo, workspaceId);
      return { runId };
    }),
  );
  server.handle(steerRun, ({ runId, workspaceId, locale, instruction, taskId }, { paseo }) =>
    inLocale(locale, async () => {
      await engine.steer(runId, instruction, paseo, workspaceId, taskId);
      return { runId };
    }),
  );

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
