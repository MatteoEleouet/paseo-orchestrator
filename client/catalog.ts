import { usePaseo } from "@getpaseo/plugin/client";
import { useQueries, useQuery } from "@tanstack/react-query";
import { errorMessage } from "../shared/format";
import { findModel, pickReadOnlyMode, type Access, type ModeInfo } from "../shared/provider";
import { modelRef, parseModelRef, resolveProfile, type Profile } from "../shared/settings";
import { useText } from "./i18n";

/** A model a role can switch to, as the team editor shows it. */
export interface ModelOption {
  id: string;
  label: string;
  /** Second line: the model id, what the option stands for, or why it cannot run. */
  detail: string;
  /** The provider's name, or the profiles group, which the menu lists the option under. */
  group?: string;
  /** Listed but not selectable, such as a model whose provider this host cannot run. */
  disabled?: boolean;
}

export interface ThinkingLevel {
  id: string;
  label: string;
}

type Paseo = ReturnType<typeof usePaseo>;

const CATALOG_STALE_MS = 5 * 60_000;

/**
 * What the plugin asks the host about its providers, one definition per question: every screen that
 * asks shares the answer.
 */
export const hostQueries = {
  available: (paseo: Paseo) => ({
    queryKey: ["orchestrator", "providers"],
    staleTime: CATALOG_STALE_MS,
    queryFn: async () => (await paseo.providers.listAvailable()).providers.filter((entry) => entry.available),
  }),
  labels: (paseo: Paseo) => ({
    queryKey: ["orchestrator", "provider-labels"],
    staleTime: CATALOG_STALE_MS,
    queryFn: async () => {
      const { entries } = await paseo.providers.snapshot();
      return new Map(entries.flatMap((entry) => (entry.label ? [[entry.provider, entry.label] as const] : [])));
    },
  }),
  models: (paseo: Paseo, provider: string) => ({
    queryKey: ["orchestrator", "models", provider],
    staleTime: CATALOG_STALE_MS,
    queryFn: async () => (await paseo.providers.listModels(provider)).models ?? [],
  }),
  modes: (paseo: Paseo, provider: string) => ({
    queryKey: ["orchestrator", "modes", provider],
    staleTime: CATALOG_STALE_MS,
    queryFn: async () => (await paseo.providers.listModes(provider)).modes ?? [],
  }),
};

/** A provider's models on this host. */
export function useModels(provider: string | null | undefined) {
  const paseo = usePaseo();
  return useQuery({ ...hostQueries.models(paseo, provider ?? ""), enabled: Boolean(provider) });
}

/** The reasoning levels a model offers on this host; empty while loading and for a model without levels. */
export function useThinkingLevels(provider: string | null | undefined, model: string | null | undefined): ThinkingLevel[] {
  const models = useModels(provider);
  const { t } = useText();
  const levels = (model && findModel(models.data ?? [], model)?.thinkingOptions) || [];
  // Providers name their levels in English; the common ones read in the app's language.
  return levels.map((level) => {
    const known = KNOWN_LEVELS.find((id) => id === level.id.toLowerCase());
    return known ? { ...level, label: t(`level.${known}`) } : level;
  });
}

const KNOWN_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "auto"] as const;

/** Options of a reasoning picker; the empty value keeps the profile's own level. */
export function useThinkingChoices(levels: ThinkingLevel[], profileLevel: string | undefined): { value: string; label: string }[] {
  const { t } = useText();
  return [
    { value: "", label: profileLevel ? t("thinking.fromProfile", { level: profileLevel }) : t("thinking.default") },
    ...levels.map((level) => ({ value: level.id, label: level.label })),
  ];
}

/** The providers of this host: which can run an agent now, and the name each goes by. */
export interface Providers {
  /** Null until the host answered. */
  available: Set<string> | null;
  labels: ReadonlyMap<string, string>;
  /** Why the host could not list its providers, if it could not. */
  error: string | null;
}

