# Orchestrator

Orchestrator has coding agents work together, with any Paseo model in any role, in three ways. By default in Plan and delegate, a planner designs the change once, implementers build its tasks in parallel, each in its own git worktree, and a dedicated reviewer checks every task before it is merged into an integration branch; the planner receives closed-loop run outcome summaries and can use `run_status` and `manage_run`. In Executor + advisor, after Anthropic, the composer's model does the work and asks a stronger advisor. In Lead + sidekick, after Devin Fusion, the composer's model leads and briefs parallel cheaper sidekicks with inline git diffs, synchronous `wait: true`, wave batching via `wait_delegates`, and `cancel_delegate`. A reviewer can be added to each, per-role fallback chains continue on another provider when a quota or rate limit hits, and every role takes your own instructions.

## How it works

The orchestration is plugin code in the daemon. The planner returns a plan that the plugin validates, including task dependencies. Ready tasks start in their own worktrees, branched from an integration branch. The plugin computes each task's diff and gives it to a reviewer; blocking findings go back to the same implementer, and the same reviewer checks the fixes, for a bounded number of rounds. Optional steps review the plan before any code and the whole change before delivery. An approved task is committed and merged into the integration branch, one at a time; a task that conflicts with one merged first is replayed on the latest integration branch, resolved by its implementer and reviewed again. A stopped run retries its unfinished tasks; a finished run opens a pull request or merges into the branch it started from.

## Setup

Turn on Orchestrate in the composer. By default, Plan and delegate keeps the planner read-only for the plan while a parallel team codes and reviews each task on its own models. The Workflow dialog also offers Executor + advisor and Lead + sidekick (parallel sidekick slots). The Workflow button opens the steps in order (plan, implementation, review, delivery): each role's model (any model registered in Paseo, or a named profile), effort and, for the implementer and the reviewer, their mode, full access included; and each step's options, such as starting without approval or opening the pull request on its own. No model is imposed: left unset, the implementer and the reviewer take the planner's model. Defaults and per-role quota fallback chains live under Settings, Plugins, Orchestrator; a repository can commit its own in `.agents/orchestrator.json`, which wins over the settings and can set the implementer's and the reviewer's mode, full access included. In a repository you cloned, read that file before a run. Requires a git repository with a checked-out branch and a git identity, and a provider with a read-only mode (Claude, Antigravity, OpenCode) for the planner.

## Capabilities and data

- Composer controls (Orchestrate, Workflow with named workflows), `/orchestrate` and `/orchestrate-plan` slash commands, an Orchestrator workspace panel, a live run card in the planner's conversation, a sidebar entry, settings and Command Center items. English and French.
- Run history is stored under the repository's common git directory in `orchestrator/runs`. Nothing is written to your checkout unless you press Merge into a branch.
- Open a pull request pushes the integration branch to the remote the base branch tracks and opens the pull request with the GitHub CLI (`gh`).
- Requests, code the agents read and task diffs are sent to the providers of the selected roles. Agents consume provider usage.
- Task and merge commits use the local git identity.
- Permission requests from read-only roles are refused. A run goes on unattended: the implementer defaults to the mode that asks the least, and only modes that act without asking are offered. Agents a planner starts on its own are stopped.
- Limits: a provider without a read-only mode cannot plan; it can implement and review.
