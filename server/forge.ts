import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execCommand } from "@getpaseo/plugin/server";
import { errorMessage } from "../shared/format";
import { UserError } from "./text";

const GH_TIMEOUT_MS = 2 * 60_000;

/** Fails early, before anything is pushed, when the GitHub CLI cannot run here. */
export async function requireGitHubCli(dir: string): Promise<void> {
  await execCommand("gh", ["--version"], { cwd: dir, timeout: GH_TIMEOUT_MS }).catch(() => {
    throw new UserError((t) => t.ghMissing());
  });
  // Signed in too: otherwise the branch would be pushed and the pull request refused.
  await execCommand("gh", ["auth", "status"], { cwd: dir, timeout: GH_TIMEOUT_MS }).catch(() => {
    throw new UserError((t) => t.ghMissing());
  });
}

/** The GitHub repository a remote points to, as `owner/name`; null for another host or an unreadable URL. */
export function githubRepoOf(url: string): string | null {
  const match = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return match ? `${match[1]}/${match[2]}` : null;
}

/**
 * Opens a pull request of `head` into `base` with the GitHub CLI and returns its URL. One already open for
 * `head`, opened by hand or by an earlier try that did not get its answer, is returned instead.
 */
export async function openGitHubPullRequest(
  dir: string,
  request: { base: string; head: string; title: string; body: string; draft?: boolean; repo?: string | null },
): Promise<string> {
  // The body goes through a file: a long plan would pass the command line's length limit on Windows.
  const folder = await mkdtemp(join(tmpdir(), "orchestrator-pr-"));
  const bodyFile = join(folder, "body.md");
  await writeFile(bodyFile, request.body, "utf8");
  // The repository pushed to, named, so a fork's pull request does not land on its upstream instead.
  const owner = request.repo?.split("/")[0];
  const head = owner ? `${owner}:${request.head}` : request.head;
  const args = ["pr", "create", "--base", request.base, "--head", head, "--title", request.title, "--body-file", bodyFile];
  if (request.repo) args.push("--repo", request.repo);
  if (request.draft) args.push("--draft");
  const created = await execCommand("gh", args, { cwd: dir, timeout: GH_TIMEOUT_MS }).finally(() =>
    rm(folder, { recursive: true, force: true }).catch(() => undefined),
  ).then(
    ({ stdout }) => stdout.match(/https?:\/\/\S+/g)?.at(-1) ?? null,
    async (error: unknown) => {
      const open = await openPullRequestOf(dir, request.head, request.repo ?? null);
      if (open) return open;
      throw new UserError((t) => t.pullRequestFailed(errorMessage(error)));
    },
  );
  if (!created) throw new UserError((t) => t.pullRequestFailed("gh gave no pull request URL"));
  return created;
}

async function openPullRequestOf(dir: string, head: string, repo: string | null): Promise<string | null> {
  const target = repo ? ["--repo", repo] : [];
  const viewed = await execCommand("gh", ["pr", "view", head, ...target, "--json", "url,state", "--jq", "select(.state == \"OPEN\") | .url"], {
    cwd: dir,
    timeout: GH_TIMEOUT_MS,
  }).catch(() => null);
  return viewed?.stdout.trim() || null;
}
