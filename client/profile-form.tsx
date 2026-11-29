import { usePaseo } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  type SettingsInputHandle,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { Profile } from "../shared/settings";

const DEFAULT_OPTION = { label: "Par défaut", value: "" };
const AUTO_MODE_OPTION = { label: "Choisi automatiquement", value: "" };

/** Builds a profile from what the host's providers actually offer: models, reasoning levels, modes. */
export function ProfileForm({ existingIds, onAdd }: { existingIds: ReadonlySet<string>; onAdd(profile: Profile): void }) {
  const paseo = usePaseo();
  const labelInput = useRef<SettingsInputHandle>(null);
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [thinking, setThinking] = useState("");
  const [writeMode, setWriteMode] = useState("");
  const [readMode, setReadMode] = useState("");
  const [label, setLabel] = useState("");

  const providers = useQuery({
    queryKey: ["orchestrator", "providers"],
    queryFn: async () => (await paseo.providers.listAvailable()).providers.filter((entry) => entry.available),
  });
  const models = useQuery({
    queryKey: ["orchestrator", "models", provider],
    enabled: provider !== "",
    queryFn: async () => (await paseo.providers.listModels(provider)).models ?? [],
  });
  const modes = useQuery({
    queryKey: ["orchestrator", "modes", provider],
    enabled: provider !== "",
    queryFn: async () => (await paseo.providers.listModes(provider)).modes ?? [],
  });
  const selectedModel = models.data?.find((entry) => entry.id === model);
  const modeOptions = [AUTO_MODE_OPTION, ...(modes.data ?? []).map((mode) => ({ label: mode.label, value: mode.id }))];

  function chooseProvider(next: string) {
    setProvider(next);
    setModel("");
    setThinking("");
    setWriteMode("");
    setReadMode("");
  }

  function add() {
    const name = label.trim() || selectedModel?.label || model;
    onAdd({
      id: uniqueId(name, existingIds),
      label: name,
      provider,
      model,
      thinking: thinking || undefined,
      writeMode: writeMode || undefined,
      readMode: readMode || undefined,
    });
    chooseProvider("");
    setLabel("");
    labelInput.current?.replaceText("");
  }

  return (
    <SettingsSection
      title="Ajouter un profil"
      info="Laisse les modes sur « Choisi automatiquement » : il prend le mode plan pour le planificateur et le relecteur, et un mode auto relu pour l'implémenteur."
    >
      <SettingsCard>
        <SettingsSelect
          label="Fournisseur"
          value={provider}
          options={[
            { label: providers.isLoading ? "Chargement…" : "Choisir", value: "" },
            ...(providers.data ?? []).map((entry) => ({ label: entry.provider, value: entry.provider })),
          ]}
          onValueChange={chooseProvider}
        />
        <SettingsSelect
          label="Modèle"
          disabled={provider === ""}
          value={model}
          options={[
            { label: models.isLoading ? "Chargement…" : "Choisir", value: "" },
            ...(models.data ?? []).map((entry) => ({ label: entry.label, value: entry.id })),
          ]}
          onValueChange={(next) => {
            setModel(next);
            setThinking("");
          }}
        />
        {selectedModel?.thinkingOptions?.length ? (
          <SettingsSelect
            label="Réflexion"
            value={thinking}
            options={[DEFAULT_OPTION, ...selectedModel.thinkingOptions.map((option) => ({ label: option.label, value: option.id }))]}
            onValueChange={setThinking}
          />
        ) : null}
        {provider !== "" ? (
          <SettingsSelect label="Mode écriture (implémenteur)" value={writeMode} options={modeOptions} onValueChange={setWriteMode} />
        ) : null}
        {provider !== "" ? (
          <SettingsSelect
            label="Mode lecture seule (planificateur, relecteur)"
            value={readMode}
            options={modeOptions}
            onValueChange={setReadMode}
          />
        ) : null}
        <SettingsInput
          ref={labelInput}
          label="Nom affiché"
          placeholder={selectedModel?.label ?? "Mon profil"}
          onChangeText={setLabel}
        />
        <SettingsAction label="Ajouter ce profil" actionLabel="Ajouter" disabled={provider === "" || model === ""} onPress={add} />
      </SettingsCard>
    </SettingsSection>
  );
}

function uniqueId(name: string, existing: ReadonlySet<string>): string {
  const base =
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^[^a-z]+|-+$/g, "") || "profil";
  let id = base;
  for (let suffix = 2; existing.has(id); suffix += 1) id = `${base}-${suffix}`;
  return id;
}
