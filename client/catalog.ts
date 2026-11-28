import { usePaseo } from "@getpaseo/plugin/client";
import { useQueries, useQuery } from "@tanstack/react-query";
import { pickMode } from "../shared/modes";
import type { Profile } from "../shared/settings";
import type { ModelOption } from "./team-editor";

const CATALOG_STALE_MS = 5 * 60_000;

export interface ThinkingLevel {
  id: string;
  label: string;
}

/** A provider's models on this host, cached across Neon's screens. */
export function useModels(provider: string | null | undefined) {
  const paseo = usePaseo();
  return useQuery({
    queryKey: ["neon", "models", provider],
    enabled: Boolean(provider),
    staleTime: CATALOG_STALE_MS,
    queryFn: async () => (await paseo.providers.listModels(provider ?? "")).models ?? [],
  });
}

/** The reasoning levels a model offers on this host; empty while loading and for a model without levels. */
export function useThinkingLevels(provider: string | null | undefined, model: string | null | undefined): ThinkingLevel[] {
  const models = useModels(provider);
  const entry = models.data?.find((candidate) => candidate.id === model || (model && candidate.aliases?.includes(model)));
  return entry?.thinkingOptions ?? [];
}

/** Options of a reasoning picker; the empty value keeps the profile's own level. */
export function thinkingChoices(levels: ThinkingLevel[], profileLevel: string | undefined): { value: string; label: string }[] {
  return [
    { value: "", label: profileLevel ? `Du profil (${profileLevel})` : "Par défaut" },
    ...levels.map((level) => ({ value: level.id, label: level.label })),
  ];
}

/** Providers that can run an agent on this host now. */
export function useAvailableProviders(): Set<string> | null {
  const paseo = usePaseo();
  const providers = useQuery({
    queryKey: ["neon", "providers"],
    staleTime: CATALOG_STALE_MS,
    queryFn: async () => (await paseo.providers.listAvailable()).providers.filter((entry) => entry.available),
  });
  return providers.data ? new Set(providers.data.map((entry) => entry.provider)) : null;
}

/** Each provider's read-only mode, which a planner must run in; null for a provider without one. */
export function useReadOnlyModes(providers: readonly string[]): Map<string, string | null> {
  const paseo = usePaseo();
  const results = useQueries({
    queries: providers.map((provider) => ({
      queryKey: ["neon", "read-mode", provider],
      staleTime: CATALOG_STALE_MS,
      queryFn: async () => pickMode((await paseo.providers.listModes(provider)).modes ?? [], "read") ?? null,
    })),
  });
  return new Map(
    providers.flatMap((provider, index) => {
      const data = results[index]?.data;
      return data === undefined ? [] : [[provider, data] as const];
    }),
  );
}

/** A profile as the team editor shows it. */
export function profileOption(profile: Profile, available: Set<string> | null): ModelOption {
  const runnable = !available || available.has(profile.provider);
  return {
    id: profile.id,
    label: profile.label,
    detail: runnable ? `${profile.provider} · ${profile.model}` : `${profile.provider} indisponible sur cet hôte`,
  };
}
