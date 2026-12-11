import type { Verdict } from "../shared/verdict";
import type { VerifyResult } from "./verify";

export const DEFAULT_COOLDOWN_MS = 90_000;
export const MIN_COOLDOWN_MS = 5_000;
export const MAX_COOLDOWN_MS = 15 * 60_000;

function clampCooldown(ms: number): number {
  return Math.max(MIN_COOLDOWN_MS, Math.min(MAX_COOLDOWN_MS, Math.round(ms)));
}

/**
 * Extracts a provider retry delay hint (in ms) from a quota or 429 error message, clamped to sane bounds.
 * Returns null when no hint is recognizable so callers fall back to `DEFAULT_COOLDOWN_MS`.
 */
export function parseRetryAfterMs(message: string | null | undefined, now = Date.now()): number | null {
  if (!message) return null;

  const isoMatch =
    /(?:retry[-_\s]?after|reset(?:\s+at)?)\s*:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/i.exec(message);
  if (isoMatch) {
    const parsed = Date.parse(isoMatch[1]!);
    if (Number.isFinite(parsed) && parsed > now) {
      return clampCooldown(parsed - now);
    }
  }

  const httpDateMatch =
    /retry[-_\s]?after\s*:\s*([A-Z][a-z]{2},\s+\d{1,2}\s+[A-Z][a-z]{2}\s+\d{4}\s+[\d:]+\s+GMT)/i.exec(message);
  if (httpDateMatch) {
    const parsed = Date.parse(httpDateMatch[1]!);
    if (Number.isFinite(parsed) && parsed > now) {
      return clampCooldown(parsed - now);
    }
  }

  const compound =
    /(?:retry|try\s+again|wait|reset)(?:\s+(?:after|in))?(?:\s*:\s*|\s+)(\d+)\s*m(?:in(?:ute)?s?)?\s*(\d+)\s*s(?=$|[^a-z0-9])/i.exec(
      message,
    );
  if (compound) {
    const ms = (Number(compound[1]) * 60 + Number(compound[2])) * 1_000;
    if (Number.isFinite(ms) && ms > 0) return clampCooldown(ms);
  }

  const unitMatch =
    /(?:retry[-_\s]?after|retry\s+in|try\s+again\s+in|wait(?:\s+for)?|reset\s+in)(?:\s*:\s*|\s+)(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec(?:ond)?s?|m|min(?:ute)?s?|h|hours?)(?=$|[^a-z0-9])/i.exec(
      message,
    );
  if (unitMatch) {
    const value = Number(unitMatch[1]);
    const unit = unitMatch[2]!.toLowerCase();
    if (Number.isFinite(value) && value > 0) {
      const factor = unit.startsWith("ms") || unit.startsWith("millisecond")
        ? 1
        : unit.startsWith("h")
          ? 3_600_000
          : unit.startsWith("m")
            ? 60_000
            : 1_000;
      return clampCooldown(value * factor);
    }
  }

  const bareHeader = /retry[-_\s]?after\s*:\s*(\d+)(?!-|\s*[a-z])/i.exec(message);
  if (bareHeader) {
    const secs = Number(bareHeader[1]);
    if (Number.isFinite(secs) && secs > 0) return clampCooldown(secs * 1_000);
  }

  return null;
}

export interface CooldownEntry {
  until: number;
  reason: string;
}

/**
 * Shared in-memory per-model cooldown tracker across parallel tasks and sidekick slots. Once any worker hits a
 * quota/429 error on `provider/model`, concurrent dispatches skip that model until the cooldown window expires.
 */
export class ModelCooldownCache {
  private readonly entries = new Map<string, CooldownEntry>();

  constructor(private readonly now: () => number = Date.now) {}

  mark(modelKey: string, reason: string, overrideMs?: number): CooldownEntry {
    const currentNow = this.now();
    const duration = overrideMs !== undefined ? clampCooldown(overrideMs) : (parseRetryAfterMs(reason, currentNow) ?? DEFAULT_COOLDOWN_MS);
    const existing = this.entries.get(modelKey);
    const until = Math.max(existing?.until ?? 0, currentNow + duration);
    const entry = { until, reason };
    this.entries.set(modelKey, entry);
    return entry;
  }

  get(modelKey: string): (CooldownEntry & { remainingMs: number }) | null {
    const entry = this.entries.get(modelKey);
    if (!entry) return null;
    const remainingMs = entry.until - this.now();
    if (remainingMs <= 0) {
      this.entries.delete(modelKey);
      return null;
    }
    return { ...entry, remainingMs };
  }

  isCoolingDown(modelKey: string): boolean {
    return this.get(modelKey) !== null;
  }

  clear(modelKey?: string): void {
    if (modelKey === undefined) this.entries.clear();
    else this.entries.delete(modelKey);
  }

  size(): number {
    const t = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.until <= t) this.entries.delete(key);
    }
    return this.entries.size;
  }
}

export type LoopBreak = { kind: "oscillation"; firstRound: number } | { kind: "stagnation" };

/** Normalizes a blocking verdict or verification failure into a stable fingerprint for stagnation detection. */
export function failureFingerprint(verdict: Verdict, failedVerify?: VerifyResult | null): string {
  if (failedVerify) {
    const cleanOut = failedVerify.output
      .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/gi, "<dur>")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    const excerpt = cleanOut.length > 400 ? `${cleanOut.slice(0, 200)} ... ${cleanOut.slice(-200)}` : cleanOut;
    return `verify:${failedVerify.command.trim().toLowerCase()}:${failedVerify.exitCode ?? "null"}:${excerpt}`;
  }
  const blocking = verdict.findings
    .filter((finding) => finding.severity === "blocking")
    .map((finding) => `${finding.location.trim().toLowerCase()}|${finding.problem.replace(/\s+/g, " ").trim().toLowerCase()}`)
    .sort();
  return blocking.length > 0 ? `review:${blocking.join("\n")}` : "";
}

/**
 * Detects zero-progress A->B->A git tree oscillation or consecutive identical blocking failures across fix rounds
 * so non-converging tasks stop early instead of wasting remaining `fixRounds`.
 */
export class FixLoopTracker {
  private readonly seenTrees = new Map<string, number>();
  private lastFingerprint: string | null = null;

  record(treeHash: string, fingerprint: string, round: number): LoopBreak | null {
    if (treeHash && this.seenTrees.has(treeHash)) {
      return { kind: "oscillation", firstRound: this.seenTrees.get(treeHash)! };
    }
    if (treeHash) this.seenTrees.set(treeHash, round);
    if (fingerprint !== "" && this.lastFingerprint === fingerprint) {
      return { kind: "stagnation" };
    }
    this.lastFingerprint = fingerprint || null;
    return null;
  }

  reset(): void {
    this.seenTrees.clear();
    this.lastFingerprint = null;
  }
}
