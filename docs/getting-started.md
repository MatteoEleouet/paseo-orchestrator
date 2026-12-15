# Getting started

[Français](getting-started.fr.md)

This guide takes you from installing the plugin to merging your first orchestrated change, in about ten minutes.

## 1. Install the plugin

You need Paseo 0.18.1 or later with plugins enabled (**Settings → Plugins**).

```sh
paseo plugin add git:MatteoEleouet/paseo-orchestrator
```

Paseo asks you to trust the plugin: its server code runs on your machine, like any Paseo plugin. Once installed, an **Orchestrator** entry appears in the sidebar and under **Settings → Plugins**.

## 2. Check your providers

Open **Settings → Providers** in Paseo. You need at least one provider with a read-only mode, for the planner and the reviewer:

| Provider | Plan or review | Implement |
|---|---|---|
| Claude | yes (plan mode) | yes |
| Antigravity | yes (plan mode) | yes |
| OpenCode | yes (plan mode) | yes |
| Codex | no read-only mode | yes |

Every model these providers list shows up in the plugin's menus. Nothing else to configure.

## 3. Prepare the repository

The orchestrator works on a git repository checked out on a branch, and commits each reviewed task:

```sh
git config user.name "Your Name"
git config user.email "you@example.com"
```

Uncommitted changes are not included: a run starts from the last commit, and its card says so.

## 4. Run your first request from the composer

1. Open a workspace on the repository and start a new agent.
2. In the composer, pick the **model** and **reasoning** that will plan, for example Claude Opus at high reasoning.
3. Turn on **Orchestrate** (the workflow icon next to the pickers). The mode switches to Plan and stays there: the planner never edits files.
4. Optional: press **Workflow** to set the steps: the implementer and the reviewer, and each step's options. Each role has a model menu (search, or filter by provider), an effort slider, and for the implementer and the reviewer their mode: **Full access** follows the model and stays when you change it. Leave a role on **Default team** and an option on its default to use your settings. **Start without waiting for my approval** runs the plan as soon as it is proposed. The planner decides how many tasks run at once; a finished run offers to open the pull request or merge from its card.
5. Write your request and send it as usual.

The planner may ask you questions first. Then it proposes a plan, shown as a card under its answer, with the team that will run it.

## 5. Approve and follow the run

- **Start implementation** launches the plan. To change it, reply to the planner: its new plan replaces the waiting one.
- The card updates live: each task goes through implementing, reviewing, fixing and merging, and through resolving conflicts when a task merged before it changed the same lines. Implementers and reviewers appear as sub-agents of the planner; open one to watch it work.
- A task waiting for a permission shows it on the card: answer in Paseo and the run carries on.
- When the run is done, the card names the integration branch, `orchestrator/<request>-<id>`, and offers **Open a pull request** (needs the GitHub CLI, `gh`) and **Merge into `<branch>`**, the branch you started from. You can also review and merge it by hand like any branch.
- If a task fails, **Retry unfinished tasks** starts the tasks that did not merge again, each told why it failed. From the composer, change the implementer or reviewer in **Workflow** first if the model was the problem.

The **Orchestrator** panel of the workspace keeps the repository's history. From there, **Clean up workspaces** archives the worktrees a finished run left behind; the branches stay.

## 6. Other ways to start a run

- **Slash commands** in any composer: `/orchestrate <request>` runs the whole cycle, `/orchestrate-plan <request>` stops at the plan for you to approve.
- **The Orchestrator panel**: write the request, pick the team for this run only, and press **Start**.

## 7. Set your default team

**Settings → Plugins → Orchestrator** holds the team every run starts from: each role's model, effort and, for the implementer and the reviewer, their mode. It also sets an optional ceiling on how many tasks run in parallel (Auto by default: the planner decides), what a finished run does with its branch, how many fix rounds a task gets, whether each round gets a fresh reviewer, and the timeouts.

A repository can commit its own team in `.agents/orchestrator.json`; it wins over the settings. See the [README](../README.md#team-file) for the format.

## Troubleshooting

| Message | What to do |
|---|---|
| "… has no read-only mode" | Pick a model from Claude, Antigravity or OpenCode to plan or review. |
| "The orchestrator commits each task: set git user.name and user.email" | Set them for the repository (step 3). |
| "The orchestrator needs a branch" | Check out a branch: the repository is on a detached HEAD. |
| "timed out after N min" | Raise the timeout in the settings, or split the request into smaller tasks. |
| "Blocking findings remain after the fix rounds" | Read the findings on the task, then **Retry unfinished tasks**, fix by hand, or raise the fix rounds. |
| "Opening a pull request needs the GitHub CLI (gh)" | Install `gh` and run `gh auth login`, or push the branch and open the pull request yourself. |
| "The run's checkout is on …" | Check out the branch the run started from, then merge again. |
| "… has uncommitted changes" | Commit or stash them, then merge again. |
| A task waits forever | It is waiting for a permission: answer it in Paseo, or pick a mode that asks less. |
