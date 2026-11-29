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
import { stripAccents } from "../shared/format";
import type { Profile } from "../shared/settings";
import { hostQueries } from "./catalog";
import { useText } from "./i18n";

/** Builds a profile from what the host's providers actually offer: models, reasoning levels, modes. */
export function ProfileForm({ existingIds, onAdd }: { existingIds: ReadonlySet<string>; onAdd(profile: Profile): void }) {
  const paseo = usePaseo();
  const { t } = useText();
  const labelInput = useRef<SettingsInputHandle>(null);
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [thinking, setThinking] = useState("");
  const [writeMode, setWriteMode] = useState("");
  const [readMode, setReadMode] = useState("");
  const [label, setLabel] = useState("");

  const providers = useQuery(hostQueries.available(paseo));
  const models = useQuery({ ...hostQueries.models(paseo, provider), enabled: provider !== "" });
  const modes = useQuery({ ...hostQueries.modes(paseo, provider), enabled: provider !== "" });
  const selectedModel = models.data?.find((entry) => entry.id === model);
  const modeOptions = [
    { label: t("profileForm.automatic"), value: "" },
    ...(modes.data ?? []).map((mode) => ({ label: mode.label, value: mode.id })),
  ];
  const placeholder = (loading: boolean) => ({ label: loading ? t("profileForm.loading") : t("profileForm.choose"), value: "" });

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
    <SettingsSection title={t("profileForm.title")} info={t("profileForm.info")}>
      <SettingsCard>
        <SettingsSelect
          label={t("profileForm.provider")}
          value={provider}
          options={[
            placeholder(providers.isLoading),
            ...(providers.data ?? []).map((entry) => ({ label: entry.provider, value: entry.provider })),
          ]}
          onValueChange={chooseProvider}
        />
        <SettingsSelect
          label={t("profileForm.model")}
          disabled={provider === ""}
          value={model}
          options={[
            placeholder(models.isLoading),
            ...(models.data ?? []).map((entry) => ({ label: entry.label, value: entry.id })),
          ]}
          onValueChange={(next) => {
            setModel(next);
            setThinking("");
          }}
        />
        {selectedModel?.thinkingOptions?.length ? (
          <SettingsSelect
            label={t("profileForm.thinking")}
            value={thinking}
            options={[
              { label: t("profileForm.default"), value: "" },
              ...selectedModel.thinkingOptions.map((option) => ({ label: option.label, value: option.id })),
            ]}
            onValueChange={setThinking}
          />
        ) : null}
        {provider !== "" ? (
          <SettingsSelect label={t("profileForm.writeMode")} value={writeMode} options={modeOptions} onValueChange={setWriteMode} />
        ) : null}
        {provider !== "" ? (
          <SettingsSelect
            label={t("profileForm.readMode")}
            value={readMode}
            options={modeOptions}
            onValueChange={setReadMode}
          />
        ) : null}
        <SettingsInput
          ref={labelInput}
          label={t("profileForm.name")}
          placeholder={selectedModel?.label ?? t("profileForm.namePlaceholder")}
          onChangeText={setLabel}
        />
        <SettingsAction
          label={t("profileForm.addLabel")}
          actionLabel={t("profileForm.add")}
          disabled={provider === "" || model === ""}
          onPress={add}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

function uniqueId(name: string, existing: ReadonlySet<string>): string {
  const base =
    stripAccents(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^[^a-z]+|-+$/g, "") || "profile";
  let id = base;
  for (let suffix = 2; existing.has(id); suffix += 1) id = `${base}-${suffix}`;
  return id;
}
