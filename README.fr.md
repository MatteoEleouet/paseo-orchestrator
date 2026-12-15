# Orchestrateur pour Paseo

[English](README.md) · [![CI](https://github.com/MatteoEleouet/paseo-orchestrator/actions/workflows/ci.yml/badge.svg)](https://github.com/MatteoEleouet/paseo-orchestrator/actions/workflows/ci.yml)

Un plugin [Paseo](https://paseo.sh) qui transforme une demande en changement relu : un **planificateur** conçoit le plan, des **implémenteurs** codent ses tâches en parallèle, chacun dans son propre worktree git, et un **nouveau relecteur** vérifie chaque tâche avant qu'elle soit fusionnée dans une branche d'intégration.

Chaque rôle prend le modèle que tu choisis, avec son niveau de réflexion : Claude Opus ou Sonnet, Gemini, Codex, n'importe quel modèle OpenCode, Mistral Vibe… L'orchestration est du code qui tourne dans le daemon Paseo, pas un modèle à qui l'on demande de suivre des étapes : le plan est validé, les tâches partent selon leurs dépendances, la relecture et la fusion sont imposées.

![Le dialogue Workflow : chaque étape dans l'ordre, avec le modèle, l'effort et le mode de son rôle, et ses options](assets/workflow-dialog.fr.png)

## Ce que le plugin ajoute

- **Trois façons de travailler.** **Planifier et déléguer** (le défaut) : le modèle du composeur écrit un plan, une équipe le code en parallèle dans des worktrees, chaque tâche est relue par un relecteur dédié avant d'être fusionnée ; le planificateur apprend quand une exécution se termine, échoue ou est interrompue, et suit ou pilote ses exécutions avec `run_status` et `manage_run` (arrêter, mettre en pause, reprendre, guider, relancer, ranger). **Exécutant + conseiller**, comme Anthropic : le modèle du composeur fait la demande lui-même et consulte un conseiller plus fort avant les choix difficiles ; sans conseiller choisi, c'est le planificateur des réglages qui conseille. **Chef + second**, comme Devin Fusion : le modèle du composeur dirige et confie des tâches à des seconds moins chers avec `delegate` : `wait: true` pour une étape dont le rapport revient dans le même tour, ou des `slot` en parallèle, chacun responsable de ses `files` ou travaillant dans un worktree temporaire à lui (`worktree: true`), rassemblés en un seul rapport par `wait_delegates` et arrêtés par `cancel_delegate`. Chaque rapport inclut `git diff --stat` et le diff, fichier par fichier dans la limite d'un budget, et signale ce qu'un créneau a modifié hors de ses fichiers. Ces deux façons peuvent ajouter un relecteur en lecture seule. Une conversation commencée peut changer de façon de travailler, après un avertissement : elle est rechargée, et le fournisseur la relit sans son cache.
- **Chaînes de secours sur limite de quota.** Chaque rôle peut prendre une liste ordonnée de modèles de secours : dans le dialogue Workflow pour une conversation, sous **Modèles de secours (si quota atteint)** dans les réglages (la liste du planificateur sert aussi au conseiller), ou sous `fallbacks` dans `.agents/orchestrator.json`. Aucun n'est fixé à ta place. Quand un modèle atteint une limite de quota ou de débit, le suivant prend le relais ; le modèle limité reste au repos le temps d'une attente partagée par toutes les tâches, relectures et créneaux de seconds (le délai donné par le fournisseur quand il en donne un), puis le travail lui revient. Le dialogue prévient quand un rôle tourne sur le modèle du planificateur ou du chef, et consomme donc son quota.
- **Tes consignes pour chaque rôle.** Planificateur, implémenteur, relecteur, chef, second, exécutant et conseiller prennent chacun quelques lignes de toi, comme les règles d'un skill : dans le dialogue pour une conversation, dans les réglages pour toutes, ou dans le `.agents/orchestrator.json` d'un dépôt, sous `instructions`, partagé avec tous ceux qui y travaillent.
- **Orchestrer depuis le composeur.** Active **Orchestrer** à côté du choix de modèle : le modèle et la réflexion choisis dirigent, ou planifient en lecture seule. **Workflow** ouvre les étapes dans l'ordre, dans un dialogue large : plan, implémentation, relecture. Chaque rôle a un menu de tous les modèles enregistrés dans Paseo, avec recherche, les modèles OpenRouter d'OpenCode sous leur propre puce **OpenRouter** et un filtre **Gratuit**, un curseur d'effort et son mode ; chaque étape a ses options (lancer sans validation, contrôles, tours de correction, nouveau relecteur à chaque tour, relecture finale), les moins courantes rangées sous **Options avancées**. Le nombre de tâches en même temps est décidé par le planificateur dans son plan, selon ce qui est vraiment indépendant ; les réglages peuvent le plafonner. La livraison, les budgets de tokens et les autres options de toute l'exécution sont dans les réglages, et une exécution terminée propose sa pull request ou sa fusion sur sa carte. Le bouton porte le nom du workflow, suivi de « (modifié) » dès que tu le changes ; le dialogue résume les étapes d'un coup d'œil, par exemple `Plan → Code → Relecture → PR`, et la carte de l'exécution montre le modèle et les options de chaque étape. Un réglage s'enregistre sous un nom et se rechoisit d'un geste. Sur téléphone, le menu supplémentaire du composeur a un sélecteur pour chaque rôle de la façon de travailler : implémenteur et relecteur, le second ou le conseiller, et le relecteur une fois activé.
- **Des plans qui démarrent seuls.** Le planificateur peut d'abord poser des questions, puis propose un plan affiché dans une carte, qui démarre aussitôt ; désactive **Lancer sans attendre mon accord** pour appuyer toi-même sur **Lancer l'implémentation**. Répondre au planificateur produit un nouveau plan qui remplace celui en attente. Avec **Confier une tâche bloquée au modèle du planificateur** (désactivé par défaut), une tâche encore bloquée après ses corrections est reprise une fois par le modèle du planificateur au lieu d'échouer.
- **Les implémenteurs demandent, le planificateur répond.** Un implémenteur qui doute de sa tâche interroge le planificateur avec `ask_planner` (ou une ligne `BLOCKED:`), dans la conversation du planificateur où tu la vois, et continue avec la réponse. Une tâche qui échoue pendant que d'autres tournent est signalée au planificateur aussitôt.
- **Tâches en parallèle, relecture dédiée.** Les tâches prêtes tournent en même temps, chacune dans son worktree, autant que le demande le `parallelism` du plan ; une tâche apprend ce qu'ont changé les tâches dont elle dépend. Chaque tâche finie passe chez son propre relecteur, qui ne voit que le diff et la tâche ; les constats bloquants repartent chez l'implémenteur, pour un nombre limité de tours, et des tours qui tournent en rond s'arrêtent tôt.
- **Des contrôles qui ne coûtent pas de relecture.** **Lancer la vérification de chaque tâche avant la relecture** (désactivé par défaut) lance d'abord dans son worktree la vérification que le plan prévoit pour la tâche : un échec repart directement en correction. **Contrôler les fichiers modifiés** les compare à ceux que le plan prévoit et à ceux qu'il exclut : **Avertir le relecteur** par défaut, ou **Bloquer et corriger**, ou **Désactivé**. Une **Commande de vérification après la fusion**, comme `npm run typecheck && npm test`, est lancée sur la branche d'intégration une fois toutes les tâches fusionnées : un échec a droit à une correction, sinon rien n'est livré.
- **Budgets de tokens.** Un budget par tâche arrête proprement une tâche à son plafond ; un budget par exécution n'engage plus de nouvelles tâches et garde le travail fusionné. Les deux sont illimités par défaut.
- **Guider une exécution en cours.** **Ne plus lancer de tâche** laisse finir les tâches en cours et n'en démarre plus jusqu'à ce que tu reprennes. **Guider l'exécution**, dans la vue de l'exécution, ajoute une consigne que suivent toutes les tâches à venir. Le planificateur peut faire les deux avec `manage_run`.
- **Relancer et livrer.** Une exécution arrêtée relance ses tâches inachevées d'un geste. Une exécution terminée ouvre une pull request ou fusionne dans la branche d'où elle est partie, depuis sa carte.
- **Résiste à un rechargement.** Un rechargement du plugin ou un redémarrage du daemon ne jette plus le travail : l'exécution reprend les agents encore en cours, récupère ceux qui ont fini entre-temps et repart d'elle-même. Sinon, l'exécution interrompue propose **Reprendre l'exécution**, en gardant ses tâches fusionnées.
- **Suivi en direct.** Une carte dans la conversation du planificateur, un panneau Orchestrateur avec l'historique du dépôt, et une entrée de barre latérale dont le badge compte les exécutions qui t'attendent. Les agents de l'équipe apparaissent dans la barre latérale pendant qu'ils travaillent (**Ne pas ouvrir les agents de l'équipe dans les onglets ni dans la barre latérale** les cache), et le panneau Équipe, à côté du planificateur, permet de lire chacun en direct et après le run.
- **L'équipe à trois niveaux.** Une équipe par défaut dans les réglages du plugin, une équipe commitée dans le dépôt (`.agents/orchestrator.json`), et une équipe choisie pour une exécution. Les réglages fixent la façon de travailler par défaut et rangent leurs options en sections : Façon de travailler, Relecture, Livraison, Limites, Affichage.
- **Français et anglais.** L'interface suit la langue de Paseo. Les consignes aux agents sont en anglais ; ils écrivent dans la langue de ta demande.

## Prérequis

- Paseo 0.18.1 ou plus, plugins activés (Réglages → Plugins).
- Un dépôt git sur une branche, avec `user.name` et `user.email` configurés : l'orchestrateur commite chaque tâche relue.
- Au moins un fournisseur avec un mode lecture seule (plan) pour le planificateur : Claude, Antigravity et OpenCode en ont un. Codex n'en a pas : il peut implémenter et relire, pas planifier.

## Installer

```sh
paseo plugin add git:MatteoEleouet/paseo-orchestrator
```

Ou colle `git:MatteoEleouet/paseo-orchestrator` dans **Réglages → Plugins → Source du plugin**. Ajoute `--ref v0.5.1` pour figer une version ; `paseo plugin update orchestrator` passe à la dernière. Le plugin n'a aucune dépendance à installer : Paseo fournit React, React Native, react-query et zod.

Première fois ? Suis le [guide de démarrage](docs/getting-started.fr.md).

## Déroulé d'une exécution

1. **Plan.** Le planificateur, en lecture seule, rend un plan : objectif, décisions, tâches (fichiers, consignes, commande de vérification, dépendances) et critères d'acceptation. Depuis le composeur, il le remet avec l'outil `propose_plan`, validé par Paseo ; sinon en bloc JSON. Un plan illisible ou circulaire lui est renvoyé une fois pour correction.
2. **Branche d'intégration.** `orchestrator/<demande>-<id>` part de la branche courante, dans son propre worktree.
3. **Tâches en parallèle.** Chaque tâche prête tourne dans un worktree branché sur l'intégration, et apprend quels fichiers les tâches dont elle dépend ont modifiés, et pourquoi. Une tâche dont une dépendance échoue est bloquée.
4. **Relecture.** Quand ces contrôles sont activés, la vérification de la tâche est lancée d'abord et les fichiers qu'elle a modifiés sont comparés à ceux du plan. L'orchestrateur calcule ensuite lui-même le diff et le donne au relecteur de la tâche, qui rend un verdict JSON.
5. **Corrections.** Les constats bloquants repartent chez le même implémenteur, au plus N tours. Après chaque tour, le relecteur de la tâche continue : il ne voit que ce qui a changé depuis son verdict et vérifie d'abord ses constats. **Un nouveau relecteur à chaque tour**, dans les réglages, en démarre un nouveau à la place, à qui l'on dit ce que la relecture précédente demandait.
6. **Fusion.** Une tâche validée est commitée dans sa branche puis fusionnée, une à la fois, dans l'intégration. Quand une tâche fusionnée avant elle a modifié les mêmes lignes, la tâche est rejouée sur la dernière version de l'intégration : son implémenteur résout le conflit et le relecteur revérifie tout le changement. Après deux rejeux, la tâche échoue.
7. **Vérification d'intégration.** Une fois toutes les tâches fusionnées, la commande de vérification après la fusion, si elle est réglée, est lancée sur la branche d'intégration ; un échec a droit à une correction, sinon l'exécution ne livre rien.

Les prompts commencent par ce que toutes les tâches d'une exécution partagent (règles, format de réponse, plan) et finissent par la partie propre à la tâche, et les agents continuent plutôt que de repartir de zéro : les fournisseurs servent ainsi l'essentiel de chaque prompt depuis leur cache. La vue d'une exécution affiche, par rôle, les tokens envoyés et la part servie par le cache, pour les fournisseurs dont on connaît le comptage (Claude, Codex, OpenCode, Mistral Vibe, Antigravity).

Une fois l'exécution terminée, sa carte et le panneau proposent :

![La carte d'une exécution terminée, avec ses actions pull request et fusion](assets/run-actions.fr.png)

- **Ouvrir une pull request** : pousse la branche d'intégration vers le dépôt distant que suit ta branche (origin sinon) et ouvre une pull request vers elle avec le CLI GitHub (`gh`, installé et connecté).
- **Fusionner dans `<branche>`** : fusionne la branche d'intégration dans la branche d'où l'exécution est partie, dans ton checkout. Celui-ci doit être encore sur cette branche, sans changement non commité sur des fichiers suivis.

Une exécution en échec ou annulée propose **Relancer les tâches inachevées**, une exécution interrompue **Reprendre l'exécution** : les tâches fusionnées restent, les autres repartent de l'intégration sur de nouvelles branches, et chaque implémenteur apprend pourquoi la tentative précédente a échoué. Une exécution lancée depuis le composeur repart avec l'équipe que le composeur contient maintenant : tu peux d'abord remplacer un modèle qui a échoué.

**Ranger les espaces de travail** archive les worktrees laissés par une exécution finie ; les branches restent.

## Rôles, modèles et modes

- Un rôle prend n'importe quel modèle enregistré dans Paseo, écrit `fournisseur/modèle` comme dans Paseo (`claude/claude-opus-5-5`, `opencode/opencode/hy4-flash-free`), ou un profil nommé des réglages.
- Le planificateur tourne toujours dans le mode lecture seule de son fournisseur : il travaille dans ton dépôt, pas dans un worktree. Dans le composeur, le choix de mode est le sien : c'est pour ça qu'il reste sur Plan. Il ne lance pas d'agents lui-même : l'équipe choisie part quand tu valides le plan, et un agent que le planificateur lancerait de lui-même est arrêté aussitôt.
- Le plugin ne choisit aucun modèle à ta place. Une installation neuve n'a aucun profil : le planificateur est le modèle choisi dans le composeur, l'implémenteur et le relecteur prennent celui du planificateur tant que tu n'en choisis pas un autre (le panneau Orchestrateur, hors du composeur, demande un planificateur).
- Une exécution tourne sans toi : l'implémenteur et le relecteur des tâches prennent par défaut le mode de leur fournisseur qui demande le moins (Claude bypass, Codex et Antigravity full access, Mistral Vibe auto-approve, OpenCode build), gardé quand tu changes de modèle. Le menu des modes ne propose que des modes qui agissent sans demander : un mode qui s'arrête pour une permission bloquerait l'exécution.
- N'importe quel fournisseur peut relire une tâche, et le relecteur des tâches peut lancer des commandes, les tests par exemple : ce qu'il modifie, indexe ou commite dans le worktree de la tâche est annulé avant le commit, et un relecteur qui change de branche ou modifie la configuration ou les hooks git arrête la tâche. Pour le garder en lecture seule, donne-lui un mode lecture seule par un profil ou par `modes.reviewer` dans l'équipe du dépôt. La relecture du plan et la relecture finale tournent toujours en lecture seule, sur le modèle du planificateur quand le fournisseur du relecteur n'en a pas.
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
  "scopeEnforcement": "block",
  "timeoutMinutes": { "review": 10 }
}
```

Un mode est l'un des modes du fournisseur du rôle, ou `@full` pour l'accès complet, quel que soit le fournisseur du rôle. Un dépôt peut activer les relectures et le contrôle des fichiers ou les durcir, jamais les assouplir. Lancer un plan sans validation, livrer seul, les commandes de vérification, les budgets de tokens et le masquage des agents de l'équipe se règlent uniquement dans les réglages ou le dialogue Workflow, jamais par un dépôt : un dépôt que tu clones ne peut pas faire pousser ni fusionner une exécution, activer des commandes de vérification ni lever tes budgets.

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
