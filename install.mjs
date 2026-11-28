#!/usr/bin/env node
// Installs, or removes with --uninstall, the neon-orchestrator agent, commands
// and skill in the global OpenCode config directory.

import { spawnSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = join(dirname(fileURLToPath(import.meta.url)), "opencode");
const target = process.env.OPENCODE_CONFIG_DIR ?? join(homedir(), ".config", "opencode");
const items = [
  "agents/neon-reviewer.md",
  "commands/neon.md",
  "commands/neon-plan.md",
  "skills/neon-orchestrator",
];

for (const item of items) rmSync(join(target, item), { recursive: true, force: true });

if (process.argv.includes("--uninstall")) {
  console.log(`neon-orchestrator retiré de ${target}`);
} else {
  for (const item of items) cpSync(join(source, item), join(target, item), { recursive: true });
  console.log(`neon-orchestrator installé dans ${target}`);
  for (const cli of ["agy", "opencode", "git"]) {
    // shell: true also finds npm .cmd shims on Windows.
    if (spawnSync(`${cli} --version`, { shell: true, stdio: "ignore" }).status !== 0) {
      console.warn(`attention : ${cli} est introuvable dans le PATH`);
    }
  }
  console.log("Redémarre OpenCode pour charger /neon et /neon-plan.");
}
