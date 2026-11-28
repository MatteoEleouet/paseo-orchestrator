import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePlan } from "../shared/plan";
import type { TaskState } from "../shared/run";
import { DEFAULT_PROFILES, neonSettings, type NeonSettings } from "../shared/settings";
import { parseVerdict } from "../shared/verdict";
import { agentConfig, resolveRoles } from "./agents";
import { blockedTasks, readyTasks } from "./schedule";

const task = (id: string, dependsOn: string[] = []) => ({
  id,
  title: `Tâche ${id}`,
  files: [`${id}.py`],
  instructions: "faire",
  verify: "python -m unittest",
  dependsOn,
});
const planText = (tasks: unknown[]) => "Voici le plan :\n```json\n" + JSON.stringify({ goal: "but", tasks }) + "\n```";

describe("parsePlan", () => {
  it("reads the last fenced json block and fills defaults", () => {
    const result = parsePlan(planText([task("a"), task("b", ["a"])]));
    assert.ok(result.ok);
    assert.deepEqual(result.value.decisions, []);
    assert.deepEqual(result.value.tasks[1].dependsOn, ["a"]);
  });

  it("accepts bare JSON", () => {
    const result = parsePlan(JSON.stringify({ goal: "but", tasks: [task("a")] }));
    assert.ok(result.ok);
  });

  it("rejects duplicate ids, unknown dependencies and cycles", () => {
    const duplicate = parsePlan(planText([task("a"), task("a")]));
    const unknown = parsePlan(planText([task("a", ["z"])]));
    const cycle = parsePlan(planText([task("a", ["c"]), task("b", ["a"]), task("c", ["b"])]));
    assert.ok(!duplicate.ok && duplicate.error.includes("deux fois"));
    assert.ok(!unknown.ok && unknown.error.includes("« z »"));
    assert.ok(!cycle.ok && cycle.error.includes("circulaires"));
  });

  it("explains unreadable answers", () => {
    const result = parsePlan("Je n'ai pas compris la demande.");
    assert.ok(!result.ok && result.error.includes("JSON"));
  });
});

describe("parseVerdict", () => {
  it("reads a verdict with findings", () => {
    const result = parseVerdict(
      '```json\n{"verdict":"A_CORRIGER","findings":[{"severity":"bloquant","location":"a.py:3","problem":"bug","fix":"corriger"}]}\n```',
    );
    assert.ok(result.ok);
    assert.equal(result.value.findings[0].severity, "bloquant");
  });

  it("rejects an unknown verdict", () => {
    assert.ok(!parseVerdict('{"verdict":"PEUT-ÊTRE"}').ok);
  });
});

describe("scheduling", () => {
  const state = (id: string, status: TaskState["status"], dependsOn: string[] = []): TaskState => ({
    ...task(id, dependsOn),
    status,
    round: 0,
    waitingPermission: false,
    workspaceId: null,
    branch: null,
    implementerAgentId: null,
    verdict: null,
    error: null,
  });

  it("starts tasks only once their dependencies merged", () => {
    const tasks = [state("a", "done"), state("b", "pending", ["a"]), state("c", "pending", ["b"]), state("d", "pending")];
    assert.deepEqual(readyTasks(tasks).map((t) => t.id), ["b", "d"]);
  });

  it("blocks tasks behind a failure", () => {
    const tasks = [state("a", "failed"), state("b", "pending", ["a"]), state("c", "pending")];
    assert.deepEqual(blockedTasks(tasks).map((t) => t.id), ["b"]);
  });
});

describe("resolveRoles", () => {
  const settings = (patch: Partial<NeonSettings> = {}): NeonSettings => ({ ...neonSettings.schema.parse({}), ...patch });

  it("uses the configured profiles and this run's overrides", () => {
    const roles = resolveRoles(settings(), { implementer: "opus" });
    assert.equal(roles.planner.id, "neon");
    assert.equal(roles.implementer.id, "opus");
    assert.equal(roles.reviewer.id, "hy4");
  });

  it("refuses a read-only role on a provider without a known read-only mode", () => {
    const codex = { id: "codex", label: "Codex", provider: "codex", model: "gpt-5.5" };
    const configured = settings({ profiles: [...DEFAULT_PROFILES, codex] });
    assert.throws(() => resolveRoles(configured, { reviewer: "codex" }), /readMode/);
    assert.doesNotThrow(() => resolveRoles(configured, { implementer: "codex" }));
  });

  it("refuses an unknown profile", () => {
    assert.throws(() => resolveRoles(settings(), { planner: "absent" }), /n'existe pas/);
  });

  it("builds the provider/model selection and the role's mode", () => {
    const neon = DEFAULT_PROFILES[0];
    assert.deepEqual(agentConfig(neon, "planner"), {
      provider: "antigravity/gemini-4-neon",
      modeId: "plan",
      thinkingOptionId: "high",
    });
    assert.equal(agentConfig(DEFAULT_PROFILES[1], "implementer").modeId, "build");
  });
});
