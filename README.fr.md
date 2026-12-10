# Orchestrateur pour Paseo

[English](README.md) · [![CI](https://github.com/MatteoEleouet/paseo-orchestrator/actions/workflows/ci.yml/badge.svg)](https://github.com/MatteoEleouet/paseo-orchestrator/actions/workflows/ci.yml)

Un plugin [Paseo](https://paseo.sh) qui transforme une demande en changement relu : un **planificateur** conçoit le plan, des **implémenteurs** codent ses tâches en parallèle, chacun dans son propre worktree git, et un **relecteur neuf** vérifie chaque tâche avant qu'elle soit fusionnée dans une branche d'intégration.

Chaque rôle prend le modèle que tu choisis, avec son niveau de réflexion : Claude Opus ou Sonnet, Gemini, Codex, n'importe quel modèle OpenCode, Mistral Vibe… L'orchestration est du code qui tourne dans le daemon Paseo, pas un modèle à qui l'on demande de suivre des étapes : le plan est validé, les tâches partent selon leurs dépendances, la relecture et la fusion sont imposées.

![Le dialogue Workflow : chaque étape dans l'ordre, avec le modèle, l'effort et le mode de son rôle, et ses options](assets/workflow-dialog.fr.png)

## Ce que le plugin ajoute

- **Trois façons de travailler.** **Planifier et déléguer** (le défaut) : le modèle du composer écrit un plan, une équipe le code en parallèle dans des worktrees, chaque tâche est relue par un relecteur dédié avant d'être fusionnée ; le planificateur reçoit automatiquement les bilans de fin/échec/interruption et dispose de `run_status` et `manage_run` pour piloter l'exécution. **Exécutant + conseiller**, comme Anthropic : le modèle du composer fait la demande lui-même et consulte un conseiller plus fort avant les choix difficiles. **Chef + second**, comme Devin Fusion : le modèle du composer dirige et confie des tâches en parallèle à des seconds moins chers (`delegate` avec `wait: true` synchrone ou lancement parallèle par `slot` + `files` regroupé via `wait_delegates` et `cancel_delegate`, chaque rapport incluant automatiquement `git diff --stat` et le diff compact). Ces deux façons peuvent ajouter un relecteur en lecture seule. Une conversation commencée peut changer de façon de travailler, après un avertissement : elle est rechargée, et le fournisseur la relit sans son cache.
- **Chaînes de secours sur limite de quota.** Règle une liste ordonnée `fallbacks` par rôle (`implementer`, `reviewer`, `planner`) dans les réglages ou `.agents/orchestrator.json` : quand un fournisseur atteint sa limite de quota ou de débit, l'orchestrateur bascule automatiquement sur le modèle de secours suivant sans entamer le quota de ton modèle fort.
- **Tes consignes pour chaque rôle.** Planificateur, implémenteur, relecteur, chef, second, exécutant et conseiller prennent chacun quelques lignes de toi, comme les règles d'un skill : dans le dialogue pour une conversation, dans les réglages pour toutes, ou dans le `.agents/orchestrator.json` d'un dépôt, sous `instructions`, partagé avec tous ceux qui y travaillent.
- **Orchestrer depuis le composer.** Active **Orchestrer** à côté du choix de modèle : le modèle et la réflexion choisis dirigent, ou planifient en lecture seule. **Workflow** ouvre les étapes dans l'ordre, dans un dialogue large : plan, implémentation, relecture, livraison. Chaque rôle a un menu de tous les modèles enregistrés dans Paseo, avec recherche, un curseur d'effort et son mode ; chaque étape a ses options (lancer sans validation, tâches en même temps, tours de correction, relecteur neuf à chaque tour, que faire une fois toutes les tâches fusionnées). Le bouton résume le workflow d'un coup d'œil, par exemple `Plan → Code → Relecture → PR`, et la carte de l'exécution montre le modèle et les options de chaque étape. Un réglage s'enregistre sous un nom et se rechoisit d'un geste.
- **Des plans qui démarrent seuls.** Le planificateur peut d'abord poser des questions, puis propose un plan affiché dans une carte, qui démarre aussitôt ; désactive **Lancer sans attendre mon accord** pour appuyer toi-même sur **Lancer l'implémentation**. Répondre au planificateur produit un nouveau plan qui remplace celui en attente. Une tâche encore bloquée après ses corrections passe au modèle du planificateur.
- **Tâches en parallèle, relecture neuve.** Les tâches prêtes tournent en même temps, chacune dans son worktree. Chaque tâche finie passe chez un nouveau relecteur en lecture seule qui ne voit que le diff et la tâche ; les constats bloquants repartent chez l'implémenteur, pour un nombre limité de tours.
- **Relancer et livrer.** Une exécution arrêtée relance ses tâches inachevées d'un geste. Une exécution terminée ouvre une pull request ou fusionne dans la branche d'où elle est partie, depuis sa carte.
- **Suivi en direct.** Une carte dans la conversation du planificateur, un panneau Orchestrateur avec l'historique du dépôt, et une entrée de barre latérale dont le badge compte les exécutions qui t'attendent.
- **L'équipe à trois niveaux.** Une équipe par défaut dans les réglages du plugin, une équipe commitée dans le dépôt (`.agents/orchestrator.json`), et une équipe choisie pour une exécution.
- **Français et anglais.** L'interface suit la langue de Paseo. Les consignes aux agents sont en anglais ; ils écrivent dans la langue de ta demande.

## Prérequis

- Paseo 0.18.1 ou plus, plugins activés (Réglages → Plugins).
- Un dépôt git sur une branche, avec `user.name` et `user.email` configurés : l'orchestrateur commite chaque tâche relue.
- Au moins un fournisseur avec un mode lecture seule (plan) pour le planificateur : Claude, Antigravity et OpenCode en ont un. Codex n'en a pas : il peut implémenter et relire, pas planifier.

## Installer

```sh
paseo plugin add git:MatteoEleouet/paseo-orchestrator
```

Ou colle `git:MatteoEleouet/paseo-orchestrator` dans **Réglages → Plugins → Source du plugin**. Ajoute `--ref v0.1.0` pour figer une version ; `paseo plugin update orchestrator` passe à la dernière. Le plugin n'a aucune dépendance à installer : Paseo fournit React, React Native, react-query et zod.

Première fois ? Suis le [guide de démarrage](docs/getting-started.fr.md).

## Déroulé d'une exécution

1. **Plan.** Le planificateur, en lecture seule, rend un plan : objectif, décisions, tâches (fichiers, consignes, commande de vérification, dépendances) et critères d'acceptation. Depuis le composer, il le remet avec l'outil `propose_plan`, validé par Paseo ; sinon en bloc JSON. Un plan illisible ou circulaire lui est renvoyé une fois pour correction.
2. **Branche d'intégration.** `orchestrator/<demande>-<id>` part de la branche courante, dans son propre worktree.
3. **Tâches en parallèle.** Chaque tâche prête tourne dans un worktree branché sur l'intégration. Une tâche dont une dépendance échoue est bloquée.
4. **Relecture.** L'orchestrateur calcule lui-même le diff et le donne à un relecteur neuf, en lecture seule, qui rend un verdict JSON.
5. **Corrections.** Les constats bloquants repartent chez le même implémenteur, au plus N tours. Après chaque tour, le relecteur de la tâche continue : il ne voit que ce qui a changé depuis son verdict et vérifie d'abord ses constats. **Un relecteur neuf à chaque tour**, dans les réglages, en démarre un nouveau à la place, à qui l'on dit ce que la relecture précédente demandait.
6. **Fusion.** Une tâche validée est commitée dans sa branche puis fusionnée, une à la fois, dans l'intégration. Quand une tâche fusionnée avant elle a modifié les mêmes lignes, la tâche est rejouée sur la dernière version de l'intégration : son implémenteur résout le conflit et le relecteur revérifie tout le changement. Après deux rejeux, la tâche échoue.

Les prompts commencent par ce que toutes les tâches d'une exécution partagent (règles, format de réponse, plan) et finissent par la partie propre à la tâche, et les agents continuent plutôt que de repartir de zéro : les fournisseurs servent ainsi l'essentiel de chaque prompt depuis leur cache. La vue d'une exécution affiche, par rôle, les tokens envoyés et la part servie par le cache, pour les fournisseurs dont on connaît le comptage (Claude, Codex, OpenCode, Mistral Vibe, Antigravity).

Une fois l'exécution terminée, sa carte et le panneau proposent :

![La carte d'une exécution terminée, avec ses actions pull request et fusion](assets/run-actions.fr.png)

- **Ouvrir une pull request** : pousse la branche d'intégration vers le dépôt distant que suit ta branche (origin sinon) et ouvre une pull request vers elle avec le CLI GitHub (`gh`, installé et connecté).
- **Fusionner dans `<branche>`** : fusionne la branche d'intégration dans la branche d'où l'exécution est partie, dans ton checkout. Celui-ci doit être encore sur cette branche, sans changement non commité sur des fichiers suivis.

Une exécution en échec, interrompue ou annulée propose **Relancer les tâches inachevées** : les tâches fusionnées restent, les autres repartent de l'intégration sur de nouvelles branches, et chaque implémenteur apprend pourquoi la tentative précédente a échoué. Une exécution lancée depuis le composer repart avec l'équipe que le composer contient maintenant : tu peux d'abord remplacer un modèle qui a échoué.

**Ranger les espaces de travail** archive les worktrees laissés par une exécution finie ; les branches restent.

## Rôles, modèles et modes

- Un rôle prend n'importe quel modèle enregistré dans Paseo, écrit `fournisseur/modèle` comme dans Paseo (`claude/claude-opus-5-5`, `opencode/opencode/hy4-flash-free`), ou un profil nommé des réglages.
- Le planificateur tourne toujours dans le mode lecture seule de son fournisseur : il travaille dans ton dépôt, pas dans un worktree. Dans le composer, le choix de mode est le sien : c'est pour ça qu'il reste sur Plan. Il ne lance pas d'agents lui-même : l'équipe choisie part quand tu valides le plan, et un agent que le planificateur lancerait de lui-même est arrêté aussitôt.
- Le plugin ne choisit aucun modèle à ta place. Une installation neuve n'a aucun profil : le planificateur est le modèle choisi dans le composer, l'implémenteur et le relecteur prennent celui du planificateur tant que tu n'en choisis pas un autre (le panneau Orchestrateur, hors du composer, demande un planificateur).
- Une exécution tourne sans toi : l'implémenteur prend par défaut le mode de son fournisseur qui demande le moins (Claude bypass, Codex et Antigravity full access, Mistral Vibe auto-approve, OpenCode build), gardé quand tu changes de modèle. Le menu des modes ne propose que des modes qui agissent sans demander : un mode qui s'arrête pour une permission bloquerait l'exécution.
- Le relecteur est en lecture seule par défaut, et n'importe quel fournisseur peut relire : sans mode lecture seule, il tourne dans le mode qu'il a. Tu peux lui donner un mode qui lance des commandes, accès complet compris, par exemple pour qu'il passe les tests : ce qu'il modifie, indexe ou commite dans le worktree de la tâche est annulé avant le commit, et un relecteur qui change de branche ou modifie la configuration ou les hooks git arrête la tâche.
- L'accès complet n'est pas un bac à sable : un implémenteur ou un relecteur en accès complet peut faire tout ce que tu peux faire sur cette machine. Les garanties ci-dessus limitent la fusion au travail relu ; elles ne confinent pas l'agent.
- Avant de démarrer, chaque rôle est vérifié : fournisseur disponible, modèle proposé, niveau de réflexion et mode existants pour ce modèle, mode lecture seule pour le planificateur, identité git configurée.

## Équipe du dépôt

Un dépôt peut commiter sa propre équipe dans `.agents/orchestrator.json`. Elle passe devant les réglages du plugin ; un profil du même id remplace celui des réglages. Elle peut fixer le mode de l'implémenteur et du relecteur, accès complet compris : dans un dépôt que tu as cloné, lis-la avant une exécution ; les notes de l'exécution indiquent quand une équipe du dépôt a servi.

```json
{
  "profiles": [{ "id": "local", "label": "Modèle local", "provider": "opencode", "model": "lmstudio/qwen3.8-27b" }],
  "roles": { "implementer": "local", "reviewer": "claude/claude-sonnet-5-5" },
  "fallbacks": { "implementer": ["opencode/opencode/deepseek-v4.1-flash-free"] },
  "thinking": { "reviewer": "high" },
  "modes": { "implementer": "@full", "reviewer": "auto" },
  "parallel": 2,
  "fixRounds": 1,
  "freshReviewer": false,
  "timeoutMinutes": { "review": 10 }
}
```

Un mode est l'un des modes du fournisseur du rôle, ou `@full` pour l'accès complet, quel que soit le fournisseur du rôle. Lancer un plan sans validation et livrer seul se règlent uniquement dans les réglages ou le dialogue Workflow, jamais par un dépôt : un dépôt que tu clones ne peut pas faire pousser ni fusionner une exécution.

## Données

- L'historique des exécutions est dans `<dossier git commun>/orchestrator/runs/` ; rien n'est écrit dans un worktree.
- Ta demande, le code lu par les agents et les diffs partent chez les fournisseurs des rôles choisis, et consomment leur quota.
- Les commits de tâche et de fusion utilisent ton identité git.

## Développer

```sh
npm install
npm run typecheck
npm test
paseo plugin install /chemin/absolu/vers/paseo-orchestrator
paseo plugin reload orchestrator
```

`client/` tourne dans l'application Paseo (bureau, web, mobile), `server/` dans un sous-processus du daemon, `shared/` contient les contrats et valeurs communs aux deux. Voir [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)
