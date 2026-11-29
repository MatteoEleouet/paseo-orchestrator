import { usePaseo } from "@getpaseo/plugin/client";
import { useQueries, useQuery } from "@tanstack/react-query";
import { pickMode, type Access } from "../shared/provider";
import { modelRef, parseModelRef, type Profile } from "../shared/settings";

/** A model a role can switch to, as the team editor shows it. */
export interface ModelOption {
  id: string;
  label: string;
  /** Second line: the model id, what the option stands for, or why it cannot run. */
  detail: string;
  /** The provider's name, which the menu lists the option under. */
  group?: string;
  /** Listed but not selectable, such as a model whose provider this host cannot run. */
  disabled?: boolean;
}

const CATALOG_STALE_MS = 5 * 60_000;

export interface ThinkingLevel {
  id: string;
  label: string;
}

/** A provider's models on this host, cached across the plugin's screens. */
export function useModels(provider: string | null | undefined) {
  const paseo = usePaseo();
  return useQuery({
    queryKey: ["orchestrator", "models", provider],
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

/** The providers of this host: which can run an agent now, and the name each goes by. */
export interface Providers {
  /** Null until the host answered. */
  available: Set<string> | null;
  labels: ReadonlyMap<string, string>;
}

export function useProviders(): Providers {
  const paseo = usePaseo();
  const available = useQuery({
    queryKey: ["orchestrator", "providers"],
    staleTime: CATALOG_STALE_MS,
    queryFn: async () => (await paseo.providers.listAvailable()).providers.filter((entry) => entry.available),
  });
  const labels = useQuery({
    queryKey: ["orchestrator", "provider-labels"],
    staleTime: CATALOG_STALE_MS,
    queryFn: async () =>
      new Map((await paseo.providers.snapshot()).entries.flatMap((entry) => (entry.label ? [[entry.provider, entry.label] as const] : []))),
  });
  return {
    available: available.data ? new Set(available.data.map((entry) => entry.provider)) : null,
    labels: labels.data ?? new Map(),
  };
}

/** Whether this host can run the provider; true until the host answered. */
export function canRun(providers: Providers, provider: string): boolean {
  return !providers.available || providers.available.has(provider);
}

/** Each provider's read-only mode, which a planner must run in; null for a provider without one. */
export function useReadOnlyModes(providers: readonly string[]): Map<string, string | null> {
  const paseo = usePaseo();
  const results = useQueries({
    queries: providers.map((provider) => ({
      queryKey: ["orchestrator", "read-mode", provider],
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

type ModelEntry = NonNullable<ReturnType<typeof useModels>["data"]>[number];

/** Named profiles gather under this name, above the host's models. */
export const PROFILES_GROUP = "Profils";

/** The profiles and models of this host as the team editor offers them to a role. */
export interface ModelCatalog {
  /**
   * The named profiles, then every selectable model of an available provider. Read-only roles keep
   * the providers with a read-only mode, and the profiles that set one.
   */
  options(access: Access): ModelOption[];
  /** Why providers are missing from a read-only role's menu, when some are. */
  note(access: Access): string | undefined;
  /** How a profile reads in the editor; its id is what a role stores: the profile's, or `provider/model`. */
  describe(profile: Profile): ModelOption;
}

export function useModelCatalog(profiles: readonly Profile[]): ModelCatalog {
  const paseo = usePaseo();
  const providers = useProviders();
  const ids = providers.available ? [...providers.available] : [];
  // Same keys as useModels, so the menus and the reasoning sliders share one cache.
  const lists = useQueries({
    queries: ids.map((provider) => ({
      queryKey: ["orchestrator", "models", provider],
      staleTime: CATALOG_STALE_MS,
      queryFn: async () => (await paseo.providers.listModels(provider)).models ?? [],
    })),
  });
  const readOnly = useReadOnlyModes(ids);
  const models = new Map<string, ModelEntry[]>(
    ids.map((provider, index) => [provider, (lists[index]?.data ?? []).filter((entry) => entry.isSelectable !== false)]),
  );
  const group = (provider: string) => providers.labels.get(provider) ?? provider;
  const fits = (provider: string, access: Access) => access === "write" || Boolean(readOnly.get(provider));
  const describe = (profile: Profile): ModelOption => {
    const runnable = canRun(providers, profile.provider);
    const named = !parseModelRef(profile.id);
    const listed = models
      .get(profile.provider)
      ?.find((entry) => entry.id === profile.model || entry.aliases?.includes(profile.model));
    const model = runnable ? profile.model : `${profile.model} · indisponible sur cet hôte`;
    return named
      ? {
          id: profile.id,
          label: profile.label,
          detail: [group(profile.provider), model, profile.thinking && `réflexion ${profile.thinking}`].filter(Boolean).join(" · "),
          group: PROFILES_GROUP,
          disabled: !runnable,
        }
      : {
          id: modelRef(profile.provider, listed?.id ?? profile.model),
          label: listed?.label ?? profile.model,
          detail: model,
          group: group(profile.provider),
          disabled: !runnable,
        };
  };

  return {
    options: (access) => [
      // A profile of an unavailable provider stays listed, greyed, so the user sees why it is not there.
      ...profiles
        .filter((profile) => fits(profile.provider, access) || profile.readMode || !canRun(providers, profile.provider))
        .map(describe),
      ...ids
        .filter((provider) => fits(provider, access))
        .flatMap((provider) =>
          (models.get(provider) ?? []).map((entry) => ({
            id: modelRef(provider, entry.id),
            label: entry.label,
            detail: entry.id,
            group: group(provider),
          })),
        ),
    ],
    note: (access) => {
      if (access === "write") return undefined;
      // Null once the host answered that the provider has no read-only mode.
      const missing = ids.filter((provider) => readOnly.get(provider) === null && (models.get(provider)?.length ?? 0) > 0);
      if (missing.length === 0) return undefined;
      const names = missing.map(group).join(", ");
      return missing.length === 1
        ? `${names} n'a pas de mode lecture seule : il ne peut ni planifier ni relire.`
        : `${names} n'ont pas de mode lecture seule : ils ne peuvent ni planifier ni relire.`;
    },
    describe,
  };
}
