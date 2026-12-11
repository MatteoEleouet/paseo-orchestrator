import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { boundVerifyOutput, MAX_VERIFY_OUTPUT_CHARS, runVerifyCommand } from "./verify";

describe("runVerifyCommand", () => {
  const dirs: string[] = [];
  after(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

  const tempDir = async () => {
    const dir = await mkdtemp(join(tmpdir(), "orchestrator-verify-"));
    dirs.push(dir);
    return dir;
  };

  it("captures stdout and returns ok: true for passing commands", async () => {
    const cwd = await tempDir();
    const res = await runVerifyCommand(cwd, `node -e "console.log('verify-ok')"`, { timeoutMs: 5_000 });
    assert.equal(res.ok, true);
    assert.equal(res.exitCode, 0);
    assert.equal(res.timedOut, false);
    assert.match(res.output, /verify-ok/);
  });

  it("captures stderr and exit code for failing commands", async () => {
    const cwd = await tempDir();
    const res = await runVerifyCommand(cwd, `node -e "console.error('boom-err'); process.exit(3)"`, { timeoutMs: 5_000 });
    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 3);
    assert.equal(res.timedOut, false);
    assert.match(res.output, /boom-err/);
  });

  it("bounds large output while keeping opening lines and trailing failure details", async () => {
    const big = `${"HEAD_MARKER ".repeat(30)}\n${"middle line\n".repeat(1_200)}\nTAIL_MARKER`;
    const bounded = boundVerifyOutput(big);
    assert.ok(bounded.length <= MAX_VERIFY_OUTPUT_CHARS);
    assert.ok(bounded.includes("HEAD_MARKER"));
    assert.ok(bounded.includes("TAIL_MARKER"));
    assert.ok(bounded.includes("chars omitted"));

    const cwd = await tempDir();
    const res = await runVerifyCommand(
      cwd,
      `node -e "console.log('START_OK'); console.log('x\\n'.repeat(6000)); console.error('END_FAIL')"`,
      { timeoutMs: 10_000 },
    );
    assert.equal(res.ok, true);
    assert.ok(res.output.length <= MAX_VERIFY_OUTPUT_CHARS);
    assert.ok(res.output.includes("START_OK"));
    assert.ok(res.output.includes("END_FAIL"));
  });

  it("terminates timed-out commands promptly and sets timedOut: true", async () => {
    const cwd = await tempDir();
    const res = await runVerifyCommand(cwd, `node -e "setTimeout(() => {}, 30000)"`, { timeoutMs: 150 });
    assert.equal(res.ok, false);
    assert.equal(res.timedOut, true);
  });

  it("ends when the command exits, even while a process it left running holds the output open", async () => {
    // Not a directory of its own: the process left running would keep it from being removed on Windows.
    const res = await runVerifyCommand(
      tmpdir(),
      `node -e "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: 'inherit', detached: true }).unref(); console.log('parent-done')"`,
      { timeoutMs: 30_000 },
    );
    assert.equal(res.ok, true);
    assert.equal(res.exitCode, 0);
    assert.match(res.output, /parent-done/);
    assert.ok(res.durationMs < 5_000, `took ${res.durationMs} ms`);
  });

  it("aborts promptly when AbortSignal fires", async () => {
    const cwd = await tempDir();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120);
    const res = await runVerifyCommand(cwd, `node -e "setTimeout(() => {}, 30000)"`, {
      timeoutMs: 15_000,
      signal: controller.signal,
    });
    clearTimeout(timer);
    assert.equal(res.ok, false);
    assert.equal(res.timedOut, false);
  });

  it("never produces broken UTF-8 replacement chars or lone surrogates across buffer seams", async () => {
    const emojiStream = "😀".repeat(1_500) + "\n" + "é".repeat(3_000);
    const bounded = boundVerifyOutput(emojiStream);
    assert.ok(!bounded.includes("\ufffd"));
    // No lone UTF-16 surrogates anywhere in bounded output.
    for (let i = 0; i < bounded.length; i += 1) {
      const code = bounded.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = bounded.charCodeAt(i + 1);
        assert.ok(next >= 0xdc00 && next <= 0xdfff, `lone high surrogate at ${i}`);
        i += 1;
      } else {
        assert.ok(!(code >= 0xdc00 && code <= 0xdfff), `lone low surrogate at ${i}`);
      }
    }

    const cwd = await tempDir();
    const res = await runVerifyCommand(
      cwd,
      `node -e "process.stdout.write('é'.repeat(25000) + '🚀'.repeat(40000))"`,
      { timeoutMs: 10_000 },
    );
    assert.equal(res.ok, true);
    assert.ok(!res.output.includes("\ufffd"));
  });
});
