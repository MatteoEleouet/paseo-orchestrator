import { errorMessage } from "../shared/format";
import type { Locale } from "../shared/locale";
import type { Role } from "../shared/settings";

/**
 * What the server tells people: errors shown in the app, run notes, and the titles of the agents and
 * workspaces a run creates. Prompts for agents are in prompts.ts, always in English.
 */
const en = {
  role: { planner: "Planner", implementer: "Implementer", reviewer: "Reviewer" } satisfies Record<Role, string>,
  workspaceNotFound: () => "Workspace not found.",
  runUnknown: (runId: string) => `Unknown run: ${runId}`,
  runNotActive: () => "This run is no longer in progress.",
  runCancelled: () => "Run cancelled.",
  planNotWaiting: () => "This plan is not waiting for approval.",
  planRejected: (reason: string) => `Plan rejected: ${reason}.`,
  planMissing: () => "The plan is missing.",
  plannerMissing: () => "The planner is missing.",
  onlyFinishedCleanup: () => "Only a finished run can be cleaned up.",
  alreadyCleaned: () => "This run is already cleaned up.",
  dependencyFailed: () => "A task it depends on did not succeed.",
  tasksUnfinished: (count: number) => (count === 1 ? "1 task did not succeed." : `${count} tasks did not succeed.`),
  integrationMissing: () => "The integration branch is missing.",
  findingsRemain: () => "Blocking findings remain after the fix rounds.",
  diffTooLarge: (limit: number) => `The diff exceeds ${limit} characters: split this task so it stays reviewable.`,
  noDirectory: (workspaceId: string) => `Workspace ${workspaceId} has no folder.`,
  invalidSettings: (reason: string) => `Invalid orchestrator settings: ${reason}`,
  pluginStopped: () => "The plugin stopped during the run.",
  stepFailed: (step: string, reason: string) => `${step}: ${reason}`,
  implementation: () => "Implementation",
  fix: () => "Fix",
  escalation: () => "Escalation",
  finalFix: () => "Final fixes",
  answer: () => "Answer",
  correctedAnswer: () => "Corrected answer",
  unusableAnswer: (reason: string) => `Unusable answer after a correction: ${reason}`,
  timedOut: (minutes: number) => `timed out after ${minutes} min`,
  agentFailed: () => "the agent stopped on an error",
  repoConfigNotJson: (path: string) => `${path} is not valid JSON.`,
  repoConfigInvalid: (path: string, issues: string) => `${path} is invalid: ${issues}`,
  plannerNotChosen: () => "Choose the planner's model: in the form, or under Settings, Plugins, Orchestrator.",
  notAProfileOrModel: (role: string, ref: string) => `${role}: "${ref}" is neither a profile nor a model (provider/model).`,
  providerUnavailable: (who: string, provider: string, reason: string | null) =>
    `${who}: provider ${provider} is not available on this host${reason ? `: ${reason}` : ""}.`,
  modelNotOffered: (who: string, provider: string, model: string) => `${who}: ${provider} does not offer model ${model}.`,
  thinkingNotOffered: (who: string, level: string, model: string, levels: string[]) =>
    `${who}: reasoning level "${level}" does not exist for ${model}${levels.length > 0 ? ` (choices: ${levels.join(", ")})` : ""}.`,
  modeNotOffered: (who: string, provider: string, mode: string) => `${who}: ${provider} has no "${mode}" mode.`,
  noReadOnlyMode: (who: string, provider: string) =>
    `${who}: ${provider} has no read-only mode, so this profile can neither plan nor review.`,
  cannotPlan: (provider: string) =>
    `${provider} has no read-only mode: it can neither plan nor review. Pick another model.`,
  plannerNotFound: () => "The planner agent cannot be found.",
  plannerWithoutWorkspace: () => "The planner belongs to no workspace.",
  orchestrationOff: () => "Orchestration is not turned on for this agent.",
  detachedHead: () => "The orchestrator needs a branch: the repository is on a detached HEAD.",
  missingIdentity: () => "The orchestrator commits each task: set git user.name and user.email for this repository.",
  mergeConflict: (branch: string, files: string[]) => `Merge conflict with ${branch} in: ${files.join(", ")}`,
  mergeFailed: (branch: string, reason: string) => `Merging ${branch} failed: ${reason}`,
  reviewerChangedGitSetup: () =>
    "The reviewer changed the repository's git configuration or hooks; the task is stopped so nothing unreviewed is committed.",
  verificationChangedGitSetup: () =>
    "The verification command changed the repository's git configuration or hooks; the task is stopped so nothing unreviewed is committed.",
  implementerLeftBranch: (expected: string, actual: string) =>
    `The implementer switched the worktree from ${expected} to ${actual}; the task is stopped so nothing unreviewed is merged.`,
  reviewerLeftBranch: (expected: string, actual: string) =>
    `The reviewer switched the worktree from ${expected} to ${actual}; the task is stopped so nothing unreviewed is merged.`,
  verificationLeftBranch: (expected: string, actual: string) =>
    `The verification command switched the worktree from ${expected} to ${actual}; the task is stopped so nothing unreviewed is merged.`,
  runStillActive: () => "This run is still in progress.",
  nothingToRetry: () => "This run has no unfinished task to retry.",
  conflictResolution: () => "Conflict resolution",
  notShippable: () => "Only a finished run whose tasks all merged can ship.",
  alreadyMerged: (base: string) => `This run is already merged into ${base}.`,
  checkoutMoved: (base: string, actual: string) => `The run's checkout is on ${actual}: switch it back to ${base} to merge.`,
  checkoutDirty: (base: string) => `${base} has uncommitted changes: commit or stash them before merging.`,
  ghMissing: () => "Opening a pull request needs the GitHub CLI (gh), installed and signed in.",
  noRemote: () => "This repository has no remote to push the integration branch to.",
  pullRequestFailed: (reason: string) => `The pull request could not be opened: ${reason}`,
  pullRequestDecisions: () => "Decisions",
  pullRequestTasks: () => "Tasks",
  pullRequestAcceptance: () => "Acceptance criteria",
  noteRepoTeam: (path: string) => `Team read from ${path}.`,
  implementerStopped: (reason: string) => `The implementer changed nothing and said: ${reason}`,
  noteBaseUnpushed: (base: string) => `The local ${base} has commits its remote does not: a pull request will include them.`,
  branchMoved: (branch: string) =>
    `${branch} has commits made after the run finished, which nobody reviewed: ship it by hand, or retry the run.`,
  noteBaseLagged: (base: string, upstream: string) =>
    `The local ${base} was behind ${upstream}: the run starts from ${upstream}.`,
  noteFetchFailed: (base: string, reason: string) =>
    `The branch ${base} tracks could not be fetched (${reason}): the run starts from the local ${base}.`,
  autoStartHeld: (busy: boolean): string =>
    busy
      ? "This plan waits for you: an earlier plan of this conversation is still running (or call manage_run with action=\"cancel\" first)."
      : "This plan waits for you: the same plan already ran in this conversation.",
  commitRefused: (reason: string) => `The reviewed work could not be committed, usually a commit hook refusing it: ${reason}`,
  noteHookChanged: (title: string, files: string) =>
    `A commit hook of the repository changed "${title}" while committing it (${files || "some files"}): those changes were not reviewed.`,
  autoStartOverBudget: () => "This plan waits for you: the previous run of this conversation used up its token budget.",
  autoStartJson: () => "This plan was found in a json block of the planner's answer, which may be a draft: it waits for you.",
  autoStartFailed: (reason: string) => `The plan could not start on its own: ${reason} Start it from this card.`,
  deliveryFailed: (reason: string) => `The automatic delivery failed: ${reason} Ship the run from this card.`,
  noteDirty: () => "Uncommitted changes in the workspace are not included: the run starts from the last commit.",
  planTitle: (request: string) => `Plan · ${request}`,
  integrationTitle: (request: string) => `Integration · ${request}`,
  taskTitle: (title: string) => `Task · ${title}`,
  implementationTitle: (taskId: string) => `${taskId} · implementation`,
  reviewTitle: (taskId: string, round: number) => `${taskId} · review ${round}`,
  reviewerTitle: () => "Reviewer",
  companionReviewFailed: (reason: string) => `The review could not run (${reason}): check these changes yourself.`,
  planReviewTitle: () => "Plan review",
  escalationTitle: (taskId: string) => `${taskId} · escalated`,
  noteEscalated: (title: string) => `"${title}" did not pass review after its fixes: the planner's model took it over.`,
  advisorTitle: () => "Advisor",
  plannerBusy: () => "The planner's conversation stayed busy too long to take this request.",
  switchNotFound: () => "The conversation to switch was not found: open it again and retry.",
  advisorBusy: () => "Your advisor is still answering an earlier question: ask again in a moment, or carry on.",
  sidekickTitle: () => "Sidekick",
  sidekickPoolTitle: (index: number) => `Sidekick · #${index}`,
  sidekickWorktreeTitle: (slot: string) => `Sidekick worktree · ${slot}`,
  sidekickSlotTitle: (slot: string) => `Sidekick · ${slot}`,
  sidekickWorktreeApplied: () => "Isolated worktree changes were applied cleanly to this checkout.",
  sidekickWorktreeConflict: (branch: string) =>
    `Isolated worktree changes conflicted with this checkout; they were preserved as the last commit of branch "${branch}", on top of a snapshot of your checkout: take only that commit (git diff ${branch}~1 ${branch}), never merge the branch.`,
  sidekickWorktreeSaved: (branch: string) =>
    `Partial isolated worktree changes were preserved as the last commit of branch "${branch}" (checkout untouched); take only that commit (git diff ${branch}~1 ${branch}).`,
  noSidekick: () => "No sidekick is set for this conversation: pick one in the Workflow dialog, or do the task yourself.",
  delegated: () => "Handed over: your sidekick is working on it. Its report will arrive as a message; carry on meanwhile, without editing the files you gave it.",
  delegatedTo: (model: string, slot: string | null, queued: boolean) => {
    const where = slot ? ` on slot "${slot}"` : "";
    const queue = queued ? " (queued behind the active slots)" : "";
    return `Handed over to ${model}${where}${queue}. Its report will arrive as a message; carry on meanwhile, without editing the files you gave it.`;
  },
  delegateStillRunning: (slots: string[]) =>
    `Sidekick slot(s) still running after wait timeout: ${slots.join(", ")}. They continue in the background and will report when finished (or call wait_delegates again).`,
  noActiveDelegates: () => "No active sidekick slots or buffered reports.",
  delegatesCancelled: (slots: string[]) => `Cancelled and archived sidekick slot(s): ${slots.join(", ")}.`,
  noRunsForConversation: () => "No orchestrator runs found for this conversation yet.",
  runNotOwned: (runId: string) => `Run "${runId}" was not found for this conversation.`,
  runCancelledByPlanner: (runId: string) => `Cancelled orchestrator run ${runId}.`,
  runPausedByPlanner: (runId: string) => `Paused task dispatch for orchestrator run ${runId}.`,
  runResumedByPlanner: (runId: string) => `Resumed task dispatch for orchestrator run ${runId}.`,
  runSteeredByPlanner: (runId: string) => `Added steering instruction to orchestrator run ${runId}.`,
  runRetriedByPlanner: (runId: string) => `Resumed unfinished tasks of orchestrator run ${runId}.`,
  runCleanedByPlanner: (runId: string, archived: number) =>
    `Cleaned up ${archived} leftover workspace(s) of orchestrator run ${runId} (branches kept).`,
  noRunToManage: (action: "cancel" | "retry" | "cleanup" | "pause" | "resume" | "steer"): string =>
    action === "cancel"
      ? "No active orchestrator run to cancel for this conversation."
      : action === "pause"
        ? "No running orchestrator run to pause for this conversation."
        : action === "resume"
          ? "No paused orchestrator run to resume for this conversation."
          : action === "steer"
            ? "No active or editable orchestrator run to steer for this conversation."
            : action === "retry"
              ? "No failed, cancelled, or interrupted orchestrator run to retry for this conversation."
              : "No finished orchestrator run with uncleaned workspaces for this conversation.",
  runNotRunning: () => "Only a running execution can pause or resume dispatch.",
  runCannotSteer: () => "Steering instructions cannot be added to a finished or superseded run.",
  steeringLimitReached: () => "Maximum number of steering instructions reached for this run.",
  steerTaskNotFound: (taskId: string) => `Task "${taskId}" was not found in this run.`,
  steerTaskNotEditable: (taskId: string) =>
    `Task "${taskId}" is already in progress or merged and cannot be edited directly; send a run-wide steering instruction instead.`,
  steerInstructionRequired: () => "A steering instruction is required.",
  noteDispatchPaused: () =>
    "Task dispatch paused: in-flight tasks will finish and merge, no new tasks will start until resumed.",
  noteDispatchResumed: () => "Task dispatch resumed.",
  noteRunSteered: (preview: string) => `Live steering added: ${preview}`,
  noteTaskSteered: (title: string, preview: string) => `Updated task "${title}": ${preview}`,
  noteReconciledMerged: (title: string) =>
    `Recovered after reload: "${title}" was already merged into the integration branch.`,
  noteInterruptedResumable: (done: number, total: number) =>
    `Interrupted by reload (${done}/${total} tasks already merged). Click Resume to continue without redoing completed work.`,
  noteTaskAdoptedRunning: (title: string) => `Resumed live worker for "${title}" without restarting.`,
  noteTaskAdoptedFinished: (title: string) => `Harvested finished work for "${title}" into review/merge.`,
  noteAutoResumed: (count: number) => `Automatically resumed after reload with ${count} preserved task(s).`,
  noteFallback: (role: string, from: string, to: string) => `${role}: ${from} hit a quota/rate limit, switched to ${to}.`,
  sidekickFallbackNote: (from: string, to: string) => `Note: ${from} hit a quota/rate limit; switched to ${to}.`,
  noteReviewsSkipped: (reason: string) => `The plan review and the final review are skipped: ${reason}.`,
  noReadOnlyCritic: () => "neither the reviewer's nor the planner's provider has a read-only mode, which this review needs",
  executorWithoutWorkspace: () => "This conversation belongs to no workspace: its advisor has nowhere to start.",
  noAdvisor: () => "No advisor is set for this conversation: pick one in the Workflow dialog, or carry on alone.",
  noPlannerToAsk: () =>
    "No planner can answer this run's questions: decide yourself, conservatively and within your task's files, and say what you assumed in your summary.",
  questionsExhausted: (max: number) =>
    `You already asked the planner ${max} questions for this task: decide yourself, conservatively, and say what you assumed in your summary.`,
  notAnImplementer: () => "Only an implementer of a running task can ask the planner.",
  clarification: () => "Clarification",
  noteAskedPlanner: (task: string) => `Task ${task} asked the planner a question and went on with its answer.`,
  finalReviewTitle: () => "Final review",
  finalFixTitle: () => "Final fixes",
  planNotRevised: () => "the planner sent no corrected plan",
  finalReviewNoBase: () => "this run started before the final review existed",
  notePlanRevised: (count: number) => `The plan was corrected after its review: ${count} task(s).`,
  notePlanReviewFailed: (reason: string) => `The plan's review did not complete (${reason}): the run goes on with the plan as it was.`,
  noteFinalRemaining: () =>
    "The final review still has blocking findings after one fix round: its fixes are left uncommitted in the integration worktree, and nothing was delivered. Decide from this card.",
  noteFinalReviewFailed: (reason: string) => `The final review did not complete (${reason}).`,
  integrationVerifyFixTitle: () => "Integration verification fixes",
  integrationVerifyFailed: (command: string) => `Post-merge integration verification failed (${command}).`,
  noteIntegrationVerifyFailed: (reason: string) => `Post-merge integration verification failed (${reason}).`,
  verificationFailed: (command: string, reason: string) => `Verification "${command}" failed: ${reason}`,
  scopeViolation: (files: string) => `Task modified files outside its allowed scope: ${files}.`,
  noteScopeWarning: (title: string, files: string, more: number) =>
    `"${title}" changed files outside its declared scope: ${files}${more > 0 ? ` and ${more} more` : ""}. The scope check only warns, so the task goes on.`,
  noteCooldownSkipped: (role: string, from: string, to: string) =>
    `${role} ${from} is cooling down after a rate limit; starting directly with ${to}.`,
  sidekickCooldownNote: (from: string, to: string) => `Skipped ${from} (rate-limit cooldown); used ${to}.`,
  fixLoopOscillation: (round: number) =>
    `Stopped fix loop early: worktree returned to the exact same state as round ${round} (oscillation).`,
  fixLoopStagnation: () =>
    "Stopped fix loop early: identical blocking failure repeated on consecutive rounds (stagnation).",
  noteCircuitBreakerEscalated: (title: string) =>
    `${title}: fix loop stalled; escalating early to the planner's model.`,
  taskBudgetExceeded: (used: string, limit: string) => `Task token budget reached (${used} / ${limit}).`,
  retryOverBudget: (used: string, limit: string) =>
    `This run already used ${used} tokens of its ${limit} budget: raise "Max tokens per run" in the settings to retry it.`,
  runBudgetExceeded: (used: string, limit: string) =>
    `Run token budget reached (${used} / ${limit}); remaining tasks cancelled.`,
  noteRunBudgetPaused: (used: string, limit: string) =>
    `Token budget reached (${used} / ${limit}): no new tasks will start; completed tasks are preserved.`,
};

