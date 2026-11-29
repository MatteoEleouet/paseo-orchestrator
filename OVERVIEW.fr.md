# Orchestrateur

L'Orchestrateur enchaîne plan, implémentation et relecture entre des agents de code interchangeables. Un planificateur conçoit le changement, des implémenteurs codent ses tâches en parallèle, chacun dans son propre worktree git, et un relecteur neuf en lecture seule vérifie chaque tâche avant qu'elle soit fusionnée dans une branche d'intégration.

## Fonctionnement

L'orchestration est du code du plugin dans le daemon. Le planificateur rend un plan que le plugin valide, dépendances comprises. Les tâches prêtes partent dans leurs propres worktrees, branchés sur une branche d'intégration. Le plugin calcule le diff de chaque tâche et le donne à un nouveau relecteur en lecture seule. Les constats bloquants repartent chez le même implémenteur pour un nombre limité de tours. Une tâche validée est commitée puis fusionnée dans l'intégration, une à la fois ; une tâche en conflit avec une tâche fusionnée avant elle est rejouée sur la dernière intégration, résolue par son implémenteur et relue à nouveau. Une exécution arrêtée relance ses tâches inachevées ; une exécution terminée ouvre une pull request ou fusionne dans la branche d'où elle est partie.

## Mise en route

Active Orchestrer dans le composer : le modèle et la réflexion choisis planifient, dans le mode lecture seule du fournisseur. Le bouton Équipe règle le modèle de chaque rôle (tout modèle de Paseo, ou un profil nommé), son effort et, pour l'implémenteur et le relecteur, leur mode, accès complet compris. L'équipe par défaut se règle dans Réglages, Plugins, Orchestrateur ; un dépôt peut commiter la sienne dans `.agents/orchestrator.json`, qui passe devant les réglages et peut fixer le mode de l'implémenteur et du relecteur, accès complet compris. Dans un dépôt que tu as cloné, lis ce fichier avant une exécution. Il faut un dépôt git sur une branche avec une identité git, et un fournisseur avec un mode lecture seule (Claude, Antigravity, OpenCode) pour le planificateur et le relecteur.

## Capacités et données

- Contrôles du composer (Orchestrer, Équipe), commandes `/orchestrate` et `/orchestrate-plan`, panneau Orchestrateur, carte de suivi en direct dans la conversation du planificateur, entrée de barre latérale, réglages et entrées du Command Center. Français et anglais.
- L'historique des exécutions est stocké dans le dossier git commun du dépôt, sous `orchestrator/runs`. Rien n'est écrit dans ton checkout, sauf si tu appuies sur Fusionner dans une branche.
- Ouvrir une pull request pousse la branche d'intégration vers le dépôt distant que suit la branche de départ et ouvre la pull request avec le CLI GitHub (`gh`).
- Les demandes, le code lu par les agents et les diffs partent chez les fournisseurs des rôles choisis. Les agents consomment leur quota.
- Les commits de tâche et de fusion utilisent l'identité git locale.
- Les demandes de permission des rôles en lecture seule sont refusées. L'implémenteur prend un mode auto relu sauf si un autre mode est choisi ; un mode d'accès complet le laisse lancer des commandes sans demander. Les agents qu'un planificateur lancerait de lui-même sont arrêtés.
- Limite : un fournisseur sans mode lecture seule ne peut ni planifier ni relire.
