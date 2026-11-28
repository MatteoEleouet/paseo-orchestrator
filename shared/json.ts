import type { ZodType } from "zod";

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Reads the JSON an agent returned in its final message: the last ```json block, or the outermost
 * object when the agent answered with bare JSON.
 */
export function extractJson(text: string): unknown {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
  const candidate =
    blocks.length > 0 ? blocks[blocks.length - 1][1] : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(candidate);
}

export function parseAgentJson<T>(schema: ZodType<T>, text: string): ParseResult<T> {
  let raw: unknown;
  try {
    raw = extractJson(text);
  } catch {
    return { ok: false, error: "la réponse ne contient pas de JSON lisible" };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues.map((issue) => `${issue.path.join(".") || "racine"} : ${issue.message}`).join(" ; "),
    };
  }
  return { ok: true, value: parsed.data };
}
