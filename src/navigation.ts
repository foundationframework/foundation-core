// @ottili/foundation-core — subpath "./navigation"
//
// Resolving the server's navigation against the current context: which entries are drawn, where
// each one points, and what a company switch does to the route the user is currently on.
//
// The company-switch rule is ported from `O@5af72b13:packages/foundation/context/src/
// switching.ts` and it is the interesting one. A route containing a record id belongs to the
// company that issued the id. Carrying it into another company at best 404s and at worst lands
// on an unrelated record with the same shape of id, so a record route falls back to the product
// default while a list route carries over.

import type { FoundationNavigationItem } from '@ottili/foundation-contracts/bootstrap';
import type { ResolvedNavigationItem } from '@ottili/foundation-contracts/manifest';
import type { FoundationContext } from './context.js';
import { visibility } from './policy.js';
import { sortNavigation } from './merge.js';

export const MODULE_ID = 'ottili.foundation.core/navigation' as const;

/** `/c/{slug}{path}` — the company scope travels in the path, never in a cookie or a header. */
export function companyScopedHref(slug: string, path: string): string {
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `/c/${slug}${suffix === '/' ? '' : suffix}`;
}

export interface ParsedCompanyRoute {
  readonly slug: string;
  readonly path: string;
}

export function parseCompanyRoute(pathname: string): ParsedCompanyRoute | null {
  const match = /^\/c\/([a-z0-9][a-z0-9-]*)(\/.*)?$/.exec(pathname);
  if (!match) return null;
  return { slug: match[1] as string, path: match[2] ?? '/' };
}

/**
 * Segments that look like a record identifier.
 *
 * Canonical Ottili ids first, then the two legacy shapes still in v1 routes: a bare number and a
 * UUID. Kept as an exported list so a product with an unusual id shape can extend it rather
 * than reimplement the check and get the fallback wrong in its own way.
 */
export const RECORD_SEGMENT_PATTERNS: readonly RegExp[] = Object.freeze([
  /^[a-z][a-z0-9]{1,15}_[0-9ABCDEFGHJKMNPQRSTVWXYZ]{16,32}$/,
  /^\d+$/u,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
]);

export function isRecordRoute(
  path: string,
  patterns: readonly RegExp[] = RECORD_SEGMENT_PATTERNS,
): boolean {
  return path
    .split('/')
    .filter(Boolean)
    .some((segment) => patterns.some((pattern) => pattern.test(segment)));
}

export interface CompanySwitchPlan {
  readonly targetHref: string;
  /** False when the current route could not carry over and the default was used instead. */
  readonly routePreserved: boolean;
  readonly requiresUnsavedConfirmation: boolean;
  /** Everything the caller must do once the switch is committed, in order. */
  readonly effects: readonly CompanySwitchEffect[];
}

export type CompanySwitchEffect =
  | 'cancel-scoped-requests'
  | 'close-scoped-streams'
  | 'drop-scoped-caches'
  | 'drop-scoped-queues'
  | 'purge-degraded-snapshot'
  | 'refetch-bootstrap';

/**
 * The order matters and is not alphabetical.
 *
 * Cancel before dropping: a request still in flight will write its result into a cache that has
 * already been cleared, and the entry it leaves behind belongs to the company the user just
 * left. Purge the snapshot before refetching, so a failure of the refetch cannot be answered
 * from an artifact bound to the previous company.
 */
const SWITCH_EFFECTS: readonly CompanySwitchEffect[] = Object.freeze([
  'cancel-scoped-requests',
  'close-scoped-streams',
  'drop-scoped-caches',
  'drop-scoped-queues',
  'purge-degraded-snapshot',
  'refetch-bootstrap',
]);

export function planCompanySwitch(input: {
  readonly currentPathname: string;
  readonly targetSlug: string;
  readonly productDefaultPath: string;
  readonly hasUnsavedChanges: boolean;
  readonly recordPatterns?: readonly RegExp[];
}): CompanySwitchPlan {
  const parsed = parseCompanyRoute(input.currentPathname);
  const carry = parsed !== null && !isRecordRoute(parsed.path, input.recordPatterns);
  const path = carry ? (parsed as ParsedCompanyRoute).path : input.productDefaultPath;
  return {
    targetHref: companyScopedHref(input.targetSlug, path),
    routePreserved: carry,
    requiresUnsavedConfirmation: input.hasUnsavedChanges,
    effects: SWITCH_EFFECTS,
  };
}

/**
 * Flatten the tree into what the shell draws.
 *
 * An entry the actor may not open is dropped rather than disabled, and the drop is presentation
 * only: `services/gateway` refuses the route regardless of what any client drew. A test asserts
 * both halves, because a client-side filter that is trusted as a control is the failure this
 * comment exists to prevent someone reintroducing.
 */
export function resolveNavigation(
  items: readonly FoundationNavigationItem[],
  context: FoundationContext,
): readonly ResolvedNavigationItem[] {
  const out: ResolvedNavigationItem[] = [];
  const walk = (list: readonly FoundationNavigationItem[], depth: number): void => {
    for (const item of sortNavigation(list)) {
      const permitted =
        visibility(context, {
          permissions: item.required_permissions,
          entitlements: item.required_entitlements ?? [],
        }).kind === 'show';
      if (!permitted) continue;
      out.push({
        item,
        depth,
        href: companyScopedHref(context.company.slug, item.route),
        permitted,
      });
      if (item.children) walk(item.children, depth + 1);
    }
  };
  walk(items, 0);
  return out;
}