export function useProviders(): Providers {
  const paseo = usePaseo();
  const available = useQuery(hostQueries.available(paseo));
  const labels = useQuery(hostQueries.labels(paseo));
  return {
    available: available.data ? new Set(available.data.map((entry) => entry.provider)) : null,
    labels: labels.data ?? new Map(),
    error: available.error ? errorMessage(available.error) : null,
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
      ...hostQueries.modes(paseo, provider),
      select: (modes: ModeInfo[]) => pickReadOnlyMode(modes, provider) ?? null,
    })),
  });
  return new Map(
    providers.flatMap((provider, index) => {
      const data = results[index]?.data;
      return data === undefined ? [] : [[provider, data] as const];
    }),
  );
}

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
  /** How a role's stored choice reads, including one that matches nothing on this host any more. */
  describeRef(ref: string): ModelOption;
  /** Underlying `provider/model` ref for deduplicating profiles against bare host models. */
  canonicalRef(ref: string): string;
  /** True while the host has not listed its providers or their models yet. */
  loading: boolean;
  /** Why the models could not be listed, if they could not. */
  error: string | null;
}

export function useModelCatalog(profiles: readonly Profile[]): ModelCatalog {
  const paseo = usePaseo();
  const { t } = useText();
  const providers = useProviders();
  const ids = providers.available ? [...providers.available] : [];
  const lists = useQueries({ queries: ids.map((provider) => hostQueries.models(paseo, provider)) });
  const readOnly = useReadOnlyModes(ids);
  const listError = lists.find((list) => list.error)?.error;
  const models = new Map(
    ids.map((provider, index) => [provider, (lists[index]?.data ?? []).filter((entry) => entry.isSelectable !== false)]),
  );
  const group = (provider: string) => providers.labels.get(provider) ?? provider;
  const modelGroup = (provider: string, modelId: string) =>
    provider === "opencode" && modelId.startsWith("openrouter/") ? "OpenRouter" : group(provider);
  const fits = (provider: string, access: Access) => access === "write" || Boolean(readOnly.get(provider));

  const describe = (profile: Profile): ModelOption => {
    const runnable = canRun(providers, profile.provider);
    const model = runnable ? profile.model : t("editor.unavailable", { model: profile.model });
    if (!parseModelRef(profile.id)) {
      const thinking = profile.thinking && t("editor.reasoning", { level: profile.thinking });
      return {
        id: profile.id,
        label: profile.label,
        detail: [group(profile.provider), model, thinking].filter(Boolean).join(" · "),
        group: t("editor.profiles"),
        disabled: !runnable,
      };
    }
    const listed = findModel(models.get(profile.provider) ?? [], profile.model);
    return {
      id: modelRef(profile.provider, listed?.id ?? profile.model),
      label: listed?.label ?? profile.model,
      detail: model,
      group: modelGroup(profile.provider, listed?.id ?? profile.model),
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
            group: modelGroup(provider, entry.id),
          })),
        ),
    ],
    note: (access) => {
      if (access === "write") return undefined;
      // Null once the host answered that the provider has no read-only mode.
      const missing = ids.filter((provider) => readOnly.get(provider) === null && (models.get(provider)?.length ?? 0) > 0);
      if (missing.length === 0) return undefined;
      return t("editor.noReadOnly", { count: missing.length, providers: missing.map(group).join(", ") });
    },
    describe,
    describeRef: (ref) => {
      const profile = resolveProfile(profiles, ref);
      return profile ? describe(profile) : { id: ref, label: ref, detail: t("editor.unresolved") };
    },
    canonicalRef: (ref) => {
      const profile = resolveProfile(profiles, ref);
      return profile ? modelRef(profile.provider, profile.model) : ref;
    },
    loading: (providers.available === null && providers.error === null) || lists.some((list) => list.isLoading),
    error: providers.error ?? (listError ? errorMessage(listError) : null),
  };
}
