import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineTranslations } from "@getpaseo/plugin/client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { en, fr } from "./messages";

// Paseo's own translation runtime, as the app runs it: it rejects malformed resources and placeholders.
const text = defineTranslations({ resources: { en, fr } });
const runtimeIn = (locale: string) => new PluginTranslationRuntime({ getLocale: () => locale, subscribe: () => () => {} });

/** Every key of a resource, with plural keys named by their base. */
function keysOf(resource: object, prefix = ""): string[] {
  return Object.entries(resource).flatMap(([key, value]) =>
    typeof value === "string" ? [`${prefix}${key.replace(/_(one|other)$/, "")}`] : keysOf(value, `${prefix}${key}.`),
  );
}

describe("translations", () => {
  it("renders every text in both languages, with its placeholders filled", () => {
    const values = { count: 2, role: "r", model: "m", mode: "m", level: "l", path: "p", providers: "p", provider: "p", error: "e" };
    for (const locale of ["en", "fr"]) {
      const runtime = runtimeIn(locale);
      for (const key of new Set(keysOf(en))) {
        const rendered = runtime.t(text, key as never, {
          ...values,
          branch: "b",
          base: "b",
          label: "l",
          state: "s",
          round: 1,
          merged: 1,
          tokens: "1 k",
          used: "500",
          limit: "1 k",
          done: 2,
          total: 3,
          share: 80,
          steps: "Plan → Code",
          name: "Rapide",
          check: "c",
          reason: "r",
          slot: "api",
          title: "t",
        } as never);
        assert.ok(rendered !== "" && !rendered.includes("{{"), `${locale} ${key}: ${rendered}`);
      }
    }
  });

  it("counts in each language's way", () => {
    assert.equal(runtimeIn("en").t(text, "run.cleaned", { count: 1 }), "1 workspace archived; branches stay.");
    assert.equal(runtimeIn("fr").t(text, "run.cleaned", { count: 2 }), "2 espaces de travail archivés, les branches restent.");
    assert.match(runtimeIn("fr-FR").t(text, "editor.noReadOnly", { count: 1, providers: "Codex" }), /^Codex n'a pas/);
  });
});
