// @ottili/foundation-core — subpath "./settings"
//
// The settings runtime: grouping, search, deep links, the save-mode split, the unsaved guard
// and effective-value resolution.
//
// Ported from `O@5af72b13:packages/foundation/core/src/settings.ts`, whose two governing rules
// are kept verbatim in spirit:
//
//   Nothing here widens access. Permission filtering is re-applied locally as a usability
//   measure — a section the backend withheld cannot reappear.
//
//   A policy is never autosaved. A policy change is a security decision, and a security
//   decision made by a stray keystroke is not a decision.
//
// The writes themselves belong to the settings authority (workstream J); this module decides
// what to draw and when to ask, never what to persist.

import type {
  SettingsSectionContribution,
  SettingsScope,
} from '@ottili/foundation-contracts/manifest';
import type { FoundationContext } from './context.js';
import { visibility } from './policy.js';

export const MODULE_ID = 'ottili.foundation.core/settings' as const;

export interface SettingsEntry extends SettingsSectionContribution {
  readonly permitted: boolean;
}

const compare = (a: SettingsSectionContribution, b: SettingsSectionContribution): number =>
  a.order - b.order || (a.title_key < b.title_key ? -1 : a.title_key > b.title_key ? 1 : 0);

function permittedFor(section: SettingsSectionContribution, context: FoundationContext): boolean {
  return visibility(context, { permissions: section.required_permissions ?? [] }).kind === 'show';
}

/**
 * Every section this actor may open, in display order.
 *
 * A denied section is dropped, not disabled. Unlike a navigation entry or an action, a settings
 * section carries no information in its mere existence, so listing one that always refuses is
 * noise rather than discoverability.
 */
export function listSettings(
  sections: readonly SettingsSectionContribution[],
  context: FoundationContext,
): readonly SettingsEntry[] {
  return sections
    .map((section) => ({ ...section, permitted: permittedFor(section, context) }))
    .filter((section) => section.permitted)
    .sort(compare);
}

/** Includes denied sections, marked — for an administrator diagnosing another actor's view. */
export function listAllSettings(
  sections: readonly SettingsSectionContribution[],
  context: FoundationContext,
): readonly SettingsEntry[] {
  return sections
    .map((section) => ({ ...section, permitted: permittedFor(section, context) }))
    .sort(compare);
}

export interface SettingsGroup {
  readonly scope: SettingsScope;
  readonly sections: readonly SettingsEntry[];
}

/**
 * Fixed scope order rather than alphabetical, because the order encodes blast radius: changing
 * your own theme is a different act from changing a company policy, and putting personal
 * settings first makes the common case the first thing on screen.
 */
const SCOPE_ORDER: readonly SettingsScope[] = Object.freeze([
  'user',
  'company',
  'product',
  'extension',
]);

export function groupSettings(sections: readonly SettingsEntry[]): readonly SettingsGroup[] {
  return SCOPE_ORDER.map((scope) => ({
    scope,
    sections: sections.filter((section) => section.scope === scope),
  })).filter((group) => group.sections.length > 0);
}

export interface SettingsMatch {
  readonly section: SettingsEntry;
  readonly score: number;
  readonly matchedOn: 'title' | 'description' | 'keyword' | 'route';
}

/**
 * Search the sections this actor may open.
 *
 * `keywords` exists because settings are the part of a product people search by synonym:
 * someone looking for dark mode types that, not "Appearance". A title-only search sends them
 * back to the sidebar to hunt.
 */
export function searchSettings(
  sections: readonly SettingsEntry[],
  query: string,
  translate: (key: string) => string = (key) => key,
): readonly SettingsMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches: SettingsMatch[] = [];

  for (const section of sections) {
    const title = translate(section.title_key).toLowerCase();
    const description = section.description_key
      ? translate(section.description_key).toLowerCase()
      : '';
    const keywords = (section.keywords ?? []).map((k) => translate(k).toLowerCase());

    if (title === needle) matches.push({ section, score: 1000, matchedOn: 'title' });
    else if (title.startsWith(needle)) matches.push({ section, score: 800, matchedOn: 'title' });
    else if (title.includes(needle)) matches.push({ section, score: 600, matchedOn: 'title' });
    // A keyword was chosen deliberately to be found; a description merely happens to contain
    // the word. That is why they score differently.
    else if (keywords.some((k) => k.includes(needle))) {
      matches.push({ section, score: 400, matchedOn: 'keyword' });
    } else if (description.includes(needle)) {
      matches.push({ section, score: 200, matchedOn: 'description' });
    } else if (section.route.toLowerCase().includes(needle)) {
      matches.push({ section, score: 100, matchedOn: 'route' });
    }
  }
  return matches.sort((a, b) => b.score - a.score || compare(a.section, b.section));
}

/**
 * Resolve a settings route to the section that owns it.
 *
 * Longest match wins, because `/settings/notifications/rules` must resolve to the rules section
 * rather than to `/settings/notifications` — the shorter route is a prefix of the longer one and
 * a first-match scan would return the wrong one.
 */
export function resolveSettingsRoute(
  sections: readonly SettingsEntry[],
  route: string,
): SettingsEntry | null {
  const normalized = route.replace(/\/+$/, '') || '/';
  let best: SettingsEntry | null = null;
  for (const section of sections) {
    const candidate = section.route.replace(/\/+$/, '') || '/';
    if (normalized !== candidate && !normalized.startsWith(`${candidate}/`)) continue;
    if (!best || candidate.length > best.route.length) best = section;
  }
  return best;
}

