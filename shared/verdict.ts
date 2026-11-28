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

export function parseVerdict(text: string): ParseResult<Verdict> {
  return parseAgentJson(VerdictSchema, text);
}
