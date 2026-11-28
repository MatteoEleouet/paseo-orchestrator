#!/usr/bin/env node
// Asks Gemini 4 Neon, through the Antigravity CLI in plan mode, to design the
// task in .neon/task.md and writes the design to .neon/plan.md.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";

const DEFAULT_MODEL = "gemini-4-neon-high";
const DEFAULT_TIMEOUT = "15m";
// Windows caps a command line at 32,767 characters, and the prompt is passed as an argument.
const MAX_PROMPT_LENGTH = 30_000;
const REQUIRED_SECTIONS = [/^##\s*[ÉE]tapes/im, /^##\s*Crit[èe]res d'acceptation/im];

const { values } = parseArgs({ options: { model: { type: "string" }, timeout: { type: "string" } } });
const model = values.model ?? process.env.NEON_PLAN_MODEL ?? DEFAULT_MODEL;
const timeout = values.timeout ?? process.env.NEON_PLAN_TIMEOUT ?? DEFAULT_TIMEOUT;

const root = git(["rev-parse", "--show-toplevel"], process.cwd());
if (!root) fail("lance ce script depuis un dépôt git : la relecture compare le diff au plan.");

const neonDir = join(root, ".neon");
excludeFromGit(".neon/");
requireCleanWorkingTree();

const taskPath = join(neonDir, "task.md");
const task = existsSync(taskPath) ? readFileSync(taskPath, "utf8").trim() : "";
if (!task) fail("écris d'abord la demande dans .neon/task.md à la racine du dépôt.");

const planPath = join(neonDir, "plan.md");
rmSync(planPath, { force: true });

const prompt = buildPrompt(task);
if (prompt.length > MAX_PROMPT_LENGTH) {
  fail(`demande trop longue (${task.length} caractères) : mets les détails dans un fichier du dépôt et cite son chemin.`);
}

const started = Date.now();
const result = spawnSync(
  "agy",
  ["--mode", "plan", "--model", model, "--print-timeout", timeout, "-p", prompt],
  { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
if (result.error) fail(`impossible de lancer agy (${result.error.message}) : est-il installé et dans le PATH ?`);
const plan = result.stdout.trim();
if (result.status !== 0 || !REQUIRED_SECTIONS.every((section) => section.test(plan))) {
  fail(`agy n'a pas rendu de plan complet (code ${result.status}).\n--- sortie ---\n${plan}\n--- erreurs ---\n${result.stderr.trim()}`);
}

const seconds = Math.round((Date.now() - started) / 1000);
writeFileSync(planPath, `<!-- ${model}, ${new Date().toISOString()}, ${seconds} s -->\n\n${plan}\n`);
console.log(`Plan écrit dans .neon/plan.md (${model}, ${seconds} s).\n\n${plan}`);

function buildPrompt(request) {
  return `Tu es l'architecte. Un modèle plus petit et plus rapide va implémenter ton plan
sans voir cette conversation, puis un relecteur comparera le diff à ton plan.
Ton plan est la seule chose qu'ils auront : il doit être précis et se suffire à lui-même.

Demande :
"""
${request}
"""

Lis le code nécessaire. Ne modifie aucun fichier. Respecte les règles du dépôt
(AGENTS.md, GEMINI.md ou CLAUDE.md s'ils existent).

Rends uniquement le plan, en Markdown, avec ces sections :
## Objectif : une ou deux phrases.
## Décisions : les choix structurants et leur raison.
## Étapes : numérotées et petites ; pour chacune, les fichiers, le changement précis et la commande qui le vérifie.
## Critères d'acceptation : ce que le relecteur doit pouvoir constater.
## Hors périmètre : ce qu'il ne faut pas toucher.
Écris les chemins relatifs à la racine du dépôt, sans liens file://.`;
}

// The reviewer judges every uncommitted change, so earlier work would be mistaken for the implementer's.
function requireCleanWorkingTree() {
  const changes = git(["status", "--porcelain"], root);
  if (changes) {
    fail(`le dépôt a des changements non commités ; commit-les ou mets-les de côté (git stash -u) avant de lancer Neon :\n${changes}`);
  }
}

function excludeFromGit(pattern) {
  const gitPath = git(["rev-parse", "--git-path", "info/exclude"], root);
  if (!gitPath) return;
  const path = isAbsolute(gitPath) ? gitPath : join(root, gitPath);
  const current = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (current.split(/\r?\n/).includes(pattern)) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${current && !current.endsWith("\n") ? "\n" : ""}${pattern}\n`);
}

function git(args, cwd) {
  const out = spawnSync("git", args, { cwd, encoding: "utf8" });
  return out.status === 0 ? out.stdout.trim() : null;
}

function fail(message) {
  console.error(`neon-plan : ${message}`);
  process.exit(1);
}
