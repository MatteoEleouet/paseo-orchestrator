import { z } from "zod";

/** The languages the plugin speaks; anything else falls back to English. */
export const LocaleSchema = z.enum(["en", "fr"]);
export type Locale = z.infer<typeof LocaleSchema>;

/** The plugin's language for an app locale such as `fr-FR`. */
export function localeOf(tag: string | null | undefined): Locale {
  return tag?.toLowerCase().startsWith("fr") ? "fr" : "en";
}
