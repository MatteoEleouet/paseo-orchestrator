# Neon, plugin Paseo

Un planificateur conçoit, des implémenteurs codent en parallèle, chacun dans son propre worktree git, et un relecteur neuf vérifie chaque tâche en lecture seule. Chaque rôle est interchangeable : Gemini 4 Neon, un modèle OpenCode gratuit, Claude Sonnet ou Opus, Codex…

L'orchestration est du code qui tourne dans le daemon Paseo, pas un modèle à qui l'on demande de suivre des étapes : le plan est validé, les tâches partent selon leurs dépendances, la relecture et la fusion sont imposées.

## Ce que le plugin ajoute à Paseo

- **`/neon <demande>`** dans le composer : tout le circuit. **`/neon-plan <demande>`** : le plan seul, à valider avant l'implémentation.
- **Panneau « Neon »** (onglet d'espace de travail) : lancer une exécution en choisissant les rôles pour cette fois, suivre l'historique du dépôt, valider un plan, annuler, ouvrir la branche d'intégration, ranger les espaces de travail laissés par une exécution finie.
- **Agents en direct** : chaque agent d'une exécution a sa pastille (? attend une permission, ! erreur, ● en cours, ✓ terminé) ; un appui l'ouvre.
- **Entrée « Neon » dans la barre latérale**, avec un badge qui compte les exécutions qui t'attendent (plan à valider, permission demandée), et un écran des exécutions récentes de tous les dépôts.
- **Carte de suivi en direct** sous le plan, dans la conversation du planificateur. Les implémenteurs et les relecteurs y apparaissent comme sous-agents.
- **Réglages** (Réglages → Plugins → Neon) : profil de chaque rôle, profils (fournisseur, modèle, réflexion, modes), tâches en parallèle, tours de correction, délais.
- **Command Center** (Ctrl+K) : « Neon : exécutions », « Neon : rôles et profils ».

## Déroulé d'une exécution

1. **Plan.** Le planificateur, en mode lecture seule, rend un plan JSON : objectif, décisions, tâches (fichiers, consignes, commande de vérification, dépendances), critères d'acceptation. Un plan illisible ou circulaire lui est renvoyé une fois pour correction.
2. **Intégration.** Neon crée la branche `neon/<demande>-<id>` à partir de la branche courante, dans son propre worktree.
3. **Tâches en parallèle.** Chaque tâche prête part dans un worktree branché sur l'intégration, avec l'implémenteur choisi. Une tâche dont une dépendance échoue est bloquée.
4. **Relecture.** Neon calcule lui-même le diff et le donne à un relecteur neuf, en mode lecture seule, qui rend un verdict JSON.
5. **Corrections.** Les constats bloquants repartent chez le même implémenteur, au plus N tours, puis nouvelle relecture neuve.
6. **Fusion.** La tâche validée est commitée dans sa branche et fusionnée, une à la fois, dans l'intégration. Un conflit fait échouer la tâche proprement.

Une permission demandée par l'implémenteur n'arrête pas l'exécution : la tâche affiche « Attend une permission dans Paseo » jusqu'à ta réponse. Le planificateur et le relecteur, eux, ne modifient jamais rien : Neon refuse leurs demandes de permission.

Une annulation arrête aussitôt les agents de l'exécution, y compris ceux en cours de création, et archive les espaces de travail des tâches annulées.

## Modes et vérifications au lancement

Neon lit les modes que chaque fournisseur déclare : le planificateur et le relecteur prennent le mode plan (lecture seule), l'implémenteur un mode auto relu (Codex auto-review, Claude auto, Antigravity auto), sinon le premier mode ni lecture seule ni dangereux (OpenCode build). Un profil peut imposer ses modes.

Au lancement, chaque rôle est vérifié : fournisseur disponible, modèle proposé, niveau de réflexion existant pour ce modèle, mode lecture seule pour le planificateur et le relecteur, identité git configurée. Une exécution ne démarre pas avec un rôle qui ne peut pas tourner.

## Équipe par dépôt

Un dépôt peut fixer sa propre équipe dans `.agents/neon.json`, à commiter. Elle passe devant les réglages du plugin : un profil du même id remplace celui des réglages.

```json
{
  "profiles": [{ "id": "local", "label": "Modèle local", "provider": "opencode", "model": "lmstudio/qwen3.8-27b" }],
  "roles": { "implementer": "local", "reviewer": "sonnet" },
  "parallel": 2,
  "fixRounds": 1,
  "timeoutMinutes": { "review": 10 }
}
```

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
git clone https://github.com/MatteoEleouet/paseo-orchestrator
paseo plugin install /chemin/absolu/vers/paseo-orchestrator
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

Typage et tests de logique verts ; plugin installé et en marche sur Paseo 0.18.1 (Windows 11). Testé de bout en bout : tâches en parallèle, chaîne de dépendances, plan validé après coup, implémenteur Claude Sonnet, relecteur Claude, équipe de dépôt, annulation, rangement. Le rendu visuel de l'interface reste à vérifier dans l'application.
