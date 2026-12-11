import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage, formatIssues } from "../shared/format";
import { RunSchema, stopUnfinishedTasks, TERMINAL_RUN_STATUSES, type Run } from "../shared/run";
import { KeyedQueue } from "./queue";
import { SERVER_TEXT, UserError } from "./text";

type Listener = (run: Run) => void;

/**
 * Runs live in memory and in `<git common dir>/orchestrator/runs/<id>.json`, so every worktree of a
 * repository sees the same history and nothing reaches a working tree.
 */
export class RunStore {
  private readonly runs = new Map<string, Run>();
  private readonly loaded = new Map<string, Promise<void>>();
  private readonly listeners = new Set<Listener>();
  /** Parallel tasks save the same run; writes are chained so two never race on the same file. */
  private readonly writes = new KeyedQueue();
  private readonly interrupted = new Set<string>();

  /** Reads a repository's history once. Runs a stopped plugin left active become interrupted. */
  load(gitDir: string): Promise<void> {
    let loading = this.loaded.get(gitDir);
    if (!loading) {
      // A history that could not be read is read again on next use rather than left empty.
      loading = this.readHistory(gitDir).catch((error: unknown) => {
        this.loaded.delete(gitDir);
        throw error;
      });
      this.loaded.set(gitDir, loading);
    }
    return loading;
  }

  /**
   * Runs found interrupted at load, handed once to the engine, which saves them: their file and their card in the
   * conversation then say so, instead of a card left showing a run in progress forever.
   */
  takeInterrupted(): Run[] {
    const runs = [...this.interrupted].flatMap((id) => this.runs.get(id) ?? []);
    this.interrupted.clear();
    return runs;
  }

  /** Every run loaded so far, newest first. */
  all(): Run[] {
    return [...this.runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  list(gitDir: string): Run[] {
    return this.all().filter((run) => run.gitDir === gitDir);
  }

  has(runId: string): boolean {
    return this.runs.has(runId);
  }

  get(runId: string): Run {
    const run = this.runs.get(runId);
    if (!run) throw new UserError((t) => t.runUnknown(runId));
    return run;
  }

  async save(run: Run): Promise<void> {
    run.updatedAt = new Date().toISOString();
    this.runs.set(run.id, run);
    for (const listener of this.listeners) listener(run);
    await this.writes.run(run.id, () => writeRun(run));
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async readHistory(gitDir: string): Promise<void> {
    const dir = runsDir(gitDir);
    const files = await readdir(dir).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
    for (const file of files.filter((name) => name.endsWith(".json"))) {
      const run = await readRunFile(join(dir, file));
      if (!run || this.runs.has(run.id)) continue;
      if (!TERMINAL_RUN_STATUSES.includes(run.status) && run.status !== "plan_ready") {
        markInterrupted(run);
        this.interrupted.add(run.id);
      } else if (run.status === "interrupted" && run.needsReconciliation) {
        stopUnfinishedTasks(run);
        this.interrupted.add(run.id);
      }
      this.runs.set(run.id, run);
    }
  }
}

function runsDir(gitDir: string): string {
  return join(gitDir, "orchestrator", "runs");
}

/** One unreadable file must not hide the rest of the history; it is skipped and logged. */
async function readRunFile(path: string): Promise<Run | undefined> {
  try {
    const parsed = RunSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    if (parsed.success) return parsed.data;
    console.error(`Orchestrator: skipping run file ${path}`, formatIssues(parsed.error.issues));
  } catch (error) {
    console.error(`Orchestrator: skipping run file ${path}`, errorMessage(error));
  }
  return undefined;
}

function markInterrupted(run: Run): void {
  run.status = "interrupted";
  run.needsReconciliation = true;
  run.error = SERVER_TEXT[run.locale].pluginStopped();
  stopUnfinishedTasks(run);
}

/** Writes the run's state at write time, so the last write in the chain always holds the latest state. */
async function writeRun(run: Run): Promise<void> {
  const dir = runsDir(run.gitDir);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${run.id}.json`);
  await writeFile(`${file}.tmp`, JSON.stringify(run, null, 2));
  await renameWithRetry(`${file}.tmp`, file);
}

/** Antivirus and indexers briefly lock fresh files on Windows; a rename then fails with EPERM or EBUSY. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 50));
    }
  }
}
