import { execCommand } from "@getpaseo/plugin/server";
import { errorMessage } from "../shared/format";
import { UserError } from "./text";

const GH_TIMEOUT_MS = 2 * 60_000;

/** Fails early, before anything is pushed, when the GitHub CLI cannot run here. */
export async function requireGitHubCli(dir: string): Promise<void> {
  await execCommand("gh", ["--version"], { cwd: dir, timeout: GH_TIMEOUT_MS }).catch(() => {
    throw new UserError((t) => t.ghMissing());
  });
}

/**
 * Opens a pull request of `head` into `base` with the GitHub CLI and returns its URL. One already open for
 * `head`, opened by hand or by an earlier try that did not get its answer, is returned instead.
 */
export async function openGitHubPullRequest(
  dir: string,
  request: { base: string; head: string; title: string; body: string; draft?: boolean },
): Promise<string> {
  const args = ["pr", "create", "--base", request.base, "--head", request.head, "--title", request.title, "--body", request.body];
  if (request.draft) args.push("--draft");
  const created = await execCommand("gh", args, { cwd: dir, timeout: GH_TIMEOUT_MS }).then(
    ({ stdout }) => stdout.match(/https?:\/\/\S+/g)?.at(-1) ?? null,
    async (error: unknown) => {
      const open = await openPullRequestOf(dir, request.head);
      if (open) return open;
      throw new UserError((t) => t.pullRequestFailed(errorMessage(error)));
    },
  );
  if (!created) throw new UserError((t) => t.pullRequestFailed("gh gave no pull request URL"));
  return created;
}

async function openPullRequestOf(dir: string, head: string): Promise<string | null> {
  const viewed = await execCommand("gh", ["pr", "view", head, "--json", "url,state", "--jq", "select(.state == \"OPEN\") | .url"], {
    cwd: dir,
    timeout: GH_TIMEOUT_MS,
  }).catch(() => null);
  return viewed?.stdout.trim() || null;
}
