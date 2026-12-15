import { errorMessage } from "../shared/format";
import {
  filesBetweenTrees,
  gitExecutionFiles,
  gitExecutionPaths,
  headOf,
  restoreExecutionFiles,
  stashFiles,
  workingTree,
  type ExecutionEntry,
  type ExecutionPaths,
} from "./git";

/** What the checkout held when a planner's turn started. */
interface Snapshot {
  tree: string;
  head: string;
  /** The repository's config and hooks: a change there would run at the user's next commit. */
  execution: Map<string, ExecutionEntry>;
  /** Where they are, resolved at the start: never again from a config the planner may have changed. */
  executionPaths: ExecutionPaths;
}

/** What a planner's turn changed in its checkout, once put aside. */
export interface PlannerEdits {
  files: string[];
  stashed: boolean;
  /** The planner moved HEAD (a commit, a checkout): told, never undone. */
  headMoved: boolean;
  /** Git config or hook files it changed, put back as they were. */
  gitRestored: string[];
  /** Git config or hook files it changed that could not be put back: a warning for the user. */
  gitFailed: string[];
  /** The config could not be put back, so git was not run: the turn's file edits were neither checked nor put aside. */
  unchecked: boolean;
  stashMessage: string;
}

/** At most this many files are named back to the planner and the user. */
const MAX_NAMED_FILES = 20;

/**
 * A planner never codes, whatever its mode. In a mode that asks, its writes are refused as they are asked; in a
 * mode that asks nothing (bypass, full access), nothing can stop the tool call, so its checkout is compared before
 * and after each turn and whatever the turn changed is put aside in a stash: undone in the checkout, never lost.
 */
export class PlannerGuard {
  private readonly snapshots = new Map<string, Promise<Snapshot | null>>();

  /** Called when a planner's turn starts. A checkout git cannot read is not guarded. */
  begin(agentId: string, cwd: string): Promise<unknown> {
    const execution = gitExecutionPaths(cwd).then(async (executionPaths) => ({ executionPaths, files: await gitExecutionFiles(executionPaths) }));
    const snapshot = Promise.all([workingTree(cwd), headOf(cwd), execution])
        .then(([tree, head, { executionPaths, files }]) => ({ tree, head, execution: files, executionPaths }))
        .catch((error: unknown) => {
          console.error(`Orchestrator: snapshot of planner ${agentId}'s checkout failed`, errorMessage(error));
          return null;
        });
    this.snapshots.set(agentId, snapshot);
    return snapshot;
  }

  /** Called when the turn ends: what it changed, put aside; null when it changed nothing. */
  async end(agentId: string, cwd: string): Promise<PlannerEdits | null> {
    const pending = this.snapshots.get(agentId);
    this.snapshots.delete(agentId);
    const before = pending ? await pending : null;
    if (!before) return null;
    // Git's own files first, at the paths resolved before the turn, before git reads a config the planner changed.
    const execution = await gitExecutionFiles(before.executionPaths);
    // What git would run later goes back at once: a hook left there would run at the user's next commit.
    const { restored: gitRestored, failed: gitFailed } = await restoreExecutionFiles(before.execution, execution, before.executionPaths.hooks);
    if (gitFailed.length > 0) console.error(`Orchestrator: could not put back ${gitFailed.join(", ")} after planner ${agentId}`);
    // A config left as the planner wrote it may make git run its commands (a clean filter, an fsmonitor): git is not
    // run on it, and the user is warned instead.
    if (gitFailed.some((path) => before.executionPaths.files.includes(path))) {
      return { files: [], stashed: false, headMoved: false, gitRestored, gitFailed, unchecked: true, stashMessage: "" };
    }
    const [tree, head] = await Promise.all([workingTree(cwd), headOf(cwd)]);
    const headMoved = head !== before.head;
    const files = await filesBetweenTrees(cwd, before.tree, tree);
    if (files.length === 0 && !headMoved && gitRestored.length === 0 && gitFailed.length === 0) return null;
    const stashMessage = `orchestrator: planner edits ${new Date().toISOString()}`;
    const stashed = files.length > 0 && !headMoved ? await stashFiles(cwd, files, stashMessage).catch(() => false) : false;
    return { files, stashed, headMoved, gitRestored, gitFailed, unchecked: false, stashMessage };
  }

  forget(agentId: string): void {
    this.snapshots.delete(agentId);
  }
}

/** Told to the planner, in its conversation where the user reads it too, once its turn changed files. */
export function plannerEditsNotice(edits: PlannerEdits): string {
  const named = edits.files.slice(0, MAX_NAMED_FILES).map((file) => `\`${file}\``).join(", ");
  const more = edits.files.length > MAX_NAMED_FILES ? ` and ${edits.files.length - MAX_NAMED_FILES} more` : "";
  const what = edits.files.length > 0 ? `Your last turn modified ${named}${more}. ` : "";
  const done = edits.stashed
    ? `The orchestrator put these changes aside in a git stash ("${edits.stashMessage}"); the user can bring them back with \`git stash pop\`. `
    : edits.headMoved
      ? "Your last turn also moved HEAD (a commit or a checkout); the orchestrator did not undo it: tell the user what you did. "
      : "The orchestrator could not put them aside: tell the user which files you changed. ";
  const git = edits.gitRestored.length > 0 ? `It also changed git's config or hooks; the orchestrator put them back as they were. ` : "";
  const warning =
    edits.gitFailed.length > 0
      ? `WARNING for the user: the orchestrator could NOT put back ${edits.gitFailed.map((path) => `\`${path}\``).join(", ")}, which git may run at the next commit: tell the user to check these files before committing. ${
          edits.unchecked ? "Because the git config could not be trusted, the files you changed in this turn were neither checked nor put aside: tell the user to review the checkout. " : ""
        }`
      : "";
  return `${warning}${what}${edits.files.length > 0 || edits.headMoved ? done : ""}${git}You are the planner: you never modify files or run commands that do, whatever your mode. Put any change in the plan with propose_plan, and do not redo these edits.`;
}