export type ServerText = typeof en;

const fr: ServerText = {
  role: { planner: "Planificateur", implementer: "Implémenteur", reviewer: "Relecteur" },
  workspaceNotFound: () => "Espace de travail introuvable.",
  runUnknown: (runId) => `Exécution inconnue : ${runId}`,
  runNotActive: () => "Cette exécution n'est plus en cours.",
  runCancelled: () => "Exécution annulée.",
  planNotWaiting: () => "Ce plan n'attend pas de validation.",
  planRejected: (reason) => `Plan refusé : ${reason}.`,
  planMissing: () => "Le plan manque.",
  plannerMissing: () => "Le planificateur manque.",
  onlyFinishedCleanup: () => "Seule une exécution terminée peut être rangée.",
  alreadyCleaned: () => "Cette exécution est déjà rangée.",
  dependencyFailed: () => "Une tâche dont elle dépend n'a pas abouti.",
  tasksUnfinished: (count) => (count === 1 ? "1 tâche n'a pas abouti." : `${count} tâches n'ont pas abouti.`),
  integrationMissing: () => "La branche d'intégration manque.",
  findingsRemain: () => "Des constats bloquants restent après les tours de correction.",
  diffTooLarge: (limit) => `Le diff dépasse ${limit} caractères : découpe cette tâche pour qu'elle reste relisible.`,
  noDirectory: (workspaceId) => `L'espace de travail ${workspaceId} n'a pas de dossier.`,
  invalidSettings: (reason) => `Réglages de l'orchestrateur invalides : ${reason}`,
  pluginStopped: () => "Le plugin s'est arrêté pendant l'exécution.",
  stepFailed: (step, reason) => `${step} : ${reason}`,
  implementation: () => "Implémentation",
  fix: () => "Correction",
  escalation: () => "Escalade",
  finalFix: () => "Corrections finales",
  answer: () => "Réponse",
  correctedAnswer: () => "Réponse corrigée",
  unusableAnswer: (reason) => `Réponse inexploitable après correction : ${reason}`,
  timedOut: (minutes) => `délai de ${minutes} min dépassé`,
  agentFailed: () => "l'agent s'est arrêté sur une erreur",
  repoConfigNotJson: (path) => `${path} n'est pas du JSON valide.`,
  repoConfigInvalid: (path, issues) => `${path} est invalide : ${issues}`,
  plannerNotChosen: () => "Choisis le modèle du planificateur : dans le formulaire, ou dans Réglages, Plugins, Orchestrateur.",
  notAProfileOrModel: (role, ref) => `${role} : « ${ref} » n'est ni un profil ni un modèle (fournisseur/modèle).`,
  providerUnavailable: (who, provider, reason) =>
    `${who} : le fournisseur ${provider} n'est pas disponible sur cet hôte${reason ? ` : ${reason}` : ""}.`,
  modelNotOffered: (who, provider, model) => `${who} : ${provider} ne propose pas le modèle ${model}.`,
  thinkingNotOffered: (who, level, model, levels) =>
    `${who} : le niveau de réflexion « ${level} » n'existe pas pour ${model}${levels.length > 0 ? ` (choix : ${levels.join(", ")})` : ""}.`,
  modeNotOffered: (who, provider, mode) => `${who} : ${provider} n'a pas de mode « ${mode} ».`,
  noReadOnlyMode: (who, provider) => `${who} : ${provider} n'a pas de mode lecture seule, ce profil ne peut ni planifier ni relire.`,
  cannotPlan: (provider) => `${provider} n'a pas de mode lecture seule : il ne peut ni planifier ni relire. Choisis un autre modèle.`,
  plannerNotFound: () => "L'agent planificateur est introuvable.",
  plannerWithoutWorkspace: () => "Le planificateur n'appartient à aucun espace de travail.",
  orchestrationOff: () => "L'orchestration n'est pas activée sur cet agent.",
  detachedHead: () => "L'orchestrateur a besoin d'une branche : le dépôt est en HEAD détaché.",
  missingIdentity: () => "L'orchestrateur commite chaque tâche : configure git user.name et user.email pour ce dépôt.",
  mergeConflict: (branch, files) => `Conflit de fusion avec ${branch} sur : ${files.join(", ")}`,
  mergeFailed: (branch, reason) => `La fusion de ${branch} a échoué : ${reason}`,
  reviewerChangedGitSetup: () =>
    "Le relecteur a modifié la configuration ou les hooks git du dépôt ; la tâche s'arrête pour que rien de non relu ne soit commité.",
  verificationChangedGitSetup: () =>
    "La commande de vérification a modifié la configuration ou les hooks git du dépôt ; la tâche s'arrête pour que rien de non relu ne soit commité.",
  implementerLeftBranch: (expected, actual) =>
    `L'implémenteur a fait passer le worktree de ${expected} à ${actual} ; la tâche s'arrête pour que rien de non relu ne soit fusionné.`,
  reviewerLeftBranch: (expected, actual) =>
    `Le relecteur a fait passer le worktree de ${expected} à ${actual} ; la tâche s'arrête pour que rien de non relu ne soit fusionné.`,
  verificationLeftBranch: (expected, actual) =>
    `La commande de vérification a fait passer le worktree de ${expected} à ${actual} ; la tâche s'arrête pour que rien de non relu ne soit fusionné.`,
  runStillActive: () => "Cette exécution est encore en cours.",
  nothingToRetry: () => "Cette exécution n'a pas de tâche inachevée à relancer.",
  conflictResolution: () => "Résolution des conflits",
  notShippable: () => "Seule une exécution terminée, dont toutes les tâches sont fusionnées, peut être livrée.",
  alreadyMerged: (base) => `Cette exécution est déjà fusionnée dans ${base}.`,
  checkoutMoved: (base, actual) => `Le checkout de l'exécution est sur ${actual} : repasse-le sur ${base} pour fusionner.`,
  checkoutDirty: (base) => `${base} a des changements non commités : commite-les ou mets-les de côté avant de fusionner.`,
  ghMissing: () => "Ouvrir une pull request demande le CLI GitHub (gh), installé et connecté.",
  noRemote: () => "Ce dépôt n'a pas de dépôt distant où pousser la branche d'intégration.",
  pullRequestFailed: (reason) => `La pull request n'a pas pu être ouverte : ${reason}`,
  pullRequestDecisions: () => "Décisions",
  pullRequestTasks: () => "Tâches",
  pullRequestAcceptance: () => "Critères d'acceptation",
  noteRepoTeam: (path) => `Équipe lue dans ${path}.`,
  implementerStopped: (reason) => `L'implémenteur n'a rien modifié et a dit : ${reason}`,
  noteBaseUnpushed: (base) => `${base} local a des commits que son dépôt distant n'a pas : une pull request les inclura.`,
  branchMoved: (branch) =>
    `${branch} a des commits faits après la fin de l'exécution, que personne n'a relus : livre-la à la main, ou relance l'exécution.`,
  noteBaseLagged: (base, upstream) => `${base} local était en retard sur ${upstream} : l'exécution part de ${upstream}.`,
  noteFetchFailed: (base, reason) =>
    `La branche que suit ${base} n'a pas pu être récupérée (${reason}) : l'exécution part de ${base} local.`,
  autoStartHeld: (busy) =>
    busy
      ? "Ce plan t'attend : un plan précédent de cette conversation est encore en cours (ou appelle manage_run avec action=\"cancel\")."
      : "Ce plan t'attend : le même plan a déjà tourné dans cette conversation.",
  commitRefused: (reason) => `Le travail relu n'a pas pu être commité, en général un hook de commit qui le refuse : ${reason}`,
  noteHookChanged: (title, files) =>
    `Un hook de commit du dépôt a modifié « ${title} » en la commitant (${files || "des fichiers"}) : ces changements n'ont pas été relus.`,
  autoStartOverBudget: () => "Ce plan t'attend : le run précédent de cette conversation a épuisé son budget de tokens.",
  autoStartJson: () => "Ce plan a été trouvé dans un bloc json de la réponse du planificateur, peut-être un brouillon : il t'attend.",
  autoStartFailed: (reason) => `Le plan n'a pas pu démarrer seul : ${reason} Lance-le depuis cette carte.`,
  deliveryFailed: (reason) => `La livraison automatique a échoué : ${reason} Livre l'exécution depuis cette carte.`,
  noteDirty: () =>
    "Les changements non commités de l'espace de travail ne sont pas inclus : l'exécution part du dernier commit.",
  planTitle: (request) => `Plan · ${request}`,
  integrationTitle: (request) => `Intégration · ${request}`,
  taskTitle: (title) => `Tâche · ${title}`,
  implementationTitle: (taskId) => `${taskId} · implémentation`,
  reviewTitle: (taskId, round) => `${taskId} · relecture ${round}`,
  reviewerTitle: () => "Relecteur",
  companionReviewFailed: (reason) => `La relecture n'a pas pu se faire (${reason}) : vérifie ces changements toi-même.`,
  planReviewTitle: () => "Revue du plan",
  escalationTitle: (taskId) => `${taskId} · escalade`,
  noteEscalated: (title) => `« ${title} » n'a pas passé la relecture après ses corrections : le modèle du planificateur l'a reprise.`,
  advisorTitle: () => "Conseiller",
  plannerBusy: () => "La conversation du planificateur est restée occupée trop longtemps pour prendre cette demande.",
  switchNotFound: () => "Conversation introuvable pour changer de façon de travailler : rouvre-la et réessaie.",
  advisorBusy: () => "Ton conseiller répond encore à une question précédente : redemande dans un instant, ou continue.",
  sidekickTitle: () => "Second",
  sidekickPoolTitle: (index: number) => `Second · #${index}`,
  sidekickWorktreeTitle: (slot: string) => `Worktree second · ${slot}`,
  sidekickSlotTitle: (slot: string) => `Second · ${slot}`,
  sidekickWorktreeApplied: () => "Les changements du worktree isolé ont été appliqués proprement sur ce checkout.",
  sidekickWorktreeConflict: (branch: string) =>
    `Les changements du worktree isolé entrent en conflit avec ce checkout ; ils sont conservés dans le dernier commit de la branche « ${branch} », posé sur un instantané de ton checkout : ne prends que ce commit (git diff ${branch}~1 ${branch}), ne fusionne jamais la branche.`,
  sidekickWorktreeSaved: (branch: string) =>
    `Des changements partiels du worktree isolé sont conservés dans le dernier commit de la branche « ${branch} » (checkout intact) ; ne prends que ce commit (git diff ${branch}~1 ${branch}).`,
  noSidekick: () => "Aucun second n'est choisi pour cette conversation : choisis-en un dans le dialogue Workflow, ou fais la tâche toi-même.",
  delegated: () => "Confié : ton second y travaille. Son rapport arrivera en message ; continue en attendant, sans toucher aux fichiers que tu lui as confiés.",
  delegatedTo: (model: string, slot: string | null, queued: boolean) => {
    const where = slot ? ` sur le créneau « ${slot} »` : "";
    const queue = queued ? " (en file derrière les créneaux actifs)" : "";
    return `Confié à ${model}${where}${queue}. Son rapport arrivera en message ; continue en attendant, sans toucher aux fichiers que tu lui as confiés.`;
  },
  delegateStillRunning: (slots: string[]) =>
    `Créneau(x) du second encore en cours après le délai d'attente : ${slots.join(", ")}. Ils continuent en arrière-plan et enverront leur rapport une fois terminés (ou rappelle wait_delegates).`,
  noActiveDelegates: () => "Aucun créneau actif ni rapport en attente.",
  delegatesCancelled: (slots: string[]) => `Créneau(x) du second annulé(s) et archivé(s) : ${slots.join(", ")}.`,
  noRunsForConversation: () => "Aucune exécution d'orchestration trouvée pour cette conversation.",
  runNotOwned: (runId: string) => `Exécution « ${runId} » introuvable pour cette conversation.`,
  runCancelledByPlanner: (runId: string) => `Exécution ${runId} annulée.`,
  runPausedByPlanner: (runId: string) => `File de tâches de l'exécution ${runId} mise en pause.`,
  runResumedByPlanner: (runId: string) => `File de tâches de l'exécution ${runId} reprise.`,
  runSteeredByPlanner: (runId: string) => `Consigne ajoutée à l'exécution ${runId}.`,
  runRetriedByPlanner: (runId: string) => `Tâches inachevées de l'exécution ${runId} relancées.`,
  runCleanedByPlanner: (runId: string, archived: number) =>
    `${archived} espace(s) de travail restants de l'exécution ${runId} rangé(s) (branches conservées).`,
  noRunToManage: (action) =>
    action === "cancel"
      ? "Aucune exécution active à annuler pour cette conversation."
      : action === "pause"
        ? "Aucune exécution en cours à mettre en pause pour cette conversation."
        : action === "resume"
          ? "Aucune exécution en pause à reprendre pour cette conversation."
          : action === "steer"
            ? "Aucune exécution active ou modifiable à guider pour cette conversation."
            : action === "retry"
              ? "Aucune exécution échouée, annulée ou interrompue à relancer pour cette conversation."
              : "Aucune exécution terminée avec des espaces à ranger pour cette conversation.",
  runNotRunning: () => "Seule une exécution en cours peut mettre en pause ou reprendre la file.",
  runCannotSteer: () => "Impossible d'ajouter une consigne à une exécution terminée ou remplacée.",
  steeringLimitReached: () => "Nombre maximal de consignes atteint pour cette exécution.",
  steerTaskNotFound: (taskId) => `La tâche « ${taskId} » est introuvable dans cette exécution.`,
  steerTaskNotEditable: (taskId) =>
    `La tâche « ${taskId} » est déjà en cours ou fusionnée et ne peut pas être modifiée directement ; envoie plutôt une consigne globale.`,
  steerInstructionRequired: () => "Une consigne de guidage est requise.",
  noteDispatchPaused: () =>
    "Lancement de nouvelles tâches mis en pause : les tâches en cours finissent et fusionnent, aucune nouvelle tâche ne démarre avant reprise.",
  noteDispatchResumed: () => "Lancement des tâches repris.",
  noteRunSteered: (preview) => `Consigne ajoutée en cours d'exécution : ${preview}`,
  noteTaskSteered: (title, preview) => `Tâche « ${title} » mise à jour : ${preview}`,
  noteReconciledMerged: (title) =>
    `Récupéré après rechargement : « ${title} » était déjà fusionnée dans la branche d'intégration.`,
  noteInterruptedResumable: (done, total) =>
    `Interrompue par un rechargement (${done}/${total} tâches déjà fusionnées). Clique sur Reprendre pour continuer sans refaire le travail terminé.`,
  noteTaskAdoptedRunning: (title) => `« ${title} » : l'agent encore au travail après le rechargement est repris tel quel, sans repartir de zéro.`,
  noteTaskAdoptedFinished: (title) => `« ${title} » : le travail fini pendant le rechargement est récupéré, il passe en relecture puis en fusion.`,
  noteAutoResumed: (count) =>
    count === 1
      ? "Reprise automatique après le rechargement, avec 1 tâche conservée."
      : `Reprise automatique après le rechargement, avec ${count} tâches conservées.`,
  noteFallback: (role: string, from: string, to: string) => `${role} : ${from} a atteint une limite de quota/débit, bascule vers ${to}.`,
  sidekickFallbackNote: (from: string, to: string) => `Note : ${from} a atteint une limite de quota/débit ; bascule vers ${to}.`,
  noteReviewsSkipped: (reason) => `La revue du plan et la relecture finale sont sautées : ${reason}.`,
  noReadOnlyCritic: () => "ni le fournisseur du relecteur ni celui du planificateur n'a de mode lecture seule, dont cette relecture a besoin",
  executorWithoutWorkspace: () => "Cette conversation n'appartient à aucun espace de travail : son conseiller ne peut pas démarrer.",
  noAdvisor: () => "Aucun conseiller n'est choisi pour cette conversation : choisis-en un dans le dialogue Workflow, ou continue seul.",
  noPlannerToAsk: () =>
    "Aucun planificateur ne peut répondre aux questions de cette exécution : décide toi-même, prudemment et dans les fichiers de ta tâche, et dis dans ton résumé ce que tu as supposé.",
  questionsExhausted: (max: number) =>
    `Tu as déjà posé ${max} questions au planificateur pour cette tâche : décide toi-même, prudemment, et dis dans ton résumé ce que tu as supposé.`,
  notAnImplementer: () => "Seul l'implémenteur d'une tâche en cours peut interroger le planificateur.",
  clarification: () => "Clarification",
  noteAskedPlanner: (task: string) => `La tâche ${task} a posé une question au planificateur et a continué avec sa réponse.`,
  finalReviewTitle: () => "Relecture finale",
  finalFixTitle: () => "Corrections finales",
  planNotRevised: () => "le planificateur n'a pas envoyé de plan corrigé",
  finalReviewNoBase: () => "cette exécution a commencé avant que la relecture finale existe",
  notePlanRevised: (count) => `Le plan a été corrigé après sa revue : ${count} tâche(s).`,
  notePlanReviewFailed: (reason) => `La revue du plan n'a pas abouti (${reason}) : l'exécution continue avec le plan tel quel.`,
  noteFinalRemaining: () =>
    "La relecture finale a encore des remarques bloquantes après un tour de correction : ses corrections restent non commitées dans la worktree d'intégration, et rien n'a été livré. Décide depuis cette carte.",
  noteFinalReviewFailed: (reason) => `La relecture finale n'a pas abouti (${reason}).`,
  integrationVerifyFixTitle: () => "Corrections vérification d'intégration",
  integrationVerifyFailed: (command) => `La vérification d'intégration post-fusion a échoué (${command}).`,
  noteIntegrationVerifyFailed: (reason) => `La vérification d'intégration post-fusion a échoué (${reason}).`,
  verificationFailed: (command, reason) => `La vérification « ${command} » a échoué : ${reason}`,
  scopeViolation: (files) => `La tâche a modifié des fichiers hors de son périmètre autorisé : ${files}.`,
  noteScopeWarning: (title, files, more) =>
    `« ${title} » a modifié des fichiers hors de son périmètre déclaré : ${files}${more > 0 ? ` et ${more} autres` : ""}. Le contrôle du périmètre ne fait qu'avertir : la tâche continue.`,
  noteCooldownSkipped: (role, from, to) =>
    `${role} ${from} est en pause après une limite de débit ; démarrage direct avec ${to}.`,
  sidekickCooldownNote: (from, to) => `${from} ignoré (pause limite de débit) ; ${to} utilisé.`,
  fixLoopOscillation: (round) =>
    `Boucle de correction arrêtée tôt : le worktree est revenu exactement à l'état du tour ${round} (oscillation).`,
  fixLoopStagnation: () =>
    "Boucle de correction arrêtée tôt : la même erreur bloquante s'est répétée sur deux tours consécutifs (stagnation).",
  noteCircuitBreakerEscalated: (title) =>
    `${title} : boucle de correction bloquée ; escalade anticipée vers le modèle du planificateur.`,
  taskBudgetExceeded: (used, limit) => `Budget de tokens de la tâche atteint (${used} / ${limit}).`,
  retryOverBudget: (used, limit) =>
    `Cette exécution a déjà utilisé ${used} tokens sur un budget de ${limit} : augmente « Budget max par exécution » dans les réglages pour la relancer.`,
  runBudgetExceeded: (used, limit) =>
    `Budget de tokens de l'exécution atteint (${used} / ${limit}) ; tâches restantes annulées.`,
  noteRunBudgetPaused: (used, limit) =>
    `Budget de tokens atteint (${used} / ${limit}) : aucune nouvelle tâche ne sera lancée ; les tâches terminées sont conservées.`,
};

export const SERVER_TEXT: Record<Locale, ServerText> = { en, fr };

/** A message for people, written in the language of whoever reads it: the caller's, or the run's. */
export type Message = (text: ServerText) => string;

/** An error people read. Its message is English; `messageIn` tells it in another language. */
export class UserError extends Error {
  constructor(readonly describe: Message) {
    super(describe(en));
  }
}

export function messageIn(locale: Locale, error: unknown): string {
  return error instanceof UserError ? error.describe(SERVER_TEXT[locale]) : errorMessage(error);
}

/** Runs work for someone, and tells them its error in their language. */
export async function inLocale<T>(locale: Locale, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new Error(messageIn(locale, error));
  }
}
