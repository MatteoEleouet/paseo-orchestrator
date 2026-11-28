# Neon, plugin Paseo

Un planificateur conçoit, des implémenteurs codent en parallèle, chacun dans son propre worktree git, et un relecteur neuf vérifie chaque tâche en lecture seule. Chaque rôle est interchangeable : Gemini 4 Neon, un modèle OpenCode gratuit, Claude Sonnet ou Opus, Codex…

L'orchestration est du code qui tourne dans le daemon Paseo, pas un modèle à qui l'on demande de suivre des étapes : le plan est validé, les tâches partent selon leurs dépendances, la relecture et la fusion sont imposées.

## Ce que le plugin ajoute à Paseo

- **`/neon <demande>`** dans le composer : tout le circuit. **`/neon-plan <demande>`** : le plan seul, à valider avant l'implémentation.
- **Panneau « Neon »** (onglet d'espace de travail) : lancer une exécution en choisissant les rôles pour cette fois, suivre l'historique du dépôt, valider un plan, annuler.
- **Carte de suivi en direct** dans la conversation du planificateur. Les implémenteurs et les relecteurs y apparaissent comme sous-agents.
- **Réglages** (Réglages → Plugins → Neon) : profil de chaque rôle, profils (fournisseur, modèle, réflexion, modes), tâches en parallèle, tours de correction, délais.
- **Command Center** (Ctrl+K) : « Neon : exécutions », « Neon : rôles et profils ».

## Déroulé d'une exécution

1. **Plan.** Le planificateur, en mode lecture seule, rend un plan JSON : objectif, décisions, tâches (fichiers, consignes, commande de vérification, dépendances), critères d'acceptation. Un plan illisible ou circulaire lui est renvoyé une fois pour correction.
2. **Intégration.** Neon crée la branche `neon/<demande>-<id>` à partir de la branche courante, dans son propre worktree.
3. **Tâches en parallèle.** Chaque tâche prête part dans un worktree branché sur l'intégration, avec l'implémenteur choisi. Une tâche dont une dépendance échoue est bloquée.
4. **Relecture.** Neon calcule lui-même le diff et le donne à un relecteur neuf, en mode lecture seule, qui rend un verdict JSON.
5. **Corrections.** Les constats bloquants repartent chez le même implémenteur, au plus N tours, puis nouvelle relecture neuve.
6. **Fusion.** La tâche validée est commitée dans sa branche et fusionnée, une à la fois, dans l'intégration. Un conflit fait échouer la tâche proprement.

Une permission demandée par un agent n'arrête pas l'exécution : la tâche affiche « Attend une permission dans Paseo » jusqu'à ta réponse.

## Profils par défaut

| Profil | Fournisseur / modèle | Rôle par défaut |
|---|---|---|
| Gemini 4 Neon | `antigravity/gemini-4-neon`, réflexion haute | planificateur |
| Hy4 Flash (gratuit) | `opencode/opencode/hy4-flash-free` | implémenteur, relecteur |
| DeepSeek v4.1 Flash (gratuit) | `opencode/opencode/deepseek-v4.1-flash-free` | |
| Muse Spark 1.3 (OpenCode Go) | `opencode/opencode-go/muse-spark-1.3-contributor` | |
| Claude Sonnet 5.5 | `claude/claude-sonnet-5-5` | |
| Claude Opus 5.5 | `claude/claude-opus-5-5` | |

## Installer

Paseo 0.18.1 ou plus, plugins activés (Réglages → Plugins). Puis :

```sh
git clone https://github.com/MatteoEleouet/neon-orchestrator
paseo plugin install /chemin/absolu/vers/neon-orchestrator
```

## Développer

```sh
npm install
npm run typecheck
npm test
paseo plugin reload neon
```

`client/` tourne dans l'application Paseo (bureau, web, mobile), `server/` dans un sous-processus du daemon, `shared/` contient les contrats et valeurs communs aux deux.

## Données

- L'historique des exécutions est dans `<dossier git commun>/neon/runs/` : rien n'est écrit dans un worktree.
- La demande, le code lu et les diffs partent chez les fournisseurs des rôles choisis.
- Les commits de tâche et de fusion utilisent ton identité git.

## État

Typage et tests de logique verts ; plugin installé et en marche. La validation de bout en bout dans Paseo est en cours. Un fournisseur sans mode lecture seule connu (Codex par exemple) demande pour l'instant « Mode lecture seule » dans son profil pour servir de planificateur ou de relecteur.
