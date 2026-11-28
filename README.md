# neon-orchestrator

Gemini 4 Neon conçoit, un modèle OpenCode gratuit implémente, une seconde instance du même modèle relit. Le tout depuis OpenCode, avec une commande : `/neon`.

```
/neon <demande>
  1. Plan          Gemini 4 Neon, Antigravity CLI (agy) en mode plan, lecture seule  ->  .neon/plan.md
  2. Code          Hy4 Flash gratuit (opencode/hy4-flash-free), agent build d'OpenCode
  3. Relecture     sous-agent neon-reviewer : même modèle, contexte neuf, lecture seule
  4. Corrections   deux tours au plus, puis rapport
```

## Prérequis

- Antigravity CLI `agy`, connecté, avec accès à Gemini 4 Neon : `agy models` doit lister `gemini-4-neon-high`.
- OpenCode 1.x (testé avec 1.18.35). Les modèles `-free` d'OpenCode ne demandent pas d'abonnement.
- Node.js 18 ou plus, et git.

## Installation

```sh
git clone https://github.com/MatteoEleouet/neon-orchestrator
cd neon-orchestrator
node install.mjs
```

Le script copie dans `~/.config/opencode/` (ou `$OPENCODE_CONFIG_DIR`) :

- `agents/neon-reviewer.md`
- `commands/neon.md` et `commands/neon-plan.md`
- `skills/neon-orchestrator/`

Redémarre ensuite OpenCode. Relance `node install.mjs` pour mettre à jour, `node install.mjs --uninstall` pour tout retirer.

## Utilisation

Dans un dépôt git sans changements non commités, depuis OpenCode :

- `/neon <demande>` : tout le circuit.
- `/neon-plan <demande>` : le plan seul. Relis-le, puis écris « implémente le plan ».
- Sans interface : `opencode run --command neon "<demande>"`.

Le script refuse de démarrer si le dépôt a déjà des changements : le relecteur les prendrait pour ceux de l'implémenteur. Commit-les ou mets-les de côté (`git stash -u`) avant.

La demande et le plan restent dans `.neon/` à la racine du dépôt. Le script ajoute `.neon/` à `.git/info/exclude`, donc rien n'est commité. L'agent ne commit pas non plus, sauf si tu le lui demandes.

## Changer de modèle

| Rôle | Où | Défaut |
|---|---|---|
| Plan | variable `NEON_PLAN_MODEL`, ou `--model` du script | `gemini-4-neon-high` |
| Implémentation | `model:` dans `opencode/commands/neon.md` et `neon-plan.md` | `opencode/hy4-flash-free` |
| Relecture | `model:` dans `opencode/agents/neon-reviewer.md` | `opencode/hy4-flash-free` |

Par exemple `opencode-go/muse-spark-1.3-contributor` ou `opencode/deepseek-v4.1-flash-free` quand il est disponible ; `opencode models` liste tous les modèles. Relance `node install.mjs` après une modification.

`NEON_PLAN_TIMEOUT` (15 minutes par défaut) borne le temps laissé à Neon. Garde-le sous 19 minutes : OpenCode coupe la commande du plan à 20 minutes.

## Pourquoi ce montage

- **L'« Orchestrator » d'agy** enchaîne déjà un plan et une exécution, mais son exécutant est forcément un modèle d'agy, pas OpenCode.
- **Les plugins qui font d'agy un fournisseur d'OpenCode** ([opencode-agy](https://github.com/dommcdev/opencode-agy), [opencode-agy-acp](https://github.com/brandonkramer/opencode-agy-acp)) demandent OpenCode 2.x et sont très jeunes. L'un d'eux signale aussi des blocages de comptes Google. Ici, agy est appelé par sa propre ligne de commande, comme un usage normal.
- **[Paseo](https://github.com/getpaseo/paseo)** pilote et affiche plusieurs agents, dont OpenCode et agy, mais n'enchaîne pas tout seul plan, code et relecture. Il pourra servir d'interface par-dessus, puisqu'il lance OpenCode (non testé).

## Limites

- Testé sur Windows 11 avec OpenCode 1.18.35 et agy 1.5.18. Non testé avec OpenCode 2.x, qui change le format des permissions d'agent et limite le timeout d'une commande à 10 minutes.
- La demande et le code partent chez Google (Neon) et chez le fournisseur du modèle gratuit. N'y mets aucun secret, et vérifie les conditions des modèles gratuits d'OpenCode avant de t'en servir sur du code privé.
- N'utilise `/neon` que sur des dépôts de confiance. L'implémenteur lance sans confirmation les commandes de vérification écrites dans le plan, et un dépôt piégé pourrait influencer ce plan (par son `AGENTS.md`, par exemple).
- Le relecteur est en lecture seule : il lit les fichiers et ne lance que `git status`, `diff`, `log` et `show`. Il ne lance pas les tests ; c'est l'implémenteur qui lance la vérification de chaque étape.
- Rien n'oblige vraiment le modèle gratuit à suivre chaque étape du skill. Son rapport doit citer la ligne `VERDICT` du relecteur ; si elle manque, la relecture n'a pas eu lieu.
