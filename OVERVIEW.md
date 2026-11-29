# Orchestrateur

Orchestrateur runs a plan, implement and review pipeline across interchangeable coding agents. A planner designs the change, implementers build its tasks in parallel, each in its own git worktree, and a fresh read-only reviewer checks every task before it is merged.

## How it works

The orchestration is plugin code in the daemon. The planner returns a JSON plan that the plugin validates, including task dependencies. Ready tasks start in their own worktrees, branched from an integration branch. The plugin computes each task's diff and gives it to a new reviewer in a read-only mode. Blocking findings go back to the same implementer for a bounded number of rounds. An approved task is committed and merged into the integration branch, one at a time.

## Setup

Each role runs any model registered in Paseo, written `provider/model`, or a profile: a provider, a model, an optional reasoning level and optional modes. Profiles for Claude Opus and Sonnet, Gemini 4 Neon (Antigravity), free OpenCode models and Mistral Vibe models are included. Edit roles and profiles under Settings, Plugins, Orchestrateur, override them for one run in the Orchestrateur panel, or pick the whole team from the composer's Équipe button. Requires Paseo 0.18.1 or later and a git repository with a checked-out branch.

## Capabilities and data

- An Orchestrer toggle and an Équipe dialog in the composer, `/orchestrer` and `/planifier` slash commands, an Orchestrateur workspace panel, a live run card in the planner's timeline, settings and Command Center items.
- Run history is stored under the repository's common git directory in `orchestrator/runs`. Nothing is written to a working tree.
- Requests, code the agents read and task diffs are sent to the providers of the selected profiles. Agents consume provider usage.
- Task and merge commits use the local git identity.
- Modes come from each provider's declared modes: planning mode for the planner and the reviewer, a reviewed auto mode for the implementer. Permission requests from read-only roles are refused.
- A repository can commit its own team in `.agents/orchestrator.json`.
- Limits: a provider without a planning or read-only mode cannot plan or review.
