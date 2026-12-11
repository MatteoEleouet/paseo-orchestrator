import { execFile, spawn } from "node:child_process";

export const MAX_VERIFY_OUTPUT_CHARS = 8_000;
const MAX_CAPTURE_BYTES = 128 * 1024;
const HEAD_CAPTURE_BYTES = 32 * 1024;
const TAIL_CAPTURE_BYTES = MAX_CAPTURE_BYTES - HEAD_CAPTURE_BYTES;
const HEAD_OUTPUT_CHARS = 2_000;
/** After the shell exits, how long its last output may take to arrive before the result is read anyway. */
const EXIT_OUTPUT_GRACE_MS = 500;
/** After a kill, how long the process tree may take to die before the verification ends without it. */
const KILL_SETTLE_MS = 5_000;

export interface VerifyResult {
  ok: boolean;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  durationMs: number;
}

/**
 * Terminates a spawned shell command and its full child process tree so timed-out or aborted verification commands
 * never leave orphan test runners holding worktree locks (especially on Windows).
 */
function killProcessTree(
  pid: number | undefined,
  killChild: (signal?: NodeJS.Signals) => boolean,
): ReturnType<typeof setTimeout> | null {
  if (!pid) {
    try {
      killChild("SIGKILL");
    } catch {
      // Child already exited.
    }
    return null;
  }
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {
      try {
        killChild("SIGKILL");
      } catch {
        // Child already exited.
      }
    });
    return null;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      killChild("SIGTERM");
    } catch {
      // Child already exited.
    }
  }
  const force = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        killChild("SIGKILL");
      } catch {
        // Child already exited.
      }
    }
  }, 1_000);
  force.unref();
  return force;
}

/** Drops any incomplete trailing UTF-8 byte sequence from `buf`. */
function trimIncompleteTrailingUtf8(buf: Buffer): Buffer {
  if (buf.length === 0) return buf;
  let len = buf.length;
  let cont = 0;
  while (len > 0 && (buf[len - 1] & 0xc0) === 0x80 && cont < 3) {
    len -= 1;
    cont += 1;
  }
  if (len === 0) return Buffer.alloc(0);
  const lead = buf[len - 1];
  const expected =
    (lead & 0x80) === 0 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 1;
  return cont + 1 < expected ? buf.subarray(0, len - 1) : buf;
}

/** Drops any orphaned leading UTF-8 continuation bytes from `buf`. */
function trimLeadingUtf8Continuations(buf: Buffer): Buffer {
  let start = 0;
  while (start < buf.length && start < 3 && (buf[start] & 0xc0) === 0x80) {
    start += 1;
  }
  return start > 0 ? buf.subarray(start) : buf;
}

/** Slices the head of a JS string without splitting a UTF-16 surrogate pair. */
export function safeHeadSlice(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** Slices the tail of a JS string without splitting a UTF-16 surrogate pair. */
function safeTailSlice(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let start = text.length - maxChars;
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start += 1;
  return text.slice(start);
}

/** Keeps the opening context and the final failing lines within `MAX_VERIFY_OUTPUT_CHARS`. */
export function boundVerifyOutput(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= MAX_VERIFY_OUTPUT_CHARS) return trimmed;
  const tailBudget = MAX_VERIFY_OUTPUT_CHARS - HEAD_OUTPUT_CHARS - 64;
  const headPart = safeHeadSlice(trimmed, HEAD_OUTPUT_CHARS);
  const tailPart = safeTailSlice(trimmed, tailBudget);
  const omitted = Math.max(0, trimmed.length - headPart.length - tailPart.length);
  return `${headPart}\n\n... (${omitted} chars omitted) ...\n\n${tailPart}`;
}

/**
 * Executes a verification command deterministically inside `cwd` with bounded output capture, timeout, and
 * full process-tree cleanup on timeout or abort.
 */
