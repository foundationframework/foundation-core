// @ottili/foundation-core — subpath "./merge"
//
// Merging what a product contributed with what the server returned.
//
// The rule that shapes this file: the server's navigation is the authority and a contribution
// can only decorate it. A product may supply an icon, a nicer label key or an ordering hint for
// an entry the server already sent; it may not add an entry the server did not send, and it may
// not change a route. Anything else and a bundled manifest — client-supplied data — would be
// deciding what a shell offers, which is the "manipulated frontend state" case the adversarial
// suite exists to refuse.

import type { FoundationNavigationItem } from '@ottili/foundation-contracts/bootstrap';
import type { NavigationContribution } from '@ottili/foundation-contracts/manifest';

export const MODULE_ID = 'ottili.foundation.core/merge' as const;

export interface MergeReport<T> {
  readonly merged: readonly T[];
  /**
   * Contributions the server's list had no place for, with the reason. Reported rather than
   * dropped silently: a product whose navigation entry never appears needs to find out from a
   * diagnostic, not from a customer.
   */
  readonly rejected: readonly {
    readonly id: string;
    readonly reason: 'not_in_server_navigation' | 'route_mismatch';
  }[];
}

/**
 * Decorate the server's navigation with a product's contributions.
 *
 * Note what a contribution cannot do here. It cannot introduce an id, because the loop walks
 * the server's items; and a contribution whose route disagrees with the server's is rejected
 * rather than applied, because a matching id with a different route is either a mistake or an
 * attempt to retarget a menu entry, and neither should quietly win.
 */
export function mergeNavigation(
  server: readonly FoundationNavigationItem[],
  contributions: readonly NavigationContribution[],
): MergeReport<FoundationNavigationItem> {
  const byId = new Map(contributions.map((c) => [c.id, c] as const));
  const used = new Set<string>();
  const rejected: { id: string; reason: 'not_in_server_navigation' | 'route_mismatch' }[] = [];

  /**
   * Rebuild the item explicitly rather than spreading.
   *
   * `exactOptionalPropertyTypes` is on, and it is on for exactly this reason: `{ ...item, icon:
   * contribution.icon ?? item.icon }` writes `icon: undefined` when neither has one, which is a
   * different object from one without an `icon` key. That difference is invisible in TypeScript
   * without the flag and very visible in `JSON.stringify`, which is what a cache key and a
   * canonical digest are computed from.
   */
  const rebuild = (
    item: FoundationNavigationItem,
    icon: string | null | undefined,
    children: readonly FoundationNavigationItem[] | null | undefined,
  ): FoundationNavigationItem => ({
    id: item.id,
    label_key: item.label_key,
    route: item.route,
    order: item.order,
    required_permissions: item.required_permissions,
    ...(item.required_entitlements === undefined
      ? {}
      : { required_entitlements: item.required_entitlements }),
    ...(icon === undefined ? {} : { icon }),
    ...(children === undefined ? {} : { children }),
  });

  const decorate = (item: FoundationNavigationItem): FoundationNavigationItem => {
    const children = item.children ? item.children.map(decorate) : item.children;
    const contribution = byId.get(item.id);
    if (!contribution) return rebuild(item, item.icon, children);
    used.add(item.id);
    if (contribution.route !== item.route) {
      rejected.push({ id: item.id, reason: 'route_mismatch' });
      return rebuild(item, item.icon, children);
    }
    return rebuild(item, contribution.icon ?? item.icon, children);
  };

  const merged = server.map(decorate);
  for (const contribution of contributions) {
    if (!used.has(contribution.id)) {
      rejected.push({ id: contribution.id, reason: 'not_in_server_navigation' });
    }
  }
  return { merged, rejected };
}

/**
 * Sort a navigation level.
 *
 * Order first, then id. The tiebreak is on the id rather than the label because labels are
 * message keys resolved per locale, and a tree that reshuffles when a customer switches to
 * German is a tree nobody can build muscle memory for.
 */
export function sortNavigation(
  items: readonly FoundationNavigationItem[],
): readonly FoundationNavigationItem[] {
  return [...items]
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((item) => (item.children ? { ...item, children: sortNavigation(item.children) } : item));
}
