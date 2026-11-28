import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RunSchema, TERMINAL_RUN_STATUSES, type Run } from "../shared/run";

type Listener = (run: Run) => void;

/**
 * Runs live in memory and in `<git common dir>/neon/runs/<id>.json`, so every worktree of a
 * repository sees the same history and nothing reaches a working tree.
 */
export class RunStore {
  private readonly runs = new Map<string, Run>();
  private readonly loaded = new Map<string, Promise<void>>();
  private readonly listeners = new Set<Listener>();

  /** Reads a repository's history once. Runs a stopped plugin left active become interrupted. */
  load(gitDir: string): Promise<void> {
    let loading = this.loaded.get(gitDir);
    if (!loading) {
      loading = this.readHistory(gitDir);
      this.loaded.set(gitDir, loading);
    }
    return loading;
  }

  list(gitDir: string): Run[] {
    return [...this.runs.values()]
      .filter((run) => run.gitDir === gitDir)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(runId: string): Run {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`Exécution Neon inconnue : ${runId}`);
    return run;
  }

  async save(run: Run): Promise<void> {
    run.updatedAt = new Date().toISOString();
    this.runs.set(run.id, run);
    for (const listener of this.listeners) listener(run);
    const dir = runsDir(run.gitDir);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${run.id}.json`);
    await writeFile(`${file}.tmp`, JSON.stringify(run, null, 2));
    await rename(`${file}.tmp`, file);
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async readHistory(gitDir: string): Promise<void> {
    const dir = runsDir(gitDir);
    const files = await readdir(dir).catch(() => [] as string[]);
    for (const file of files.filter((name) => name.endsWith(".json"))) {
      const parsed = RunSchema.safeParse(JSON.parse(await readFile(join(dir, file), "utf8")));
      if (!parsed.success || this.runs.has(parsed.data.id)) continue;
      const run = parsed.data;
      if (!TERMINAL_RUN_STATUSES.includes(run.status) && run.status !== "plan_ready") {
        run.status = "interrupted";
        run.error = "Le plugin s'est arrêté pendant l'exécution.";
      }
      this.runs.set(run.id, run);
    }
  }
}

function runsDir(gitDir: string): string {
  return join(gitDir, "neon", "runs");
}
