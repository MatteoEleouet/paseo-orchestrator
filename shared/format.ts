/** An error as one readable line, whatever was thrown. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Zod issues as one line people can act on: where, then what. */
export function formatIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  return issues.map((issue) => `${issue.path.map(String).join(".") || "racine"} : ${issue.message}`).join(" ; ");
}

/** Text without its accents, so « équipe » matches « equipe » and slugs stay ASCII. */
export function stripAccents(text: string): string {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}
