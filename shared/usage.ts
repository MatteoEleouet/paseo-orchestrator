import { z } from "zod";

/** Tokens a role's turns sent to their model, and how many of them the provider served from its prompt cache. */
export const RoleUsageSchema = z.object({
  /** The whole prompt of each turn, cached part included. */
  promptTokens: z.number().nonnegative(),
  cachedTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
});
export type RoleUsage = z.infer<typeof RoleUsageSchema>;

export const RunUsageSchema = z.object({
  planner: RoleUsageSchema.optional(),
  implementer: RoleUsageSchema.optional(),
  reviewer: RoleUsageSchema.optional(),
});
export type RunUsage = z.infer<typeof RunUsageSchema>;

/** An agent's usage as Paseo reports it after a turn. */
export interface UsageSnapshot {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
}

/**
 * How each provider counts, which Paseo passes on as it is. `cumulative`: totals of the whole conversation
 * rather than of the last turn. `inputHasCached`: the input count already includes the cached tokens.
 * Measured on 2026-11-30 for opencode, mistral-vibe and antigravity; read in Paseo's sources for claude and
 * codex. A provider missing here is not measured rather than measured wrong.
 */
const PROVIDER_COUNTING: Record<string, { cumulative: boolean; inputHasCached: boolean }> = {
  opencode: { cumulative: true, inputHasCached: false },
  "mistral-vibe": { cumulative: true, inputHasCached: true },
  antigravity: { cumulative: false, inputHasCached: false },
  claude: { cumulative: false, inputHasCached: false },
  codex: { cumulative: false, inputHasCached: true },
};

/**
 * What one turn sent, from the agent's usage after it and the usage seen after its previous turn. Null when
 * the provider's counting is unknown, or when the agent reported nothing new: Paseo keeps the last usage
 * when a turn ends without any.
 */
export function turnUsage(provider: string, previous: UsageSnapshot | null, current: UsageSnapshot | null): RoleUsage | null {
  const counting = PROVIDER_COUNTING[provider];
  if (!counting || current?.inputTokens === undefined) return null;
  if (previous && sameCounts(previous, current)) return null;
  let input = current.inputTokens;
  let cached = current.cachedInputTokens ?? 0;
  let output = current.outputTokens ?? 0;
  if (counting.cumulative && previous?.inputTokens !== undefined) {
    const deltas = [input - previous.inputTokens, cached - (previous.cachedInputTokens ?? 0), output - (previous.outputTokens ?? 0)];
    // Totals that went down started over: they count this conversation from scratch.
    if (deltas.every((delta) => delta >= 0)) [input, cached, output] = deltas;
  }
  return { promptTokens: counting.inputHasCached ? input : input + cached, cachedTokens: cached, outputTokens: output };
}

function sameCounts(a: UsageSnapshot, b: UsageSnapshot): boolean {
  return a.inputTokens === b.inputTokens && a.cachedInputTokens === b.cachedInputTokens && a.outputTokens === b.outputTokens;
}

export function addUsage(total: RoleUsage | undefined, turn: RoleUsage): RoleUsage {
  return {
    promptTokens: (total?.promptTokens ?? 0) + turn.promptTokens,
    cachedTokens: (total?.cachedTokens ?? 0) + turn.cachedTokens,
    outputTokens: (total?.outputTokens ?? 0) + turn.outputTokens,
  };
}

/** A token count to read at a glance: 840, 12 k, 1.4 M. */
export function compactCount(count: number): string {
  if (count < 1_000) return String(count);
  if (count < 1_000_000) return `${Math.round(count / 1_000)} k`;
  return `${(count / 1_000_000).toFixed(1)} M`;
}

/** The share of the prompt served from cache, as a whole percentage; null before any prompt. */
export function cachedShare(usage: RoleUsage): number | null {
  return usage.promptTokens > 0 ? Math.round((100 * Math.min(usage.cachedTokens, usage.promptTokens)) / usage.promptTokens) : null;
}

/** Total billable tokens for one role (`promptTokens` already includes `cachedTokens`). */
export function roleTotalTokens(usage: RoleUsage | undefined): number {
  return usage ? usage.promptTokens + usage.outputTokens : 0;
}

/** Total tokens recorded across every role in a run. */
export function runTotalTokens(usage: RunUsage | undefined): number {
  if (!usage) return 0;
  return roleTotalTokens(usage.planner) + roleTotalTokens(usage.implementer) + roleTotalTokens(usage.reviewer);
}
