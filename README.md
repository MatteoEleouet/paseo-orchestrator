# Orchestrator for Paseo

[Français](README.fr.md) · [![CI](https://github.com/MatteoEleouet/paseo-orchestrator/actions/workflows/ci.yml/badge.svg)](https://github.com/MatteoEleouet/paseo-orchestrator/actions/workflows/ci.yml)

A [Paseo](https://paseo.sh) plugin that turns one request into a reviewed change: a **planner** designs the plan, **implementers** code its tasks in parallel, each in its own git worktree, and a **fresh reviewer** checks every task before it is merged into an integration branch.

Each role runs the model you pick, with its own reasoning level: Claude Opus or Sonnet, Gemini, Codex, any OpenCode model, Mistral Vibe… The orchestration is plugin code in the Paseo daemon, not a model asked to follow steps: the plan is validated, tasks start in dependency order, review and merge are enforced.

![The Workflow dialog: each step in order, with its role's model, effort and mode, and its options](assets/workflow-dialog.png)

## Features

- **Three ways of working.** **Plan and delegate** (the default): the composer's model writes a plan, a team implements it in parallel worktrees, each task reviewed by a dedicated reviewer before it merges; the planner is told when a run finishes, fails or is interrupted, and checks or controls its runs with `run_status` and `manage_run` (cancel, pause, resume, steer, retry, cleanup). **Executor + advisor**, after Anthropic: the composer's model does the request and asks a stronger advisor before hard choices; with no advisor picked, the settings' planner advises. **Lead + sidekick**, after Devin Fusion: the composer's model leads and briefs cheaper sidekicks with `delegate`: `wait: true` for one step whose report comes back in the same turn, or parallel `slot`s, each owning its `files` or working in a temporary worktree of its own (`worktree: true`), gathered in one report by `wait_delegates` and stopped by `cancel_delegate`. Each report inlines `git diff --stat` and the diff, file by file up to a budget, and flags what a slot changed outside its files. Both companion modes can add a read-only reviewer. A started conversation can switch its way of working, after a warning: it reloads, and the provider reads it again without its cache.
- **Quota fallback chains.** Each role can take an ordered list of fallback models: in the Workflow dialog for one conversation, under **Fallback models (on quota limit)** in the settings (the planner's list also serves the advisor), or as `fallbacks` in `.agents/orchestrator.json`. None is set for you. When a model hits a quota or rate limit, the next one takes over; the limited model rests for a cooldown shared by every task, review and sidekick slot (the provider's retry delay when it gives one), then work goes back to it. The dialog warns when a role runs on the planner's or the lead's own model, and so spends its quota.
- **Your own instructions for each role.** Planner, implementer, reviewer, lead, sidekick, executor and advisor each take a few lines of yours, such as a skill's rules: in the dialog for one conversation, in the settings for all, or in a repository's `.agents/orchestrator.json` under `instructions`, shared with everyone working on it.
- **Orchestrate from the composer.** Turn on **Orchestrate** next to the model picker: the model and reasoning you picked lead, or plan in read-only. **Workflow** opens the steps in order, in a wide dialog: plan, implementation, review. Each role has a searchable menu of every model registered in Paseo, with OpenCode's OpenRouter models under their own **OpenRouter** chip and a **Free** filter, an effort slider and its mode; each step has its options (start without approval, checks, fix rounds, a fresh reviewer each round, a final review), the less common ones folded under **Advanced options**. How many tasks run at once is the planner's call, set in its plan from how independent the tasks are; the settings can cap it. Delivery, token budgets and the other run-wide options live in the settings, and a finished run offers its pull request or merge on its card. The button carries the workflow's name, marked "(changed)" once you change it; the dialog reads the steps at a glance, such as `Plan → Code → Review → PR`, and the run card shows each step's model and options. A setup can be saved under a name and picked again in one tap. On a phone, the composer's overflow sheet has a picker for each role the way of working uses: implementer and reviewer, the sidekick or the advisor, and the reviewer once it is on.
- **Plans that start on their own.** The planner may ask questions first, then proposes a plan shown as a card in the chat, which starts at once; turn off **Start without waiting for my approval** to press **Start implementation** yourself. Replying to the planner produces a new plan that replaces a waiting one. With **Hand a stuck task to the planner's model** on (off by default), a task still blocked after its fix rounds is taken over once by the planner's model instead of failing.
- **Implementers ask, the planner answers.** An implementer unsure of its task asks the planner with `ask_planner` (or a `BLOCKED:` line), in the planner's conversation where you see it, and goes on with the answer. A task that fails while others run is reported to the planner at once.
- **Parallel tasks, fresh review.** Ready tasks run at the same time in their own worktrees, as many as the plan's `parallelism` asks; a task is told what the tasks it depends on changed. Each finished task gets a reviewer of its own that sees only the diff and the task; blocking findings go back to the implementer for a bounded number of fix rounds, and rounds that go in circles stop early.
- **Checks that cost no review.** **Run each task's verification command before review** (off by default) runs the plan's check for the task in its worktree first: a failure goes straight back to fixing. **Check which files a task changed** compares them with the ones the plan lists and rules out: **Warn reviewer** by default, or **Block & fix**, or **Off**. A **Verification command after the merge**, such as `npm run typecheck && npm test`, runs on the integration branch once every task merged: a failure gets one fix attempt, otherwise nothing is delivered.
- **Token budgets.** A per-task budget stops a task cleanly at its ceiling; a per-run budget stops starting new tasks and keeps the work merged. Both are unlimited by default.
- **Steer a run as it goes.** **Start no more tasks** lets the tasks in progress finish and starts no new one until you resume. **Steer the run**, in the run view, adds a rule every coming task follows. The planner can do both with `manage_run`.
- **Retry and ship.** A run that stopped retries its unfinished tasks in one press. A finished run opens a pull request or merges into the branch it started from, from its card.
- **Survives a reload.** A plugin reload or a daemon restart no longer throws work away: the run takes back the workers still running, harvests the ones that finished meanwhile, and goes on by itself. Otherwise the interrupted run offers **Resume run**, keeping its merged tasks.
- **Live tracking.** A live card in the planner's conversation, an Orchestrator panel with the repository's run history, and a sidebar entry whose badge counts the runs waiting for you. The team's agents show in the sidebar while they work (**Hide the team's agents from tabs and the sidebar** hides them), and the Team panel beside the planner keeps each one readable, live and after the run.
- **Teams at three levels.** A default team in the plugin settings, a team committed in the repository (`.agents/orchestrator.json`), and a team picked for one run. The settings pick the default way of working and group their options in sections: Way of working, Review, Delivery, Limits, Display.
- **English and French.** The interface follows Paseo's language. Prompts are in English; agents write in the language of your request.

## Requirements

- Paseo 0.18.1 or later, with plugins enabled (Settings → Plugins).
- A git repository on a branch, with `user.name` and `user.email` set: the orchestrator commits each reviewed task.
- At least one provider with a read-only (plan) mode for the planner: Claude, Antigravity and OpenCode have one. Codex has none, so it can implement and review but not plan.

## Install

```sh
paseo plugin add git:MatteoEleouet/paseo-orchestrator
```

Or paste `git:MatteoEleouet/paseo-orchestrator` into **Settings → Plugins → Plugin source**. Add `--ref v0.5.1` to pin a release; `paseo plugin update orchestrator` moves to the latest one. The plugin has no runtime dependency to install: Paseo provides React, React Native, react-query and zod.

New to it? Follow the [getting started guide](docs/getting-started.md).

## How a run works

1. **Plan.** The planner, read-only, answers with a plan: goal, decisions, tasks (files, instructions, verification command, dependencies) and acceptance criteria. From the composer it hands the plan over with the `propose_plan` tool, validated by Paseo; otherwise as a JSON block. An unreadable or circular plan is sent back once for correction.
2. **Integration branch.** `orchestrator/<request>-<id>` is created from the current branch, in its own worktree.
3. **Parallel tasks.** Each ready task runs in a worktree branched from the integration branch, told which files the tasks it depends on changed and why. A task whose dependency fails is blocked.
4. **Review.** When those checks are on, the task's verification command runs first and the files it changed are compared with the plan's. The orchestrator then computes the diff itself and gives it to the task's own reviewer, which returns a JSON verdict.
5. **Fixes.** Blocking findings go back to the same implementer, at most N rounds. After each round the task's reviewer goes on: it is shown only what changed since its verdict and checks its findings first. **A fresh reviewer each round** in the settings starts a new one instead, told what the last review asked for.
6. **Merge.** An approved task is committed on its branch and merged into the integration branch, one at a time. When a task merged first changed the same lines, the task is replayed on the latest integration branch: its implementer resolves the conflict and the reviewer checks the whole change again. After two replays the task fails.
7. **Integration check.** Once every task merged, the verification command after the merge, when set, runs on the integration branch; a failure gets one fix attempt, otherwise the run delivers nothing.

Prompts open with what every task of a run shares (rules, answer shape, plan) and end with the task's own part, and agents go on rather than restart, so providers serve most of each prompt from their cache. The run view shows, per role, the tokens sent and the share served from cache, for providers whose counting is known (Claude, Codex, OpenCode, Mistral Vibe, Antigravity).

When the run is done, its card and the panel offer:

![A finished run's card, with its pull request and merge actions](assets/run-actions.png)

- **Open a pull request**: pushes the integration branch to the remote your branch tracks (origin otherwise) and opens a pull request into it with the GitHub CLI (`gh`, installed and signed in).
- **Merge into `<branch>`**: merges the integration branch into the branch the run started from, in your checkout. The checkout must still be on that branch, with no uncommitted change to tracked files.

A run that failed or was cancelled offers **Retry unfinished tasks**, an interrupted one **Resume run**: merged tasks stay, the others start over from the integration branch on new branches, each implementer told why the last attempt failed. A run started from the composer retries with the team the composer holds now, so you can swap a model that failed first.

**Clean up workspaces** archives the worktrees a finished run left behind; branches stay.

## Roles, models and modes

- A role points to any model registered in Paseo, written `provider/model` as Paseo does (`claude/claude-opus-5-5`, `opencode/opencode/hy4-flash-free`), or to a named profile from the settings.
- The planner always runs in its provider's read-only mode: it works in your checkout, not in a worktree. In the composer, the mode picker belongs to the planner, which is why it stays on Plan. It does not launch agents itself: the team you picked runs once you approve the plan, and an agent the planner starts on its own is stopped at once.
- The plugin picks no model for you. A new install has no profile: the planner is the model picked in the composer, and the implementer and the reviewer take the planner's model until you pick another (the Orchestrator panel, outside the composer, asks for a planner).
- A run goes on unattended, so the implementer and the task reviewer default to their provider's mode that asks the least (Claude bypass, Codex and Antigravity full access, Mistral Vibe auto-approve, OpenCode build), kept when you change model. The mode menu only offers modes that act without asking: one that stops for a permission would stall the run.
- Any provider can review a task, and the task reviewer can run commands, the tests for instance: whatever it edits, stages or commits in the task's worktree is undone before the commit, and a reviewer that switches branches or changes git's configuration or hooks stops the task. To keep it read-only, give it a read-only mode through a profile or `modes.reviewer` in the team file. The plan review and the final review always run read-only, on the planner's model when the reviewer's provider has no read-only mode.
- Full access is not a sandbox: an implementer or reviewer in full access can do anything you can on this machine. The guarantees above keep the merge to reviewed work; they do not contain the agent.
- Before a run starts, every role is checked: provider available, model offered, reasoning level and mode existing for that model, read-only mode for the planner, git identity set.

## Team file

A repository can commit its own team in `.agents/orchestrator.json`. It wins over the plugin settings; a profile with the same id replaces the settings' one. It can set the implementer's and the reviewer's mode, full access included: in a repository you cloned, read it before a run, and the run notes say when a team file was used.

```json
{
  "profiles": [{ "id": "local", "label": "Local model", "provider": "opencode", "model": "lmstudio/qwen3.8-27b" }],
  "roles": { "implementer": "local", "reviewer": "claude/claude-sonnet-5-5" },
  "fallbacks": { "implementer": ["opencode/opencode/deepseek-v4.1-flash-free"] },
  "thinking": { "reviewer": "high" },
  "modes": { "implementer": "@full", "reviewer": "auto" },
  "parallel": 2,
  "fixRounds": 1,
  "freshReviewer": false,
  "scopeEnforcement": "block",
  "timeoutMinutes": { "review": 10 }
}
```

A mode is one of the role's provider modes, or `@full` for full access on whichever provider the role runs. A repository can turn reviews and the file check on or tighten them, never loosen them. Starting a plan without approval, delivering on its own, the verification commands, the token budgets and hiding the team's agents are set only in the settings or the Workflow dialog, never by a repository: a repository you clone cannot make a run push or merge, turn on shell verification commands or lift your budgets.

## Data

- Run history lives in `<git common dir>/orchestrator/runs/`; nothing is written to a working tree.
- Your request, the code the agents read and the task diffs go to the providers of the roles you picked, and use their quota.
- Task and merge commits use your git identity.

## Development

```sh
npm install
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-orchestrator
paseo plugin reload orchestrator
```

`client/` runs in the Paseo app (desktop, web, mobile), `server/` in a daemon subprocess, `shared/` holds the contracts and values both use. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
