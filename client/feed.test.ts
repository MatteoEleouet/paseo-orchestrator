import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FEED_ITEMS, feedOf } from "./feed";

describe("feedOf", () => {
  it("merges streamed chunks into lines, keeps tools and errors, drops the prompt", () => {
    const feed = feedOf([
      { type: "user_message", text: "Implement the task" },
      { type: "reasoning", text: "Reading the " },
      { type: "reasoning", text: "router first." },
      { type: "tool_call", name: "Read", status: "completed" },
      { type: "assistant_message", text: "Done: " },
      { type: "assistant_message", text: "tests pass." },
      { type: "tool_call", name: "Bash", status: "running" },
      { type: "error", message: "quota" },
    ]);
    assert.deepEqual(feed, [
      { kind: "reasoning", text: "Reading the router first." },
      { kind: "tool", name: "Read", status: "completed" },
      { kind: "message", text: "Done: tests pass." },
      { kind: "tool", name: "Bash", status: "running" },
      { kind: "error", text: "quota" },
    ]);
  });

  it("keeps only the latest lines, each cut to a readable length", () => {
    const many = Array.from({ length: 40 }, (_, index) => ({ type: "tool_call", name: `t${index}`, status: "completed" }));
    const feed = feedOf([...many, { type: "assistant_message", text: "x".repeat(2_000) }]);
    assert.equal(feed.length, FEED_ITEMS);
    const last = feed.at(-1);
    assert.ok(last && last.kind === "message" && last.text.length < 800 && last.text.startsWith("…"));
  });
});
