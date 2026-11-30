# Orchestrator

Orchestrator runs a plan, implement and review pipeline across interchangeable coding agents. A planner designs the change, implementers build its tasks in parallel, each in its own git worktree, and a fresh read-only reviewer checks every task before it is merged into an integration branch.

## How it works

The orchestration is plugin code in the daemon. The planner returns a plan that the plugin validates, including task dependencies. Ready tasks start in their own worktrees, branched from an integration branch. The plugin computes each task's diff and gives it to a new reviewer in a read-only mode. Blocking findings go back to the same implementer for a bounded number of rounds. An approved task is committed and merged into the integration branch, one at a time; a task that conflicts with one merged first is replayed on the latest integration branch, resolved by its implementer and reviewed again. A stopped run retries its unfinished tasks; a finished run opens a pull request or merges into the branch it started from.

## Setup

Turn on Orchestrate in the composer: the model and reasoning picked there plan, in the provider's read-only mode. The Workflow button opens the steps in order (plan, implementation, review, delivery): each role's model (any model registered in Paseo, or a named profile), effort and, for the implementer and the reviewer, their mode, full access included; and each step's options, such as starting without approval or opening the pull request on its own. A default team lives under Settings, Plugins, Orchestrator; a repository can commit its own in `.agents/orchestrator.json`, which wins over the settings and can set the implementer's and the reviewer's mode, full access included. In a repository you cloned, read that file before a run. Requires a git repository with a checked-out branch and a git identity, and a provider with a read-only mode (Claude, Antigravity, OpenCode) for the planner.

## Capabilities and data

- Composer controls (Orchestrate, Team), `/orchestrate` and `/orchestrate-plan` slash commands, an Orchestrator workspace panel, a live run card in the planner's conversation, a sidebar entry, settings and Command Center items. English and French.
- Run history is stored under the repository's common git directory in `orchestrator/runs`. Nothing is written to your checkout unless you press Merge into a branch.
- Open a pull request pushes the integration branch to the remote the base branch tracks and opens the pull request with the GitHub CLI (`gh`).
- Requests, code the agents read and task diffs are sent to the providers of the selected roles. Agents consume provider usage.
- Task and merge commits use the local git identity.
- Permission requests from read-only roles are refused. A run goes on unattended: the implementer defaults to the mode that asks the least, and only modes that act without asking are offered. Agents a planner starts on its own are stopped.
- Limits: a provider without a read-only mode cannot plan; it can implement and review.
