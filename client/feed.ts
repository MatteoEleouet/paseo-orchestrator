/** What a worker did last, as the team panel shows it: pure, so it reads the same in tests. */

/** The latest entries of a feed, after merging the provider's streamed chunks. */
export const FEED_ITEMS = 12;
const TEXT_LIMIT = 700;

export type FeedItem =
  | { kind: "reasoning" | "message" | "error" | "notice"; text: string }
  | { kind: "tool"; name: string; status: string };

type TimelineItem = { type: string; text?: string; name?: string; status?: string; message?: string };

/**
 * The provider streams text in chunks: consecutive chunks of one kind make one line. Only the latest lines are
 * kept, each cut to a readable length; the prompts the orchestrator sent are left out.
 */
export function feedOf(entries: readonly TimelineItem[]): FeedItem[] {
  const lines: FeedItem[] = [];
  for (const entry of entries) {
    const last = lines.at(-1);
    if (entry.type === "reasoning" || entry.type === "assistant_message") {
      const kind = entry.type === "reasoning" ? "reasoning" : "message";
      const text = entry.text ?? "";
      if (last && last.kind === kind) last.text += text;
      else lines.push({ kind, text });
    } else if (entry.type === "tool_call") {
      lines.push({ kind: "tool", name: entry.name ?? "?", status: entry.status ?? "" });
    } else if (entry.type === "error") {
      lines.push({ kind: "error", text: entry.message ?? "" });
    } else if (entry.type === "notification") {
      lines.push({ kind: "notice", text: entry.message ?? "" });
    }
  }
  return lines
    .filter((line) => line.kind === "tool" || line.text.trim() !== "")
    .slice(-FEED_ITEMS)
    .map((line) => (line.kind === "tool" ? line : { ...line, text: shortened(line.text.trim()) }));
}

function shortened(text: string): string {
  return text.length > TEXT_LIMIT ? `…${text.slice(-TEXT_LIMIT)}` : text;
}