/** A control-plane section links into Console rather than reimplementing it (chapter 29). */
export function settingsHref(section: SettingsSectionContribution, companySlug: string): string {
  if (section.console_deep_link) return section.console_deep_link;
  const path = section.route.startsWith('/') ? section.route : `/${section.route}`;
  return `/c/${companySlug}${path}`;
}

export type SaveMode = 'autosave' | 'explicit';

/**
 * Which values may be saved as the user types.
 *
 * A personal preference is safe: it affects only the person changing it and costs a keystroke
 * to undo. Anything at company scope, anything policy-shaped and anything an extension owns
 * requires an explicit save, because those decisions are made *for* other people.
 */
export function saveModeFor(section: SettingsSectionContribution): SaveMode {
  if (section.scope !== 'user') return 'explicit';
  if (section.render_mode === 'custom') return 'explicit';
  return 'autosave';
}

/** Field-level override: one dangerous field inside an otherwise safe section. */
export const EXPLICIT_SAVE_FIELD_PATTERNS: readonly RegExp[] = Object.freeze([
  /policy/i,
  /retention/i,
  /security/i,
  /sso/i,
  /scim/i,
  /audit/i,
  /permission/i,
  /billing/i,
]);

export function fieldRequiresExplicitSave(fieldPath: string): boolean {
  return EXPLICIT_SAVE_FIELD_PATTERNS.some((pattern) => pattern.test(fieldPath));
}

export interface DirtyField {
  readonly path: string;
  readonly original: unknown;
  readonly current: unknown;
}

export interface UnsavedState {
  readonly dirty: readonly DirtyField[];
  readonly blocked: boolean;
}

export const CLEAN_UNSAVED_STATE: UnsavedState = Object.freeze({ dirty: [], blocked: false });

/**
 * Track unsaved edits against the *original* rather than counting keystrokes, so typing a value
 * and then typing it back leaves the form clean. An "unsaved changes" prompt for a change the
 * user already reverted teaches them to dismiss the prompt without reading it.
 */
export function trackChange(state: UnsavedState, field: DirtyField): UnsavedState {
  const others = state.dirty.filter((entry) => entry.path !== field.path);
  const dirty = sameValue(field.original, field.current) ? others : [...others, field];
  return { dirty, blocked: dirty.length > 0 };
}

export function clearDirty(state: UnsavedState, paths?: readonly string[]): UnsavedState {
  if (!paths) return CLEAN_UNSAVED_STATE;
  const dirty = state.dirty.filter((entry) => !paths.includes(entry.path));
  return { dirty, blocked: dirty.length > 0 };
}

/** Autosaved fields do not block navigation; only the ones awaiting an explicit save do. */
export function blockingFields(
  state: UnsavedState,
  section: SettingsSectionContribution,
): readonly DirtyField[] {
  if (saveModeFor(section) === 'explicit') return state.dirty;
  return state.dirty.filter((field) => fieldRequiresExplicitSave(field.path));
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  // Settings values are JSON by contract, so serialisation catches everything a structural
  // walk would.
  return JSON.stringify(a) === JSON.stringify(b);
}

export type SettingSource =
  | 'foundation-default'
  | 'product-default'
  | 'partner'
  | 'company'
  | 'role'
  | 'team'
  | 'user';

export interface SettingLayer<T = unknown> {
  readonly source: SettingSource;
  readonly value: T | undefined;
  readonly locks?: { readonly policyId?: string; readonly reasonKey: string };
}

export interface EffectiveSetting<T = unknown> {
  readonly value: T | undefined;
  readonly source: SettingSource;
  readonly inheritedValue: T | undefined;
  readonly overridden: boolean;
  readonly lockedBy?: {
    readonly source: SettingSource | 'policy';
    readonly policyId?: string;
    readonly reasonKey: string;
  };
}

/** Precedence, lowest to highest. The last layer with a value wins, unless a lock intervenes. */
const LAYER_ORDER: readonly SettingSource[] = Object.freeze([
  'foundation-default',
  'product-default',
  'partner',
  'company',
  'role',
  'team',
  'user',
]);

/**
 * Resolve one setting through the inheritance chain and explain the result.
 *
 * A lock is not simply "the highest layer won". A company policy locking a setting has to beat
 * a *user* preference set before the policy existed, or the policy would silently fail to apply
 * to exactly the people who had already customised it — the population it most needs to reach.
 */
export function resolveSetting<T>(layers: readonly SettingLayer<T>[]): EffectiveSetting<T> {
  const ordered = [...layers].sort(
    (a, b) => LAYER_ORDER.indexOf(a.source) - LAYER_ORDER.indexOf(b.source),
  );
  const lock = ordered.find((layer) => layer.locks !== undefined);
  const contributing = ordered.filter((layer) => layer.value !== undefined);
  const eligible = lock
    ? contributing.filter(
        (layer) => LAYER_ORDER.indexOf(layer.source) <= LAYER_ORDER.indexOf(lock.source),
      )
    : contributing;

  const winner = eligible.at(-1);
  const beneath = eligible.at(-2);
  const base: EffectiveSetting<T> = {
    value: winner?.value,
    source: winner?.source ?? 'foundation-default',
    inheritedValue: beneath?.value ?? contributing[0]?.value,
    overridden: eligible.length > 1,
  };
  if (!lock) return base;
  return {
    ...base,
    lockedBy: {
      source: lock.source === 'user' || lock.source === 'team' ? 'policy' : lock.source,
      ...(lock.locks?.policyId ? { policyId: lock.locks.policyId } : {}),
      reasonKey: lock.locks?.reasonKey ?? 'foundation.settings.locked_by_policy',
    },
  };
}

export function isSettingEditable(value: EffectiveSetting): boolean {
  return value.lockedBy === undefined;
}
