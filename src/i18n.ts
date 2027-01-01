// @ottili/foundation-core — subpath "./i18n"
//
// Message resolution and locale-aware formatting.

export const MODULE_ID = "ottili.foundation.core/i18n" as const;

export type MessageCatalogue = Readonly<Record<string, string>>;
export type PluralCategory = Intl.LDMLPluralRule;
export type PluralCatalogue = Readonly<Partial<Record<PluralCategory, string>> & { other: string }>;

export interface Localization {
  readonly locale: string;
  readonly timezone: string;
  readonly currency: string;
}

export interface TranslateOptions {
  readonly values?: Readonly<Record<string, string | number>>;
  /** Rendered when the key is absent. Absent itself means the key is returned. */
  readonly fallback?: string;
}

export function createTranslator(
  catalogue: MessageCatalogue,
  onMissing?: (key: string) => void,
): (key: string, options?: TranslateOptions) => string {
  return (key, options) => {
    const template = catalogue[key];
    if (template === undefined) {
      onMissing?.(key);
      return options?.fallback ?? key;
    }
    return interpolate(template, options?.values);
  };
}

/** Safe named-value interpolation. Translation catalogues are data, never executable templates. */
export function interpolate(
  template: string,
  values: Readonly<Record<string, string | number>> = {},
): string {
  return template.replace(/\{([a-z0-9_]+)\}/gi, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  );
}

/** Merge catalogues, most specific last. */
export function mergeCatalogues(...catalogues: readonly MessageCatalogue[]): MessageCatalogue {
  return Object.freeze(Object.assign({}, ...catalogues) as MessageCatalogue);
}

/** Keys present in the reference catalogue and missing from a translation. */
export function missingKeys(
  reference: MessageCatalogue,
  translation: MessageCatalogue,
): readonly string[] {
  return Object.keys(reference)
    .filter((key) => !(key in translation))
    .sort();
}

/** Return the CLDR plural category for a count in the active locale. */
export function pluralCategory(value: number, localization: Pick<Localization, "locale">): PluralCategory {
  if (!Number.isFinite(value)) throw new RangeError("plural values must be finite numbers");
  return new Intl.PluralRules(localization.locale).select(value);
}

/**
 * Render one plural message using CLDR categories.
 * Every catalogue must include other; missing locale-specific categories fall back to other.
 */
export function formatPlural(
  value: number,
  forms: PluralCatalogue,
  localization: Pick<Localization, "locale">,
  values: Readonly<Record<string, string | number>> = {},
): string {
  const category = pluralCategory(value, localization);
  return interpolate(forms[category] ?? forms.other, { ...values, count: value });
}

export function formatDateTime(
  iso: string,
  localization: Localization,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
): string {
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) throw new RangeError(`not an ISO-8601 instant: ${iso}`);
  return new Intl.DateTimeFormat(localization.locale, {
    ...options,
    timeZone: localization.timezone,
  }).format(value);
}

export function formatNumber(
  value: number,
  localization: Localization,
  options: Intl.NumberFormatOptions = {},
): string {
  return new Intl.NumberFormat(localization.locale, options).format(value);
}

/** Money, from integer minor units, in the company's configured currency. */
export function formatMoney(minorUnits: number, localization: Localization): string {
  if (!Number.isInteger(minorUnits)) {
    throw new RangeError("monetary amounts are integers in minor units");
  }
  const formatter = new Intl.NumberFormat(localization.locale, {
    style: "currency",
    currency: localization.currency,
  });
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(minorUnits / 10 ** digits);
}
