// @ottili/foundation-core — subpath "./policy"
//
// Rendering hints derived from the bootstrap snapshot. Not authorization.
//
// Chapter 28 puts it plainly: "The server is authority. UI checks only improve experience." The
// distinction is easy to state and easy to lose, so it is enforced structurally here rather
// than left to a comment. Every function is named for what it is for — deciding whether to draw
// something — and the one question a caller might be tempted to ask of a client-side snapshot,
// "may this mutation proceed", has no function at all. Asking it returns nothing because there
// is nothing here that could answer it honestly.
//
// `O@5af72b13:packages/foundation/core/src/policy.ts` was already careful about this. What it
// could not do was notice that its snapshot had gone stale, because nothing carried a policy
// revision. `isSnapshotCurrent` is that check, and `visibility` refuses to answer at all once
// the snapshot is known to be behind.

import type { FoundationContext } from './context.js';

export const MODULE_ID = 'ottili.foundation.core/policy' as const;

export interface Requirement {
  readonly permissions?: readonly string[];
  readonly entitlements?: readonly string[];
}

export type Visibility =
  /** Draw it, enabled. The backend still decides when it is used. */
  | { readonly kind: 'show' }
  /** Draw it, disabled, with a reason — the actor can see that the capability exists. */
  | { readonly kind: 'locked'; readonly capabilityId: string }
  /** Do not draw it. A permission the actor lacks is not advertised. */
  | { readonly kind: 'hide'; readonly missing: readonly string[] }
  /**
   * The snapshot is older than the policy revision the caller knows about, so no answer is
   * available. A caller must refetch; rendering from a snapshot known to be behind is exactly
   * the "cached grant authorizes a mutation" failure the adversarial suite tests for.
   */
  | { readonly kind: 'unknown'; readonly reason: 'snapshot_stale' };

/**
 * Whether the snapshot in this context is still the one the server would produce.
 *
 * A caller that has learned a newer policy revision — from a stream event, from a response
 * header, from a second bootstrap — passes it here. Equality rather than ordering: revisions
 * are opaque identifiers, and a client that tried to order them would be inventing a total
 * order the server never promised.
 */
export function isSnapshotCurrent(
  context: FoundationContext,
  knownPolicyRevision: string,
): boolean {
  return context.authorization.policyRevision === knownPolicyRevision;
}

/**
 * Should this surface be drawn, and how.
 *
 * A missing entitlement and a missing permission produce different answers on purpose. An
 * entitlement the company has not bought is a fact worth showing — that is how a customer
 * learns the capability exists — while a permission the actor lacks is not, because listing
 * what someone may not do is an inventory of targets.
 */
export function visibility(
  context: FoundationContext,
  requirement: Requirement,
  knownPolicyRevision?: string,
): Visibility {
  if (knownPolicyRevision !== undefined && !isSnapshotCurrent(context, knownPolicyRevision)) {
    return { kind: 'unknown', reason: 'snapshot_stale' };
  }

  const missingEntitlement = (requirement.entitlements ?? []).find(
    (id) => !context.authorization.entitledCapabilities.has(id),
  );
  if (missingEntitlement !== undefined) {
    return { kind: 'locked', capabilityId: missingEntitlement };
  }

  const missing = (requirement.permissions ?? []).filter(
    (id) => !context.authorization.permissions.has(id),
  );
  return missing.length === 0 ? { kind: 'show' } : { kind: 'hide', missing };
}

/** Convenience over `visibility` for the common "is this in the navigation tree" question. */
export function isVisible(context: FoundationContext, requirement: Requirement): boolean {
  return visibility(context, requirement).kind === 'show';
}

/**
 * A plan limit, or `null` when the snapshot does not carry one.
 *
 * `null` means "unknown", not "unlimited". A client that read a missing limit as no limit would
 * let a customer start work the server will refuse halfway through, which is a worse experience
 * than being told the limit up front.
 */
export function limit(context: FoundationContext, limitId: string): number | null {
  return context.authorization.limits.get(limitId) ?? null;
}

export function hasProductEntitlement(context: FoundationContext, productId: string): boolean {
  return context.authorization.entitledProducts.has(productId);
}

/**
 * Whether the product grant currently permits use at all.
 *
 * Distinct from an entitlement: `suspended` means the company had the product and something
 * happened, and telling that apart from never having bought it is the difference between a
 * billing conversation and a sales one.
 */
export function productUsable(context: FoundationContext): boolean {
  return context.product.grantState === 'active';
}
