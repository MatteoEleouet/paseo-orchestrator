import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import { localeOf, type Locale } from "../shared/locale";
import { en, fr } from "./messages";

export const text = defineTranslations({ resources: { en, fr } });

export type Translate = ReturnType<typeof useText>["t"];

/** The app's texts in its language, and that language as the daemon names it. */
export function useText(): { t: ReturnType<typeof useTranslation<typeof en>>["t"]; locale: Locale } {
  const { t, locale } = useTranslation(text);
  return { t, locale: localeOf(locale) };
}