export function runVerifyCommand(
  cwd: string,
  command: string,
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<VerifyResult> {
  const startedAt = Date.now();
  const cmd = command.trim();
  if (!cmd) {
    return Promise.resolve({ ok: true, command: cmd, exitCode: 0, timedOut: false, output: "", durationMs: 0 });
  }
  if (options.signal?.aborted) {
    return Promise.resolve({
      ok: false,
      command: cmd,
      exitCode: null,
      timedOut: false,
      output: "Verification aborted before start.",
      durationMs: 0,
    });
  }

  return new Promise((resolve) => {
    const child = spawn(cmd, {
      cwd,
      shell: true,
      detached: process.platform !== "win32",
      windowsHide: true,
      env: { ...process.env, CI: "true", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let head = Buffer.alloc(0);
    let tail = Buffer.alloc(0);
    let droppedBytes = 0;
    let timedOut = false;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
    let exitTimer: ReturnType<typeof setTimeout> | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;

    const append = (chunk: Buffer) => {
      if (head.length < HEAD_CAPTURE_BYTES) {
        const take = Math.min(chunk.length, HEAD_CAPTURE_BYTES - head.length);
        head = Buffer.concat([head, chunk.subarray(0, take)]);
        chunk = chunk.subarray(take);
      }
      if (chunk.length === 0) return;
      if (chunk.length >= TAIL_CAPTURE_BYTES) {
        droppedBytes += tail.length + (chunk.length - TAIL_CAPTURE_BYTES);
        tail = Buffer.from(chunk.subarray(chunk.length - TAIL_CAPTURE_BYTES));
        return;
      }
      const next = Buffer.concat([tail, chunk]);
      if (next.length > TAIL_CAPTURE_BYTES) {
        const overflow = next.length - TAIL_CAPTURE_BYTES;
        droppedBytes += overflow;
        tail = next.subarray(overflow);
      } else {
        tail = next;
      }
    };

    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    const kill = () => {
      const nextTimer = killProcessTree(child.pid, (sig) => child.kill(sig));
      if (nextTimer) forceKillTimer = nextTimer;
      // A tree that does not die (a failed taskkill, a process ignoring its signal) still ends the verification.
      settleTimer ??= setTimeout(() => finish(null), KILL_SETTLE_MS);
    };
    const onAbort = kill;
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, Math.max(1, options.timeoutMs));
    timer.unref();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (exitCode: number | null, extraError?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // A forced kill already armed still lands (its timer is unref'd): a child slow to die on SIGTERM must not survive.
      if (exitTimer) clearTimeout(exitTimer);
      if (settleTimer) clearTimeout(settleTimer);
      options.signal?.removeEventListener("abort", onAbort);
      // Pipes a leftover grandchild still holds open no longer keep this process waiting on them.
      child.stdout?.destroy();
      child.stderr?.destroy();
      const combined =
        droppedBytes > 0
          ? `${trimIncompleteTrailingUtf8(head).toString("utf8")}\n\n... (${droppedBytes} bytes omitted) ...\n\n${trimLeadingUtf8Continuations(tail).toString("utf8")}`
          : Buffer.concat([head, tail]).toString("utf8");
      const output = boundVerifyOutput([combined.trim(), extraError?.trim() ?? ""].filter(Boolean).join("\n"));
      const aborted = Boolean(options.signal?.aborted) && !timedOut;
      resolve({
        ok: exitCode === 0 && !timedOut && !aborted && !extraError,
        command: cmd,
        exitCode,
        timedOut,
        output,
        durationMs: Date.now() - startedAt,
      });
    };

    child.on("error", (error) => {
      finish(null, error.message);
    });
    child.on("close", (code) => {
      finish(code);
    });
    // `close` waits for every holder of the output pipes: a background process the command left running would
    // hold the verification forever. The shell's own exit ends it, once its last output had time to arrive.
    child.on("exit", (code) => {
      exitTimer ??= setTimeout(() => {
        // What the command left running in its process group (a server, a watcher) goes with it: a check must not
        // leave processes holding ports and worktree files. Windows cannot find the tree of an exited parent.
        if (process.platform !== "win32" && child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            // The group is already gone.
          }
        }
        finish(code);
      }, EXIT_OUTPUT_GRACE_MS);
    });
  });
}
