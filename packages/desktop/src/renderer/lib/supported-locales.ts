import type { ResolvedLocale } from "../../shared/contracts.js";

export interface SupportedLocaleDescriptor {
  readonly code: ResolvedLocale;
  readonly nativeName: string;
  readonly shortBadge: string;
}

/**
 * Lightweight 30-language metadata table (~1.8 KB) kept separate from the
 * 28-locale dictionary pack (`locales-30.ts`) so `en-US` and `zh-CN` sessions
 * never parse or allocate unused translation bundles on startup.
 */
export const SUPPORTED_LOCALES: readonly SupportedLocaleDescriptor[] = Object.freeze([
  { code: "en-US", nativeName: "English", shortBadge: "EN" },
  { code: "zh-CN", nativeName: "简体中文", shortBadge: "简中" },
  { code: "zh-TW", nativeName: "繁體中文", shortBadge: "繁中" },
  { code: "ja", nativeName: "日本語", shortBadge: "日本語" },
  { code: "ko", nativeName: "한국어", shortBadge: "한국어" },
  { code: "de", nativeName: "Deutsch", shortBadge: "DE" },
  { code: "fr", nativeName: "Français", shortBadge: "FR" },
  { code: "es", nativeName: "Español", shortBadge: "ES" },
  { code: "es-419", nativeName: "Español (Latinoamérica)", shortBadge: "ES-LA" },
  { code: "pt-BR", nativeName: "Português (Brasil)", shortBadge: "PT-BR" },
  { code: "ru", nativeName: "Русский", shortBadge: "RU" },
  { code: "it", nativeName: "Italiano", shortBadge: "IT" },
  { code: "nl", nativeName: "Nederlands", shortBadge: "NL" },
  { code: "pl", nativeName: "Polski", shortBadge: "PL" },
  { code: "tr", nativeName: "Türkçe", shortBadge: "TR" },
  { code: "vi", nativeName: "Tiếng Việt", shortBadge: "VI" },
  { code: "th", nativeName: "ไทย", shortBadge: "TH" },
  { code: "id", nativeName: "Bahasa Indonesia", shortBadge: "ID" },
  { code: "ms", nativeName: "Bahasa Melayu", shortBadge: "MS" },
  { code: "fil", nativeName: "Filipino", shortBadge: "FIL" },
  { code: "hi", nativeName: "हिन्दी", shortBadge: "HI" },
  { code: "bn", nativeName: "বাংলা", shortBadge: "BN" },
  { code: "cs", nativeName: "Čeština", shortBadge: "CS" },
  { code: "fi", nativeName: "Suomi", shortBadge: "FI" },
  { code: "kk", nativeName: "Қазақша", shortBadge: "KK" },
  { code: "ro", nativeName: "Română", shortBadge: "RO" },
  { code: "si", nativeName: "සිංහල", shortBadge: "SI" },
  { code: "sv", nativeName: "Svenska", shortBadge: "SV" },
  { code: "uk", nativeName: "Українська", shortBadge: "UK" },
  { code: "uz", nativeName: "Oʻzbek", shortBadge: "UZ" },
]);
