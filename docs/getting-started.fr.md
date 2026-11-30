# Guide de démarrage

[English](getting-started.md)

Ce guide va de l'installation du plugin à la fusion de ton premier changement orchestré, en une dizaine de minutes.

## 1. Installer le plugin

Il faut Paseo 0.18.1 ou plus, avec les plugins activés (**Réglages → Plugins**).

```sh
paseo plugin add git:MatteoEleouet/paseo-orchestrator
```

Paseo te demande de faire confiance au plugin : son code serveur tourne sur ta machine, comme tout plugin Paseo. Une fois installé, une entrée **Orchestrateur** apparaît dans la barre latérale et dans **Réglages → Plugins**.

## 2. Vérifier tes fournisseurs

Ouvre **Réglages → Fournisseurs** dans Paseo. Il faut au moins un fournisseur avec un mode lecture seule, pour le planificateur et le relecteur :

| Fournisseur | Planifier ou relire | Implémenter |
|---|---|---|
| Claude | oui (mode plan) | oui |
| Antigravity | oui (mode plan) | oui |
| OpenCode | oui (mode plan) | oui |
| Codex | pas de mode lecture seule | oui |

Tous les modèles que ces fournisseurs proposent apparaissent dans les menus du plugin. Rien d'autre à configurer.

## 3. Préparer le dépôt

L'orchestrateur travaille sur un dépôt git sur une branche, et commite chaque tâche relue :

```sh
git config user.name "Ton Nom"
git config user.email "toi@example.com"
```

Les changements non commités ne sont pas inclus : une exécution part du dernier commit, et sa carte le signale.

## 4. Lancer ta première demande depuis le composer

1. Ouvre un espace de travail sur le dépôt et commence un nouvel agent.
2. Dans le composer, choisis le **modèle** et la **réflexion** qui planifieront, par exemple Claude Opus en réflexion haute.
3. Active **Orchestrer** (l'icône de flux à côté des sélecteurs). Le mode passe sur Plan et y reste : le planificateur ne modifie jamais de fichier.
4. Facultatif : appuie sur **Workflow** pour régler les étapes : l'implémenteur et le relecteur, et les options de chaque étape. Chaque rôle a un menu de modèles (recherche, ou filtre par fournisseur), un curseur d'effort, et pour l'implémenteur et le relecteur leur mode : **Accès complet** suit le modèle et reste quand tu en changes. Laisse un rôle sur **Équipe par défaut** et une option sur son défaut pour utiliser tes réglages. **Lancer sans attendre mon accord** démarre le plan dès qu'il est proposé ; **Livraison** peut ouvrir la pull request ou fusionner seule une fois toutes les tâches fusionnées.
5. Écris ta demande et envoie-la normalement.

Le planificateur peut d'abord te poser des questions. Il propose ensuite un plan, affiché dans une carte sous sa réponse, avec l'équipe qui va l'exécuter.

## 5. Valider et suivre l'exécution

- **Lancer l'implémentation** démarre le plan. Pour le changer, réponds au planificateur : son nouveau plan remplace celui en attente.
- La carte se met à jour en direct : chaque tâche passe par implémentation, relecture, correction et fusion, et par la résolution des conflits quand une tâche fusionnée avant elle a modifié les mêmes lignes. Les implémenteurs et les relecteurs apparaissent comme sous-agents du planificateur ; ouvre-en un pour le voir travailler.
- Une tâche qui attend une permission l'affiche sur la carte : réponds dans Paseo et l'exécution reprend.
- À la fin, la carte donne la branche d'intégration, `orchestrator/<demande>-<id>`, et propose **Ouvrir une pull request** (il faut le CLI GitHub, `gh`) et **Fusionner dans `<branche>`**, la branche d'où tu es parti. Tu peux aussi la relire et la fusionner à la main comme n'importe quelle branche.
- Si une tâche échoue, **Relancer les tâches inachevées** relance celles qui n'ont pas été fusionnées, chacune en sachant pourquoi elle a échoué. Depuis le composer, change d'abord l'implémenteur ou le relecteur dans **Workflow** si le modèle était en cause.

Le panneau **Orchestrateur** de l'espace de travail garde l'historique du dépôt. De là, **Ranger les espaces de travail** archive les worktrees laissés par une exécution finie ; les branches restent.

## 6. Autres façons de lancer une exécution

- **Commandes** dans n'importe quel composer : `/orchestrate <demande>` fait tout le cycle, `/orchestrate-plan <demande>` s'arrête au plan, que tu valides.
- **Le panneau Orchestrateur** : écris la demande, choisis l'équipe pour cette exécution seulement, et appuie sur **Lancer**.

## 7. Fixer ton équipe par défaut

**Réglages → Plugins → Orchestrateur** contient l'équipe de départ de chaque exécution : le modèle et l'effort de chaque rôle, et le mode de l'implémenteur et du relecteur. On y règle aussi le nombre de tâches en parallèle, les tours de correction, un relecteur neuf à chaque tour ou non, et les délais.

Un dépôt peut commiter sa propre équipe dans `.agents/orchestrator.json` ; elle passe devant les réglages. Le format est dans le [README](../README.fr.md#équipe-du-dépôt).

## En cas de problème

| Message | Que faire |
|---|---|
| « … n'a pas de mode lecture seule » | Prends un modèle de Claude, Antigravity ou OpenCode pour planifier ou relire. |
| « L'orchestrateur commite chaque tâche : configure git user.name et user.email » | Configure-les pour le dépôt (étape 3). |
| « L'orchestrateur a besoin d'une branche » | Place-toi sur une branche : le dépôt est en HEAD détaché. |
| « délai de N min dépassé » | Augmente le délai dans les réglages, ou découpe la demande en tâches plus petites. |
| « Des constats bloquants restent après les tours de correction » | Lis les constats sur la tâche, puis **Relancer les tâches inachevées**, corrige à la main, ou augmente les tours. |
| « Ouvrir une pull request demande le CLI GitHub (gh) » | Installe `gh` et lance `gh auth login`, ou pousse la branche et ouvre la pull request toi-même. |
| « Le checkout de l'exécution est sur … » | Repasse sur la branche d'où l'exécution est partie, puis fusionne à nouveau. |
| « … a des changements non commités » | Commite-les ou mets-les de côté, puis fusionne à nouveau. |
| Une tâche attend sans fin | Elle attend une permission : réponds dans Paseo, ou choisis un mode qui demande moins. |
