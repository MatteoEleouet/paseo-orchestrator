import { z } from "zod";
import { parseAgentJson, type ParseResult } from "./json";

/** Verdicts saved before the plugin spoke English used French words; they still read. */
const LEGACY_WORDS: Record<string, string> = { A_CORRIGER: "CHANGES_REQUESTED", bloquant: "blocking", mineur: "minor" };
const withLegacyWords = (value: unknown) => (typeof value === "string" ? (LEGACY_WORDS[value] ?? value) : value);

export const FindingSchema = z.object({
  severity: z.preprocess(withLegacyWords, z.enum(["blocking", "minor"])),
  location: z.string(),
  problem: z.string().min(1),
  fix: z.string(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const VerdictSchema = z.object({
  verdict: z.preprocess(withLegacyWords, z.enum(["OK", "CHANGES_REQUESTED"])),
  findings: z.array(FindingSchema).default([]),
});
export type Verdict = z.infer<typeof VerdictSchema>;

/**
 * A verdict blocks the merge when it holds a blocking finding, or when it asks for changes without
 * saying which. Minor findings alone do not block.
 */
export function isBlocking(verdict: Verdict): boolean {
  return (
    verdict.findings.some((finding) => finding.severity === "blocking") ||
    (verdict.verdict === "CHANGES_REQUESTED" && verdict.findings.length === 0)
  );
}

export function parseVerdict(text: string): ParseResult<Verdict> {
  return parseAgentJson(VerdictSchema, text);
}
