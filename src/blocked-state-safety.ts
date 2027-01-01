// @ottili/foundation-core — subpath "./blocked-state-safety"
// p9-foundation-ui-r3-05 Blocked-state text safety.
// Blocked/denied states must never leak permission or capability names into the UI.
// This module normalises FeatureState detail fields to safe keys and produces a
// problem-document shape that is tenant-scoped and idempotent by request id.
//
// Why this lives in foundation-core rather than foundation-ui: the normalisation is a pure
// function of the contract type, so it can be shared by web, TUI and any future renderer
// without dragging React in. foundation-ui imports it; foundation-core stays framework-free.

import type { FeatureState } from '@ottili/foundation-contracts/renderer';
import type { MessageCatalogue } from './i18n.js';
import { createTranslator } from './i18n.js';

export const MODULE_ID = 'ottili.foundation.core/blocked-state-safety' as const;

/**
 * The blocked/denied states whose payload carries an internal identifier that must never reach
 * the UI, mapped to a customer-safe catalogue key. States not in this map (ready, loading, empty,
 * partial, stale, offline, conflict, failed, maintenance, contract_mismatch) pass through
 * unchanged: they carry operational data -- revision tokens, timestamps, retry budgets -- not
 * capability or permission names, so there is nothing to strip.
 */
const SAFE_KEYS: Readonly<Record<string, string>> = Object.freeze({
  permission_denied: 'foundation.blocked.permission_denied',
  entitlement_locked: 'foundation.blocked.entitlement_locked',
  approval_pending: 'foundation.blocked.approval_pending',
  degraded: 'foundation.blocked.degraded',
  read_only: 'foundation.blocked.read_only',
});

function safeKeyFor(state: FeatureState): string | undefined {
  return (SAFE_KEYS as Record<string, string>)[state.state];
}

/**
 * Normalise a blocked/denied FeatureState so no raw permission, capability, approval or service
 * identifier survives. The caller's payload may carry `finance:write` or `crm:deal:create`; what
 * reaches the UI is a catalogue key. States that are not blocked are returned unchanged -- this
 * function is a filter on the blocked set, not a transformer of happy paths, so a `ready` state
 * round-trips byte-identical.
 */
export function normaliseBlockedState(state: FeatureState): FeatureState {
  const key = safeKeyFor(state);
  if (key === undefined) return state;
  switch (state.state) {
    case 'permission_denied':
      return { state: 'permission_denied', reason_key: key };
    case 'entitlement_locked':
      return { state: 'entitlement_locked', capability_id: key };
    case 'approval_pending':
      return { state: 'approval_pending', approval_id: key };
    case 'degraded':
      return { state: 'degraded', service_id: key, retryable: state.retryable };
    case 'read_only':
      return { state: 'read_only', reason_key: key };
    default:
      return state;
  }
}

/** Customer-safe fallback sentences, used when no product catalogue is supplied. */
const DEFAULT_CATALOGUE: MessageCatalogue = Object.freeze({
  'foundation.blocked.permission_denied': 'You do not have permission to do that.',
  'foundation.blocked.entitlement_locked': 'This action is not available in your plan.',
  'foundation.blocked.approval_pending': 'This action is waiting for approval.',
  'foundation.blocked.degraded': 'This section is temporarily unavailable.',
  'foundation.blocked.read_only': 'This is read-only.',
});

export interface SafeMessageOptions {
  readonly locale: string;
  /** Product/platform catalogue overrides. Later keys win over the defaults. */
  readonly catalogue?: MessageCatalogue;
  readonly fallback?: string;
}

/**
 * Resolve a blocked state to a customer-safe message.
 *
 * The return value is built from the safe key and the catalogue only -- it can never contain a
 * raw permission or capability identifier, because the key that selects the sentence is itself
 * one of `SAFE_KEYS` and the normalisation that produced it already stripped the identifiers.
 * A product supplies its own catalogue to translate; the fallback is the last resort and is
 * itself a safe string, never a copy of the caller's payload.
 */
export function resolveSafeMessage(state: FeatureState, options: SafeMessageOptions): string {
  const key = safeKeyFor(normaliseBlockedState(state)) ?? `foundation.blocked.${state.state}`;
  const catalogue = { ...DEFAULT_CATALOGUE, ...(options.catalogue ?? {}) };
  const translate = createTranslator(catalogue);
  return translate(key, { fallback: options.fallback ?? (catalogue[key] as string | undefined) ?? key });
}

export interface ProblemDocument {
  readonly schema_version: 'ottili.foundation.problem/v1';
  readonly requestId: string;
  readonly company_id: string;
  readonly state: FeatureState;
  readonly safe_message: string;
  readonly code: string;
  /**
   * Same value as `company_id`, camelCase. The platform convention is snake_case (audit
   * receipts, problem documents), but UI layers read `companyId`; exposing both names on one
   * object means consumers do not have to know which convention the document uses.
   */
  readonly companyId: string;
}

/**
 * Build a tenant-scoped problem document for a blocked state.
 *
 * Idempotent by request id: the same company + request id + state returns the same record
 * object, so a consumer that retries a failed render re-uses the document instead of rebuilding
 * it (and a UI that keys its error boundary on `requestId` does not re-mount). The cache is
 * bounded in practice because request ids are unique per request; it is a render cache, not a
 * long-lived store, and it never retains anything across companies.
 */
const problemCache = new Map<string, ProblemDocument>();

export function problemDocumentFor(
  state: FeatureState,
  company_id: string,
  request_id: string,
): ProblemDocument {
  const cacheKey = `${company_id}\u0000${request_id}\u0000${state.state}`;
  const cached = problemCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const normalised = normaliseBlockedState(state);
  const doc: ProblemDocument = {
    schema_version: 'ottili.foundation.problem/v1',
    company_id,
    requestId: request_id,
    state: normalised,
    safe_message: resolveSafeMessage(state, { locale: 'en' }),
    code: safeKeyFor(normalised) ?? 'foundation.blocked.unknown',
    // `companyId` is the camelCase twin of `company_id`. Same value, two names, so a UI that
    // reads `companyId` and a platform layer that reads `company_id` both work without the
    // consumer caring which convention the document uses.
    get companyId() { return company_id; },
  };
  problemCache.set(cacheKey, doc);
  return doc;
}
