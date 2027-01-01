/**
 * Locale resolution, RTL readiness, and extension translation namespaces — SoT §17.1, §17.2,
 * §17.3.
 *
 * Runtime-supported locales are intentionally distinct from reviewed catalogue coverage.
 * Selecting a supported locale is valid even while a product is translating its catalogue; that
 * product must resolve missing catalogue coverage through an explicit fallback.
 */
import {
  CATALOGUE_LOCALES,
  RTL_LOCALES,
  SUPPORTED_LOCALES,
} from "@ottili/foundation-contracts/locale";
import type { MessageCatalogue } from "./i18n.js";

export interface LocaleSources {
  /** Explicitly chosen by this user, for this context. */
  userPreference?: string | null;
  companyDefault?: string | null;
  /** Account-wide default. */
  accountPreference?: string | null;
  /** navigator.languages, in the browser's own order of preference. */
  browser?: readonly string[] | string | null;
}

/** Preference order: user → company → account → browser → English. */
export function resolveActiveLocale(
  sources: LocaleSources,
  supported: readonly string[] = SUPPORTED_LOCALES,
  fallback = "en",
): string {
  const browser = typeof sources.browser === "string" ? [sources.browser] : (sources.browser ?? []);
  const ordered = [
    sources.userPreference,
    sources.companyDefault,
    sources.accountPreference,
    ...browser,
  ];

  for (const candidate of ordered) {
    const match = matchLocale(candidate, supported);
    if (match) return match;
  }
  return matchLocale(fallback, supported) ?? fallback;
}

/**
 * Match a BCP-47 language tag to the best supported locale.
 *
 * Chinese needs script-aware handling: zh-Hant/zh-TW/HK/MO must never silently resolve to
 * Simplified Chinese just because zh-CN appears first in the supported list.
 */
export function matchLocale(
  candidate: string | null | undefined,
  supported: readonly string[] = SUPPORTED_LOCALES,
): string | null {
  if (!candidate) return null;
  const normalized = candidate.trim().replace(/_/g, "-").toLowerCase();
  if (!normalized) return null;

  const exact = supported.find((locale) => locale.toLowerCase() === normalized);
  if (exact) return exact;

  const parts = normalized.split("-");
  const language = parts[0]!;
  if (language === "zh") {
    const script = parts.find((part) => part.length === 4);
    const region = parts.find((part) => part.length === 2 || /^\d{3}$/.test(part));
    const traditional = script === "hant" || (script !== "hans" && ["tw", "hk", "mo"].includes(region ?? ""));
    const preferred = traditional ? "zh-TW" : "zh-CN";
    const alternate = traditional ? "zh-CN" : "zh-TW";
    return supported.find((locale) => locale.toLowerCase() === preferred.toLowerCase())
      ?? supported.find((locale) => locale.toLowerCase() === alternate.toLowerCase())
      ?? null;
  }

  return supported.find((locale) => locale.toLowerCase().split("-")[0] === language) ?? null;
}

/**
 * Resolve the catalogue a product can actually render for a requested locale.
 * This is not the active UI locale: callers keep the requested locale for Intl formatting and
 * report the catalogue fallback separately.
 */
export function resolveCatalogueLocale(
  requestedLocale: string,
  available: readonly string[] = CATALOGUE_LOCALES,
  fallback = "en",
): string {
  return matchLocale(requestedLocale, available) ?? matchLocale(fallback, available) ?? fallback;
}

/** Writing direction for a locale — §17.1 "RTL-ready von Anfang an". */
export function textDirection(locale: string): "ltr" | "rtl" {
  return RTL_LOCALES.includes(locale.split("-")[0] ?? locale) ? "rtl" : "ltr";
}

/** An extension's key, namespaced by its id. */
export function extensionKey(extensionId: string, key: string): string {
  return `ext.${extensionId}.${key}`;
}

export class TranslationNamespaceError extends Error {
  constructor(
    readonly extensionId: string,
    readonly key: string,
  ) {
    super(`Extension "${extensionId}" may not define the translation key "${key}".`);
    this.name = "TranslationNamespaceError";
  }
}

/** An extension may only define keys inside its own namespace. */
export function validateExtensionCatalog(
  extensionId: string,
  catalog: MessageCatalogue,
): { ok: true } | { ok: false; violations: readonly string[] } {
  const prefix = `ext.${extensionId}.`;
  const violations = Object.keys(catalog).filter((key) => !key.startsWith(prefix));
  return violations.length === 0 ? { ok: true } : { ok: false, violations: violations.sort() };
}

/** Keys in the target that no longer exist in the reference — dead weight in every bundle. */
export function findOrphanKeys(reference: MessageCatalogue, target: MessageCatalogue): readonly string[] {
  return Object.keys(target)
    .filter((key) => !(key in reference))
    .sort();
}
