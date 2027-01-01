// @ottili/foundation-core — subpath "."
//
// Pure policy, registries, merge logic, feature states, cache keys and localization helpers
// (chapter 14). Nothing in this package opens a socket, reads an environment variable or holds
// a credential; everything that needs one takes it as an injected port.
//
// This entry owns the scope keys and the degraded-mode plan, because both are rules about the
// whole runtime rather than about one subsystem.

import type { FoundationContext } from './context.js';

export const FOUNDATION_PACKAGE_ID = '@ottili/foundation-core' as const;
export const FOUNDATION_PACKAGE_VERSION = '3.0.0-alpha.1' as const;
export const FOUNDATION_RUNTIME_SUPPORT = ['B', 'N', 'S', 'T'] as const;
export const MODULE_ID = 'ottili.foundation.core/index' as const;

// ------------------------------------------------------------------------------- scope keys
//
// Chapter 27: "Caches, storage keys, job leases, event partitions, search documents, file
// objects and metrics labels MUST include company scope."
//
// The v1 helper produced `["ottili", companyId, productId, contextRevision]`. Two dimensions
// are added here and neither is decoration. `subjectId` is included because two actors in one
// company do not see the same rows — a record scope is per actor — and a shared key would let
// a second actor read the first one's cached result. `scopeEpoch` is included because a
// company switch has to make every previously issued key unusable in one step; without it,
// invalidation is a sweep that can miss an entry, and a missed entry is a cross-tenant read.

export type ScopeKey = readonly [
  scope: 'ottili',
  companyId: string,
  productId: string,
  subjectId: string,
  scopeEpoch: number,
  contextRevision: string,
];

export function scopeKey(context: FoundationContext): ScopeKey {
  return [
    'ottili',
    context.company.companyId,
    context.product.productId,
    context.actor.subjectId,
    context.session.scopeEpoch,
    context.company.contextRevision,
  ] as const;
}

/**
 * A full cache key. The scope prefix is not optional, which is the entire point: a caller
 * cannot express an unscoped key, so no hand-written key can serve another tenant's data.
 */
export function cacheKey(
  context: FoundationContext,
  ...parts: readonly (string | number | boolean)[]
): readonly (string | number | boolean)[] {
  return [...scopeKey(context), ...parts];
}

/** True when a held key belongs to a scope that is no longer current. */
export function isForeignKey(key: readonly unknown[], context: FoundationContext): boolean {
  if (key[0] !== 'ottili') return true;
  const current = scopeKey(context);
  return current.some((value, index) => key[index] !== value);
}

/** Every key belonging to a company, whatever the product, actor, epoch or revision. */
export function belongsToCompany(key: readonly unknown[], companyId: string): boolean {
  return key[0] === 'ottili' && key[1] === companyId;
}

/**
 * Cache-control headers for anything actor-specific.
 *
 * A shared cache in front of a company-scoped read model is a cross-tenant disclosure waiting
 * for a cache key collision, so the read model states that it must not be stored at all.
 */
export const NO_STORE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'cache-control': 'no-store, no-cache, must-revalidate, private',
  vary: 'cookie, x-ottili-company-id, x-ottili-product-id',
});

// --------------------------------------------------------------------------- degraded modes
//
// Chapter 36. Five dependencies, five different answers, because "service unavailable" for the
// whole product is the failure this section exists to prevent: a customer who wanted to look at
// an invoice should not be told the system is broken because the assistant is restarting.
// Ported from `O@5af72b13:packages/foundation/core/src/degraded.ts`, whose strategy set and
// reasoning survive intact; what changes is that the plan now carries the reason code the rest
// of the runtime switches on, so a degraded surface and a denied surface can never be rendered
// by the same branch.

export type DegradableService = 'ai' | 'files' | 'notifications' | 'search' | 'flows';

export const DEGRADABLE_SERVICES: readonly DegradableService[] = Object.freeze([
  'ai',
  'files',
  'notifications',
  'search',
  'flows',
]);

export type DegradedStrategy =
  /** The surface is hidden and the rest of the product carries on. */
  | 'hide_surface'
  /** The surface stays, in a reduced form, and says why. */
  | 'reduce_surface'
  /** Live transport is replaced by polling. */
  | 'poll'
  /** Another surface takes over the job. */
  | 'fallback_surface'
  /** Reads continue; writes are refused. */
  | 'read_only';

export interface DegradedPlan {
  readonly service: DegradableService;
  readonly strategy: DegradedStrategy;
  /** A message key, never an upstream error string. */
  readonly messageKey: string;
  readonly fallbackTo: string | null;
  readonly pollIntervalMs: number | null;
}

/**
 * How often to poll while notifications are degraded.
 *
 * Deliberately slow. Polling exists because the live channel is already failing, and the usual
 * instinct — poll often so it still feels live — points every open tab at a service that is
 * already struggling. A minute-old badge during an incident is not a problem; being part of the
 * incident is.
 */
export const DEGRADED_POLL_INTERVAL_MS = 60_000;

const PLANS: Readonly<Record<DegradableService, DegradedPlan>> = Object.freeze({
  ai: Object.freeze({
    service: 'ai',
    strategy: 'hide_surface',
    // Hidden rather than shown-and-broken: an assistant that is visibly failing is worse
    // company than one that is simply not there.
    messageKey: 'foundation.degraded.ai',
    fallbackTo: null,
    pollIntervalMs: null,
  }),
  files: Object.freeze({
    service: 'files',
    strategy: 'reduce_surface',
    // Reduced rather than hidden: a file panel that disappears looks like the files were
    // deleted, which is a far more alarming thing to conclude.
    messageKey: 'foundation.degraded.files',
    fallbackTo: null,
    pollIntervalMs: null,
  }),
  notifications: Object.freeze({
    service: 'notifications',
    strategy: 'poll',
    messageKey: 'foundation.degraded.notifications',
    fallbackTo: null,
    pollIntervalMs: DEGRADED_POLL_INTERVAL_MS,
  }),
  search: Object.freeze({
    service: 'search',
    strategy: 'fallback_surface',
    // Search is how people navigate. Removing it without replacing it strands them, so the
    // navigation tree takes over the job rather than the box simply going away.
    messageKey: 'foundation.degraded.search',
    fallbackTo: 'navigation',
    pollIntervalMs: null,
  }),
  flows: Object.freeze({
    service: 'flows',
    strategy: 'read_only',
    // History stays readable because a possibly-stale history is still worth having. Starting a
    // run does not, because a run whose outcome cannot be reported is worse than no run.
    messageKey: 'foundation.degraded.flows',
    fallbackTo: null,
    pollIntervalMs: null,
  }),
});

export function planDegradation(service: DegradableService): DegradedPlan {
  return PLANS[service];
}

/** The plans for every unhealthy service, in a fixed order so the shell does not reshuffle. */
export function planDegradations(unhealthy: readonly DegradableService[]): readonly DegradedPlan[] {
  const set = new Set(unhealthy);
  return DEGRADABLE_SERVICES.filter((s) => set.has(s)).map(planDegradation);
}

/**
 * Whether a write may proceed against a degraded dependency.
 *
 * The check that stops a struggling backend from being handed work it cannot account for. A
 * read of stale data is a compromise a customer can live with; a write whose outcome cannot be
 * reported is one they cannot.
 */
export function allowsWrite(plan: DegradedPlan): boolean {
  return plan.strategy !== 'read_only' && plan.strategy !== 'hide_surface';
}

export type { FoundationContext } from './context.js';
