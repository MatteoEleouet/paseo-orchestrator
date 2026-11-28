import { z } from "zod";
import { parseAgentJson, type ParseResult } from "./json";

export const FindingSchema = z.object({
  severity: z.enum(["bloquant", "mineur"]),
  location: z.string(),
  problem: z.string().min(1),
  fix: z.string(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const VerdictSchema = z.object({
  verdict: z.enum(["OK", "A_CORRIGER"]),
  findings: z.array(FindingSchema).default([]),
});
export type Verdict = z.infer<typeof VerdictSchema>;

/**
 * A verdict blocks the merge when it holds a blocking finding, or when it asks for changes without
 * saying which. Minor findings alone do not block.
 */
export function isBlocking(verdict: Verdict): boolean {
  return (
    verdict.findings.some((finding) => finding.severity === "bloquant") ||
    (verdict.verdict === "A_CORRIGER" && verdict.findings.length === 0)
  );
}

export function parseVerdict(text: string): ParseResult<Verdict> {
  return parseAgentJson(VerdictSchema, text);
}
