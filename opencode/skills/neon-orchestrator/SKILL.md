---
name: neon-orchestrator
description: Use when the user runs /neon or /neon-plan, or asks for Gemini Neon to design a change that you then implement ("neon", "plan Neon", "conçois avec Neon", "fais concevoir par Neon"). Gemini 4 Neon designs it through the Antigravity CLI in plan mode, you implement the plan, and the neon-reviewer subagent reviews the diff in a fresh context.
---

# Neon orchestrator

Trois rôles :

- **Gemini 4 Neon** conçoit, en lecture seule (Antigravity CLI, mode plan).
- **Toi**, tu implémentes son plan.
- **`neon-reviewer`**, un sous-agent au contexte neuf, relit le diff.

Le script `scripts/neon-plan.mjs` est dans le dossier de ce skill.

## 1. Plan (Neon)

Si l'utilisateur demande d'implémenter un plan que `/neon-plan` vient de produire (`.neon/plan.md`), passe directement à l'étape 2.

1. Écris la demande de l'utilisateur, complète et sans la reformuler, dans `.neon/task.md` à la racine du dépôt.
2. Depuis la racine du dépôt, lance `node "<dossier du skill>/scripts/neon-plan.mjs"` avec un timeout de 1200000 ms. Neon met de une à dix minutes : n'interromps pas la commande.
3. Le script écrit `.neon/plan.md` et l'affiche. S'il échoue, montre son message et arrête-toi. N'écris jamais le plan toi-même, et ne commit ni ne stash à la place de l'utilisateur.

Pour `/neon-plan`, arrête-toi là : montre le plan et attends la suite.

## 2. Implémentation (toi)

- Lis `.neon/plan.md` en entier, puis suis ses étapes dans l'ordre. Après chaque étape, lance sa commande de vérification.
- Ne change pas les décisions du plan. Si une étape est impossible ou fausse, arrête-toi et explique pourquoi au lieu d'improviser une autre conception.
- Ne touche pas aux fichiers que le plan ne cite pas, sauf nécessité que tu écris dans ton rapport.
- Ne commit pas, sauf si l'utilisateur l'a demandé.

## 3. Relecture (neon-reviewer)

Lance le sous-agent `neon-reviewer` avec l'outil task et ce seul message : « Relis les changements non commités du dépôt par rapport au plan `.neon/plan.md`. » Ne lui résume pas ton travail : il doit juger le dépôt, pas ton récit.

Il répond `VERDICT: OK` ou `VERDICT: À CORRIGER`, suivi de ses constats.

## 4. Corrections

- Corrige chaque constat bloquant, relance les vérifications, puis relance la relecture. Chaque nouvel appel repart d'un contexte neuf.
- Si un constat te paraît faux, ne le corrige pas et explique pourquoi dans ton rapport.
- Deux tours de correction au plus. Ensuite, arrête-toi et liste ce qui reste.

## 5. Rapport

Court : ce qui a été fait, les fichiers changés, le résultat des vérifications, la dernière ligne `VERDICT` du relecteur citée telle quelle et les points ouverts. Le plan reste dans `.neon/plan.md`.
