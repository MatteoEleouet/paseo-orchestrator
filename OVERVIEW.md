# Neon

Neon runs a plan, implement and review pipeline across interchangeable coding agents. A planner designs the change, implementers build its tasks in parallel, each in its own git worktree, and a fresh read-only reviewer checks every task before it is merged.

## How it works

The orchestration is plugin code in the daemon. The planner returns a JSON plan that Neon validates, including task dependencies. Ready tasks start in their own worktrees, branched from an integration branch. Neon computes each task's diff and gives it to a new reviewer in a read-only mode. Blocking findings go back to the same implementer for a bounded number of rounds. An approved task is committed and merged into the integration branch, one at a time.

## Setup

Each role points to a profile: a provider, a model, an optional reasoning level and optional modes. Profiles for Gemini 4 Neon (Antigravity), free OpenCode models and Claude Sonnet and Opus are included. Edit roles and profiles under Settings, Plugins, Neon, or override them for one run in the Neon panel. Requires Paseo 0.18.1 or later and a git repository with a checked-out branch.

## Capabilities and data

- `/neon` and `/neon-plan` slash commands, a Neon workspace panel, a live run card in the planner's timeline, settings and Command Center items.
- Run history is stored under the repository's common git directory in `neon/runs`. Nothing is written to a working tree.
- Requests, code the agents read and task diffs are sent to the providers of the selected profiles. Agents consume provider usage.
- Task and merge commits use the local git identity.
- Modes come from each provider's declared modes: planning mode for the planner and the reviewer, a reviewed auto mode for the implementer. Permission requests from read-only roles are refused.
- A repository can commit its own team in `.agents/neon.json`.
- Limits: a provider without a planning or read-only mode cannot plan or review.
