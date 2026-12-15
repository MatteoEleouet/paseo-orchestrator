import { errorMessage } from "../shared/format";
import { filesBetweenTrees, headOf, stashFiles, workingTree } from "./git";

/** What the checkout held when a planner's turn started. */
interface Snapshot {
  tree: string;
  head: string;
}

/** What a planner's turn changed in its checkout, once put aside. */
export interface PlannerEdits {
  files: string[];
  stashed: boolean;
  /** The planner moved HEAD (a commit, a checkout): told, never undone. */
  headMoved: boolean;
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
    const snapshot = Promise.all([workingTree(cwd), headOf(cwd)])
        .then(([tree, head]) => ({ tree, head }))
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
    const [tree, head] = await Promise.all([workingTree(cwd), headOf(cwd)]);
    const headMoved = head !== before.head;
    const files = await filesBetweenTrees(cwd, before.tree, tree);
    if (files.length === 0 && !headMoved) return null;
    const stashMessage = `orchestrator: planner edits ${new Date().toISOString()}`;
    const stashed = files.length > 0 && !headMoved ? await stashFiles(cwd, files, stashMessage).catch(() => false) : false;
    return { files, stashed, headMoved, stashMessage };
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
  return `${what}${done}You are the planner: you never modify files or run commands that do, whatever your mode. Put any change in the plan with propose_plan, and do not redo these edits.`;
}
