# Changelog

## 0.4.0

- **Three workflows, Devin Fusion's by default.** The dialog shows the three ways of working as cards, each saying what it does and when it fits, with the saved workflows as chips under them: **Lead + sidekick** (the default), **Plan and delegate** and **Executor + advisor**; the options the former Careful, Launch and leave, Express and One task at a time set are switches in the dialog. New defaults: a plan starts without approval, the plan is not reviewed, the planner reviews each task, and a task still stuck goes to the planner's model. Settings left on the old defaults move to the new ones. A sidekick left unset is the settings' implementer, else the lead's own model.
- **A running conversation's planner can change model** within its provider; the menu says why other providers are not offered there.
- **Review off reads as off.** The review step's switch sits beside its title, and the step greys out when it is off. The final review moves to the delivery step, where it happens.
- **Clearer words.** Reasoning levels read in the app's language, and the dialog's options say plainly what they do.
- **Three ways to work.** Besides **Plan and delegate**: **Executor and advisor** (Anthropic's pattern: the composer's model does the request itself and asks a stronger advisor through a tool; the advisor goes on from question to question) and **Lead and sidekick** (Devin Fusion's: the composer's model leads and briefs a cheaper sidekick through a tool; the sidekick's report comes back as its message, without cutting the lead off). The way of working is fixed when the conversation starts.
- **The planner can review.** "Who reviews" offers the planner: each task's review goes on in the planner's own conversation, which already holds the plan, so the provider serves it from its cache.
- **Escalation.** A task still blocked after its fix rounds can be handed, once, to an implementer on the planner's model, told what the review asked and what was tried.
- **Per-role instructions**, for every role of every way of working (planner, implementer, reviewer, lead, sidekick, executor, advisor), in the dialog, the settings or a repository's `.agents/orchestrator.json`; higher limits (16 tasks at once, 10 fix rounds), and delivery as a draft pull request.
- **Every provider, everywhere.** In a started conversation too, the lead's, planner's or executor's menu lists every provider's models. Paseo keeps a started conversation on its provider, so picking another provider's model offers to open a new conversation with it, beside this one, with the same workflow.
- **Switch the way of working mid-conversation.** After a warning that the provider loses the conversation's cache, the conversation reloads with the new way of working's instructions and tools. Checked on Antigravity; Mistral Vibe keeps its first tools after a reload, so start a new conversation there.
- **A reviewer for Lead + sidekick and Executor + advisor**, off by default. A read-only reviewer reads what the sidekick changed for a brief before the lead gets its report, or each executor turn that changed files; a blocking finding goes back to the sidekick or the executor for the fix rounds set, and the reviewer goes on from one review to the next for the cache.
- **Hardened.** Read roles without a read-only mode only get a mode that asks before acting, and a planner's requests to edit files are refused. A plan found in a json block waits for you. Runs stopped by a daemon restart can be retried, their attempts' unfinished work is kept on their branch, and delivery ships only what was reviewed: a branch that moved since is refused. A commit hook that rewrites files is noted on the card. Git never prompts, merges into a checkout go one at a time, and pull requests target the repository the branch was pushed to.

## 0.3.0

- **No model picked for you.** A new install has no profile and no team: the planner is the composer's model, and the implementer and the reviewer take the planner's until you pick another. Settings saved by earlier versions keep the profiles and team they had.
- **Any provider can review.** Only the planner needs a read-only mode, since it works in your checkout; a reviewer without one runs in the mode it has, its changes undone before the merge.
- **Modes for unattended runs.** The implementer defaults to its provider's mode that asks the least, and the mode menu only offers modes that act without asking, each once, without the red warning.
- **The Careful workflow.** Two options, off by default since they add agent turns: **Review the plan before any code** (a reviewer reads the plan and the code; when it blocks, the planner corrects the plan once and the corrected plan runs) and **Review the whole change at the end** (once every task merged, a reviewer judges all of them together against the plan; one fix round on the integration branch, otherwise nothing is delivered and the card says why). The same reviewer does both, so its second review reads from the provider's cache and remembers the risks it raised. **Careful** in the picker turns both on; the run card shows where each check stands.
- **Named workflows.** The Workflow dialog opens on a picker: **Plan and delegate**, the default, follows the settings; any setup can be saved under a name (planner's model, implementer, reviewer and step options) and picked again in one tap, in any conversation. The dialog says when the picked workflow was changed since, and the composer's button shows its name. Saved workflows are listed, and deleted, under Settings.
- **An implementer that cannot do its task honestly says so.** Its rules now ask it to stop and explain rather than weaken the verification or touch other files.
- **Every acceptance criterion has a reviewer.** Each task now carries its own acceptance criteria, which its implementer is shown and its reviewer must find met: one that does not hold is a blocking finding. Before, the plan's criteria were only context for every reviewer, so a criterion no task repeated was checked by nobody (a one-task plan asking for an error and tests was approved without either). A one-task plan's criteria are that task's.
- **A run starts from up-to-date code.** Before branching, the run fetches the branch its base tracks; when the local base only lags behind it, the run starts from the remote one and says so. A local branch with its own commits stays the base; a fetch that fails or needs credentials is noted and the run goes on from the local branch.
- **Tasks that share files run one after the other.** The planner is told never to let parallel tasks touch the same files; when it does anyway, the engine now waits for one before starting the other, instead of paying a conflict, a replay and a second review.
- **A Workflow dialog.** The composer's Team button becomes **Workflow**: a wide dialog with the steps in order (plan, implementation, review, delivery), each with its role's model, effort and mode, and its options. Paseo's plugin dialog is capped at 520 px; this one takes the window's width, up to 1040 px. The button reads the workflow at a glance (`Plan → Code → Review → PR`), and run cards show each step's model and options.
- **Start without approval.** A plan proposed from the composer can start at once, for a request you launch and leave. Off by default. A plan that corrects one still running, or repeats one that already ran, waits for you instead.
- **Automatic delivery.** A run whose tasks all merged can open its pull request or merge into its base on its own. When that fails, a note on the card says why and the card still offers both. Off by default. Both options live in the settings and the Workflow dialog only: a repository's `.agents/orchestrator.json` cannot turn them on.
- **The reviewer goes on.** After each fix round the task's reviewer continues its conversation instead of a new one starting: it is shown only what changed since its verdict, checks its findings first and raises new ones only for real bugs, so reviews converge and the provider serves the conversation from its cache. After a replay it checks the whole change again. **A fresh reviewer each round** (settings, or `freshReviewer` in `.agents/orchestrator.json`) brings back a new reviewer per round, now told what the last review asked for and what the implementer answered.
- **Prompts built for the provider's cache.** Implementer and reviewer prompts open with what every task of a run shares (rules, answer shape, goal, decisions, criteria) and end with the task's own part.
- **Cache measured.** The run view shows, per role, the tokens sent and the share the provider served from its cache. Each provider counts its own way (per turn or per conversation, cache inside the input count or not); Claude, Codex, OpenCode, Mistral Vibe and Antigravity are read correctly, others are not shown.

## 0.2.2

- The overview and the README say that a repository's `.agents/orchestrator.json` can give the implementer and the reviewer full access, so read it in a repository you cloned (registry review advice).

## 0.2.1

- **Open a pull request** is offered only when the repository has a remote to push to: the one the base branch tracks, otherwise origin, otherwise its only remote.
- **Retry unfinished tasks** appears once a cancelled run has fully stopped, not while its agents are still stopping.

## 0.2.0

- **Retry.** A run that failed, was interrupted or was cancelled retries its unfinished tasks from its card or the panel. Merged tasks stay; the others start over from the integration branch on new branches, each implementer told why the last attempt failed. A composer run retries with the team its composer holds now. After a cleanup, the integration worktree is recreated on its branch.
- **Conflicts resolved, not failed.** When a task merged first changed the same lines, the task is replayed on the latest integration branch, its implementer resolves the conflict and a new reviewer checks it again, at most twice. A conflict markers cannot show (a binary file, a file one side deleted) makes the implementer redo its task on the latest integration branch instead.
- **Ship a finished run.** **Open a pull request** pushes the integration branch and opens a pull request with the GitHub CLI; **Merge into `<branch>`** merges it into the branch the run started from, in a checkout still on that branch with no uncommitted change to tracked files.
- **Full access that follows the model.** A new mode choice for the implementer and the reviewer resolves to the mode of the role's provider that asks the least, and stays when the role changes model. In team files, write it `@full`.
- An agent that an orchestrating planner starts on its own is stopped at once: the team you picked implements the plan.
- Stricter review: a task's review covers everything since the commit it started from, including commits its implementer made on its own, and a task whose implementer switched branches stops. Review diffs and replays ignore personal git diff settings.
- Fixed: the parallel tasks of a long request shared one worktree folder, so all but one failed. Each worktree now has its own folder, and the engine merges the branch Paseo actually created.

## 0.1.1

- The reviewer can be given a mode that runs commands, full access included, for instance to run the tests, from the Team dialog, the panel, the settings or `.agents/orchestrator.json`. After each review the task's worktree is put back exactly as the reviewer was shown it (branch tip, staged tree, files), so nothing it changed reaches the commit; a reviewer that switched branches or changed git's configuration or hooks stops the task. Full access is not a sandbox: the agent can still act anywhere on the machine. The planner always stays read-only.
- The planner is told not to launch agents itself: the team picked for the conversation runs once the plan is approved. The one-time role reminder is no longer sent after a turn that used tools.
- Mistral Vibe: the implementer's automatic mode is now smart-approve, which asks before risky actions, rather than auto-approve, which approves everything. Modes that approve everything (auto-approve, bypass, full access) are flagged as risky even when the provider does not mark them.

## 0.1.0

First public release.

- **Orchestrate from the composer.** An Orchestrate toggle turns the agent being created into the planner, in its provider's read-only mode; a Team dialog sets each role's model, effort and, for the implementer, its mode. Phones get one picker per setting.
- **Any Paseo model in any role.** A role points to a named profile or straight to a model registered in Paseo (`provider/model`). The model menu searches every available provider, filters by provider, and lists the profiles first.
- **Plan, parallel implementation, fresh review.** Plans are validated (dependencies, cycles), tasks run in parallel in their own worktrees, a new read-only reviewer judges each diff, blocking findings get bounded fix rounds, approved tasks merge one at a time into `orchestrator/<request>-<id>`.
- **Plans you approve.** Composer plans wait as a card with Start implementation and Cancel; a newer plan from the same planner replaces the waiting one.
- **Implementer mode.** Automatic (a reviewed auto mode) by default, or any writing mode of its provider, full access included, from the Team dialog, the panel, the settings or `.agents/orchestrator.json` (`modes`).
- **Teams at three levels.** Plugin settings, a repository's `.agents/orchestrator.json`, and per run; reasoning level per role at each level.
- **English and French.** The interface follows Paseo's language; run errors, notes and agent titles use the language of whoever started the run. Prompts are in English and agents write in the language of the request.
- **Live tracking.** Run card in the planner's conversation, Orchestrator panel with the repository history, sidebar badge for runs waiting on you, recent runs across repositories.
