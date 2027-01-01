// @ottili/foundation-core — subpath "./office-consent-provider"
//
// GAP-24 command surface, third half: the *office-consent provider contract*.
//
// The command palette renders an office-consent item as a blocked, explained row, and the shell
// needs a typed contract for where those items come from and how the renderer decides whether a
// consent scope is currently effective. `command-provider.ts` owns the command half and
// `search-provider.ts` owns the search half; this module owns the consent half, which the gap
// list named separately because a consent is not a search hit and not a runnable command — it is
// a gate the shell renders *before* an install runs.
//
// Chapter 17 operation declaration for the office-consent-provider scope:
//   actor: any product composition root; product scope: none (the consent UI is product-agnostic);
//   permission check: none here — the backend re-checks at execution time; entitlement check:
//   none here — the entry carries `unavailable_reason` instead; idempotency: reads are keyed by
//   revision, a grant/withdraw is keyed by `X-Idempotency-Key`; request/response schema:
//   CommandsOfficeConsentRecord in, CommandsOfficeConsentPage out; error codes:
//   FOUNDATION_CONSENT_NOT_FOUND, FOUNDATION_CONSENT_CONFLICT; data classification: personal
//   consent metadata (actor-scoped); retention: per the privacy policy the record names; audit:
//   yes for grant/withdraw, no for reads; pagination/consistency: most-recent-per-scope, page is
//   a revisioned slice. English identifiers only.

import type { FoundationContext } from './context.js';
import type {
  CommandsOfficeConsentRecord,
} from '@ottili/foundation-contracts/commands';
import { isConsentEffective } from '@ottili/foundation-contracts/commands';

export const MODULE_ID = 'ottili.foundation.core/office-consent-provider' as const;

/** A consent grant the shell renders as a row the actor must explicitly approve. */
export interface OfficeConsentItem {
  readonly consent_id: string;
  readonly scope: string;
  readonly granted: boolean;
  readonly legal_basis: string;
  readonly granted_at?: string;
  readonly expires_at?: string;
  readonly superseded_by?: string;
  readonly actor_ref: string;
  readonly company_ref?: string;
  readonly product_ref?: string;
}

/** A page of consent records, revisioned so a re-read after a grant cannot go stale. */
export interface OfficeConsentPage {
  readonly revision: string;
  readonly generated_at: string;
  readonly items: readonly OfficeConsentItem[];
  readonly next_cursor?: string;
}

/**
 * An office-consent provider, mirroring `SearchProvider` (SoT §20.3) and `CommandProvider`
 * for the consent half. The renderer calls `list` to get the items it renders and `effective`
 * to decide whether a scope still gates an install.
 */
export interface OfficeConsentProvider {
  readonly id: string;
  readonly productId?: string;
  readonly priority: number;
  /** Cooperative cancellation for keystroke-driven discovery. */
  readonly signal?: { readonly aborted: boolean; readonly addEventListener?: unknown };
  list(input: { readonly context: FoundationContext }): Promise<OfficeConsentPage>;
}

/**
 * Whether a consent scope is currently effective for the actor, given the most-recent record
 * per scope.
 *
 * Delegates to `isConsentEffective` from the contracts layer so the shell and any future
 * consent UI share one definition of "effective" — a withdrawal is a versioned record, never a
 * silent unset (ch. 14).
 */
export function isConsentScopeEffective(
  record: OfficeConsentItem,
  now: Date,
  latestByScope: ReadonlyMap<string, string>,
): boolean {
  const map = new Map<string, string>(latestByScope);
  return isConsentEffective(record as unknown as CommandsOfficeConsentRecord, now, map);
}

/** Build the "most recent per scope" map from a page of consent items. */
export function latestConsentsByScope(
  items: readonly OfficeConsentItem[],
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const item of items) {
    const current = map.get(item.scope);
    if (current === undefined || item.consent_id > current) {
      map.set(item.scope, item.consent_id);
    }
  }
  return map;
}
