import type { ResolvedLocale } from "../../shared/contracts.js";
export { SUPPORTED_LOCALES, type SupportedLocaleDescriptor } from "./supported-locales.js";
import LOCALE_ZH_TW from "./locales/zh-tw.js";
import LOCALE_JA from "./locales/ja.js";
import LOCALE_KO from "./locales/ko.js";
import LOCALE_DE from "./locales/de.js";
import LOCALE_FR from "./locales/fr.js";
import LOCALE_ES from "./locales/es.js";
import LOCALE_ES_419 from "./locales/es-419.js";
import LOCALE_PT_BR from "./locales/pt-br.js";
import LOCALE_RU from "./locales/ru.js";
import LOCALE_IT from "./locales/it.js";
import LOCALE_NL from "./locales/nl.js";
import LOCALE_PL from "./locales/pl.js";
import LOCALE_TR from "./locales/tr.js";
import LOCALE_VI from "./locales/vi.js";
import LOCALE_TH from "./locales/th.js";
import LOCALE_ID from "./locales/id.js";
import LOCALE_MS from "./locales/ms.js";
import LOCALE_FIL from "./locales/fil.js";
import LOCALE_HI from "./locales/hi.js";
import LOCALE_BN from "./locales/bn.js";
import LOCALE_CS from "./locales/cs.js";
import LOCALE_FI from "./locales/fi.js";
import LOCALE_KK from "./locales/kk.js";
import LOCALE_RO from "./locales/ro.js";
import LOCALE_SI from "./locales/si.js";
import LOCALE_SV from "./locales/sv.js";
import LOCALE_UK from "./locales/uk.js";
import LOCALE_UZ from "./locales/uz.js";

export const EXTRA_LOCALE_MESSAGES: Readonly<
  Record<Exclude<ResolvedLocale, "en-US" | "zh-CN">, Readonly<Record<string, string>>>
> = Object.freeze({
  "zh-TW": LOCALE_ZH_TW,
  "ja": LOCALE_JA,
  "ko": LOCALE_KO,
  "de": LOCALE_DE,
  "fr": LOCALE_FR,
  "es": LOCALE_ES,
  "es-419": LOCALE_ES_419,
  "pt-BR": LOCALE_PT_BR,
  "ru": LOCALE_RU,
  "it": LOCALE_IT,
  "nl": LOCALE_NL,
  "pl": LOCALE_PL,
  "tr": LOCALE_TR,
  "vi": LOCALE_VI,
  "th": LOCALE_TH,
  "id": LOCALE_ID,
  "ms": LOCALE_MS,
  "fil": LOCALE_FIL,
  "hi": LOCALE_HI,
  "bn": LOCALE_BN,
  "cs": LOCALE_CS,
  "fi": LOCALE_FI,
  "kk": LOCALE_KK,
  "ro": LOCALE_RO,
  "si": LOCALE_SI,
  "sv": LOCALE_SV,
  "uk": LOCALE_UK,
  "uz": LOCALE_UZ,
});
