import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RunSchema, TERMINAL_RUN_STATUSES, type Run } from "../shared/run";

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
  private readonly writes = new Map<string, Promise<void>>();

  /** Reads a repository's history once. Runs a stopped plugin left active become interrupted. */
  load(gitDir: string): Promise<void> {
    let loading = this.loaded.get(gitDir);
    if (!loading) {
      loading = this.readHistory(gitDir);
      this.loaded.set(gitDir, loading);
    }
    return loading;
  }

  /** Every run loaded so far, newest first. */
  all(): Run[] {
    return [...this.runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  list(gitDir: string): Run[] {
    return this.all().filter((run) => run.gitDir === gitDir);
  }

  get(runId: string): Run {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`Exécution inconnue : ${runId}`);
    return run;
  }

  async save(run: Run): Promise<void> {
    run.updatedAt = new Date().toISOString();
    this.runs.set(run.id, run);
    for (const listener of this.listeners) listener(run);
    const write = (this.writes.get(run.id) ?? Promise.resolve()).catch(() => undefined).then(() => writeRun(run));
    this.writes.set(run.id, write);
    await write;
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async readHistory(gitDir: string): Promise<void> {
    const dir = runsDir(gitDir);
    const files = await readdir(dir).catch(() => [] as string[]);
    for (const file of files.filter((name) => name.endsWith(".json"))) {
      const run = await readRunFile(join(dir, file));
      if (!run || this.runs.has(run.id)) continue;
      if (!TERMINAL_RUN_STATUSES.includes(run.status) && run.status !== "plan_ready") markInterrupted(run);
      this.runs.set(run.id, run);
    }
  }
}

function runsDir(gitDir: string): string {
  return join(gitDir, "orchestrator", "runs");
}

/** One unreadable file must not hide the rest of the history. */
async function readRunFile(path: string): Promise<Run | undefined> {
  try {
    return RunSchema.safeParse(JSON.parse(await readFile(path, "utf8"))).data;
  } catch {
    return undefined;
  }
}

function markInterrupted(run: Run): void {
  run.status = "interrupted";
  run.error = "Le plugin s'est arrêté pendant l'exécution.";
  for (const task of run.tasks) {
    task.waitingPermission = false;
    if (!["done", "failed", "blocked", "cancelled"].includes(task.status)) task.status = "cancelled";
  }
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
