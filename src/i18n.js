import { detectBrowserLocaleCode, normalizeLocaleCode, translateDictionaryKey } from "./pure.js";
import { state } from "./state.js";

export const i18n = (() => {
  const fallbackLocale = "en";
  /** @type {Record<string, string>} */
  const localeLabels = {
    auto: "Auto",
    ar: "العربية",
    az: "Azərbaycanca",
    be: "Беларуская",
    bg: "Български",
    cn: "简体中文",
    de: "Deutsch",
    du: "Nederlands",
    en: "English",
    es: "Español",
    fr: "Français",
    hi: "हिन्दी",
    id: "Bahasa Indonesia",
    it: "Italiano",
    jp: "日本語",
    kk: "Қазақша",
    kr: "한국어",
    ky: "Кыргызча",
    pl: "Polski",
    pt: "Português",
    ru: "Русский",
    tr: "Türkçe",
    tw: "繁體中文",
    uk: "Українська",
    uz: "Oʻzbekcha",
    vi: "Tiếng Việt",
  };
  const supportedLocaleCodes = Object.keys(localeLabels).filter((code) => code !== "auto");
  const dictionary = TELEGRAM_PLUS_LOCALES;
  let locale = fallbackLocale;
  /** @param {string} value */
  const normalizeLocale = (value) =>
    normalizeLocaleCode({
      requestedLocale: value,
      browserLocale: navigator.language || "",
      dictionary,
      fallbackLocale,
    });

  /** @param {string} value */
  const setLocale = (value) => {
    locale = normalizeLocale(value);
    return locale;
  };
  const getLocale = () => locale;

  /**
   * @param {string} key
   * @param {string} [fallback]
   */
  const t = (key, fallback = "") => {
    return translateDictionaryKey({
      dictionary,
      locale,
      key,
      fallback,
      fallbackLocale,
    });
  };

  const getLanguageOptions = () => {
    const codes = ["auto", ...supportedLocaleCodes.slice().sort()];
    return codes.map((code) => ({
      value: code,
      label: localeLabels[code] || code,
    }));
  };

  setLocale(state.settings.uiLanguage);
  return { getLocale, setLocale, t, getLanguageOptions, detectBrowserLocaleCode };
})();
