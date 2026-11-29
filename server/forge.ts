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

/** Opens a pull request of `head` into `base` with the GitHub CLI and returns its URL. */
export async function openGitHubPullRequest(
  dir: string,
  request: { base: string; head: string; title: string; body: string },
): Promise<string> {
  const args = ["pr", "create", "--base", request.base, "--head", request.head, "--title", request.title, "--body", request.body];
  const { stdout } = await execCommand("gh", args, { cwd: dir, timeout: GH_TIMEOUT_MS }).catch((error: unknown) => {
    throw new UserError((t) => t.pullRequestFailed(errorMessage(error)));
  });
  const url = stdout.match(/https?:\/\/\S+/g)?.at(-1);
  if (!url) throw new UserError((t) => t.pullRequestFailed(stdout.trim()));
  return url;
}
