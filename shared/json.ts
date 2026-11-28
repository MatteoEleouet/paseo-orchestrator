import type { ZodType } from "zod";

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Every place JSON may sit in an agent's final message, most likely first: fenced blocks from the
 * last one up, then balanced top-level objects from the last one up. Balanced scanning survives
 * fences inside JSON strings, which planners write in their instructions.
 */
export function jsonCandidates(text: string): string[] {
  const fenced = [...text.matchAll(/```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/g)].map((match) => match[1]);
  return [...fenced.reverse(), ...balancedObjects(text).reverse()];
}

function balancedObjects(text: string): string[] {
  const objects: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"' && depth > 0) {
      inString = true;
    } else if (char === "{") {
      if (depth === 0) start = index;
      depth += 1;
    } else if (char === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0) objects.push(text.slice(start, index + 1));
    }
  }
  return objects;
}

/** The first candidate that is valid JSON and matches the schema; otherwise the most useful error. */
export function parseAgentJson<T>(schema: ZodType<T>, text: string): ParseResult<T> {
  let error = "la réponse ne contient pas de JSON lisible";
  for (const candidate of jsonCandidates(text)) {
    let raw: unknown;
    try {
      raw = JSON.parse(candidate);
    } catch {
      continue;
    }
    const parsed = schema.safeParse(raw);
    if (parsed.success) return { ok: true, value: parsed.data };
    error = parsed.error.issues.map((issue) => `${issue.path.join(".") || "racine"} : ${issue.message}`).join(" ; ");
  }
  return { ok: false, error };
}
