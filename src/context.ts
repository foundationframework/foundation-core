// @ottili/foundation-core — subpath "./context"
//
// The one place a Foundation bootstrap response becomes a runtime context, and the only place
// the preferences wire format is translated.
//
// `O@5af72b13:packages/foundation/core/src/context.ts` did this translation too, and it was
// correct as far as it went. What it lacked was a boundary: the transport handed it
// `(payload as { data: T }).data` and it mapped whatever arrived. `preferencesFromBootstrap`
// then read `data.preferences.locale` from an object nothing had checked, and its sibling
// `fromWirePreferences` in the transport filled the gaps with `String(wire.locale ?? "en")`,
// `Number(wire.ui_scale ?? 100)` and `Boolean(wire.reduced_motion)` — so a 2xx body that had
// lost half its fields produced a context with a plausible German timezone and a 100 % UI
// scale, and no code path could tell that apart from a real answer.
//
// Here the translation is total in the other direction: `readBootstrap` validates against the
// canonical schema before it maps anything, and `readPreferences` refuses rather than defaults.
// Nothing in this module casts, and nothing supplies a value the server did not send.

import {
  validateFoundationBootstrap,
  validateFoundationPreferences,
  validateFoundationPreferencesPatch,
} from '@ottili/foundation-contracts/bootstrap';
import type {
  FoundationBootstrap,
  FoundationPreferenceSnapshot,
  FoundationPreferencesPatch,
  FoundationReasonCode,
} from '@ottili/foundation-contracts/bootstrap';

export const MODULE_ID = 'ottili.foundation.core/context' as const;

// ------------------------------------------------------------------ the runtime context shape

export interface FoundationActor {
  readonly subjectId: string;
  readonly actorType: 'user' | 'service' | 'operator';
  readonly displayName: string;
  readonly avatarUrl: string | null;
  /** Set only while an audited operator context is open. Never a generic superadmin flag. */
  readonly operatorContextId: string | null;
}

export interface FoundationSession {
  readonly sessionId: string;
  /**
   * The generation this context was built against.
   *
   * Carried into every cache key and every stream binding so that a response produced before a
   * sign-out, revocation, credential reset or account switch is identifiable as such. The
   * client never decides on it — `services/auth` does — but a client that did not carry it
   * could not tell a stale answer from a current one either.
   */
  readonly generation: number;
  readonly scopeEpoch: number;
  readonly expiresAt: string;
  readonly assuranceLevel: number;
  readonly reauthenticationRequired: boolean;
}

export interface FoundationCompany {
  readonly companyId: string;
  /** Routing metadata only. The id above is the authority (chapter 27). */
  readonly slug: string;
  readonly displayName: string;
  readonly contextRevision: string;
  readonly membershipRole: string;
}

export interface FoundationProduct {
  readonly productId: string;
  readonly grantState: 'active' | 'locked' | 'suspended';
  readonly manifestRevision: string;
}

export interface FoundationLocalization {
  readonly locale: string;
  readonly timezone: string;
  /** Company currency stays authoritative over any personal preference. */
  readonly currency: string;
}

/**
 * The authorization snapshot, as sets and maps for lookup.
 *
 * Named `snapshot` throughout rather than `permissions` alone, because the name is the only
 * thing standing between a reader and the assumption that this decides something. It does not:
 * `policyRevision` is here so a surface can notice that what it is holding is older than the
 * decision the server would make now, and `@ottili/foundation-core/policy` will not answer a
 * question about a mutation from it at all.
 */
export interface FoundationAuthorizationSnapshot {
  readonly policyRevision: string;
  readonly entitlementRevision: string;
  readonly permissions: ReadonlySet<string>;
  readonly entitledProducts: ReadonlySet<string>;
  readonly entitledCapabilities: ReadonlySet<string>;
  readonly limits: ReadonlyMap<string, number>;
}

export interface FoundationContext {
  readonly revision: string;
  readonly generatedAt: string;
  readonly actor: FoundationActor;
  readonly session: FoundationSession;
  readonly company: FoundationCompany;
  readonly product: FoundationProduct;
  readonly localization: FoundationLocalization;
  readonly authorization: FoundationAuthorizationSnapshot;
}

export interface FoundationPreferences {
  readonly locale: string;
  readonly timezone: string;
  readonly currency: string;
  readonly theme: 'light' | 'dark' | 'system';
  readonly density: 'compact' | 'comfortable' | 'spacious';
  readonly reducedMotion: boolean;
  readonly highContrast: boolean;
  readonly uiScale: number;
  readonly screenReaderOptimized: boolean;
}

// --------------------------------------------------------------------------- reading the wire

export type ReadResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly reason: FoundationReasonCode;
      readonly violations: readonly { readonly path: string; readonly keyword: string }[];
    };

const violated = <T>(
  reason: FoundationReasonCode,
  violations: readonly { readonly path: string; readonly keyword: string }[],
): ReadResult<T> => ({ ok: false, reason, violations });

/**
 * Validate a bootstrap payload and map it, or refuse.
 *
 * The version check comes first and is separate from the schema check, so an unknown
 * `schema_version` reports `contract_version_unknown` rather than a list of field violations
 * against a schema the payload never claimed to satisfy. A consumer needs those apart: the
 * first means "upgrade", the second means "the server is wrong".
 */
export type BootstrapReadResult =
  | { readonly ok: true; readonly value: FoundationContext; readonly document: FoundationBootstrap }
  | {
      readonly ok: false;
      readonly reason: FoundationReasonCode;
      readonly violations: readonly { readonly path: string; readonly keyword: string }[];
    };

export function readBootstrap(payload: unknown): BootstrapReadResult {
  const version =
    typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>)['schema_version']
      : undefined;
  if (version !== 'ottili.foundation.bootstrap/v2') {
    return {
      ok: false,
      reason: 'contract_version_unknown',
      violations: [{ path: '$.schema_version', keyword: 'const' }],
    };
  }

  const violations = validateFoundationBootstrap(payload);
  if (violations.length > 0) {
    return {
      ok: false,
      reason: 'contract_violation',
      violations: violations.map(({ path, keyword }) => ({ path, keyword })),
    };
  }

  const document = payload as FoundationBootstrap;
  return { ok: true, value: contextFromBootstrap(document), document };
}

/**
 * Validate a preferences payload and map it, or refuse.
 *
 * Separate from `readBootstrap` because preferences arrive on their own too — a write echoes
 * the new snapshot back — and the failure must read identically on both paths. The v1 client
 * had two mappers, `fromWirePreferences` in the transport and `preferencesFromBootstrap` in
 * core, which disagreed about what a missing field meant.
 */
export function readPreferences(payload: unknown): ReadResult<FoundationPreferences> {
  const violations = validateFoundationPreferences(payload);
  if (violations.length > 0) {
    return violated(
      'contract_violation',
      violations.map(({ path, keyword }) => ({ path, keyword })),
    );
  }
  return { ok: true, value: preferencesFromWire(payload as FoundationPreferenceSnapshot) };
}

/**
 * Validate a preferences patch before it is sent.
 *
 * Egress validation matters as much as ingress here: a patch with an out-of-range `ui_scale`
 * that the server happens to store is a value the next read will refuse, which turns one bad
 * write into a permanently unreadable preference record.
 */
export function writePreferences(
  patch: Partial<FoundationPreferences>,
): ReadResult<FoundationPreferencesPatch> {
  const wire = preferencesToWire(patch);
  const violations = validateFoundationPreferencesPatch(wire);
  if (violations.length > 0) {
    return violated(
      'contract_violation',
      violations.map(({ path, keyword }) => ({ path, keyword })),
    );
  }
  return { ok: true, value: wire };
}

// ------------------------------------------------------------------- the mapping, exhaustively

/**
 * Wire to runtime, member by member.
 *
 * Written out rather than derived from a key transformation on purpose. A generic
 * `snake_case → camelCase` walk maps a field the contract does not have as readily as one it
 * does, which is the same thing as not checking. Every line here corresponds to a required
 * member of `preferenceSnapshot`, so a member added to the contract without being added here
 * fails to compile.
 */
export function preferencesFromWire(wire: FoundationPreferenceSnapshot): FoundationPreferences {
  return Object.freeze({
    locale: wire.locale,
    timezone: wire.timezone,
    currency: wire.currency,
    theme: wire.theme,
    density: wire.density,
    reducedMotion: wire.reduced_motion,
    highContrast: wire.high_contrast,
    uiScale: wire.ui_scale,
    screenReaderOptimized: wire.screen_reader_optimized,
  });
}

/** Runtime to wire. Only members the caller actually set are emitted; a patch names changes. */
export function preferencesToWire(
  patch: Partial<FoundationPreferences>,
): FoundationPreferencesPatch {
  const wire: Record<string, unknown> = {};
  if (patch.locale !== undefined) wire['locale'] = patch.locale;
  if (patch.timezone !== undefined) wire['timezone'] = patch.timezone;
  if (patch.currency !== undefined) wire['currency'] = patch.currency;
  if (patch.theme !== undefined) wire['theme'] = patch.theme;
  if (patch.density !== undefined) wire['density'] = patch.density;
  if (patch.reducedMotion !== undefined) wire['reduced_motion'] = patch.reducedMotion;
  if (patch.highContrast !== undefined) wire['high_contrast'] = patch.highContrast;
  if (patch.uiScale !== undefined) wire['ui_scale'] = patch.uiScale;
  if (patch.screenReaderOptimized !== undefined) {
    wire['screen_reader_optimized'] = patch.screenReaderOptimized;
  }
  return wire as FoundationPreferencesPatch;
}

export function contextFromBootstrap(data: FoundationBootstrap): FoundationContext {
  return Object.freeze({
    revision: data.revision,
    generatedAt: data.generated_at,
    actor: Object.freeze({
      subjectId: data.actor.subject_id,
      actorType: data.actor.actor_type,
      displayName: data.actor.display_name,
      avatarUrl: data.actor.avatar_url ?? null,
      operatorContextId: data.actor.operator_context_id ?? null,
    }),
    session: Object.freeze({
      sessionId: data.session.session_id,
      generation: data.session.generation,
      scopeEpoch: data.session.scope_epoch,
      expiresAt: data.session.expires_at,
      assuranceLevel: data.session.assurance_level,
      reauthenticationRequired: data.session.reauthentication_required,
    }),
    company: Object.freeze({
      companyId: data.company.company_id,
      slug: data.company.slug,
      displayName: data.company.display_name,
      contextRevision: data.company.context_revision,
      membershipRole: data.company.membership_role,
    }),
    product: Object.freeze({
      productId: data.product.product_id,
      grantState: data.product.grant_state,
      manifestRevision: data.product.manifest_revision,
    }),
    localization: Object.freeze({
      locale: data.preferences.locale,
      timezone: data.preferences.timezone,
      currency: data.preferences.currency,
    }),
    authorization: Object.freeze({
      policyRevision: data.permissions.policy_revision,
      entitlementRevision: data.entitlements.snapshot_revision,
      permissions: new Set(data.permissions.granted),
      entitledProducts: new Set(data.entitlements.products),
      entitledCapabilities: new Set(data.entitlements.capabilities),
      limits: new Map(data.entitlements.limits.map((l) => [l.limit_id, l.value] as const)),
    }),
  });
}

/**
 * Whether a context describes the scope that was asked for.
 *
 * Separate from `readBootstrap` because it answers a different question. The schema says whether
 * the document is *well formed*; this says whether it is *the answer to this request*. A
 * perfectly valid bootstrap for another company is exactly what a misconfigured cache or a
 * mis-routed gateway produces, and no downstream check would catch it — the document would be
 * internally consistent all the way down.
 *
 * Exported so the client and the conformance harness share one implementation. Two copies of a
 * tenant check is one copy too many.
 */
export function matchesScope(
  context: FoundationContext,
  scope: {
    readonly companyId: string;
    readonly productId: string;
    readonly subjectId: string;
  },
): boolean {
  return (
    context.company.companyId === scope.companyId &&
    context.product.productId === scope.productId &&
    context.actor.subjectId === scope.subjectId
  );
}

// --------------------------------------------------------------------------- change detection

export type ContextChange =
  | 'actor'
  | 'company'
  | 'product'
  | 'scope_epoch'
  | 'session_generation'
  | 'context_revision'
  | 'policy_revision'
  | 'entitlement_revision';

/**
 * Everything that moved between two contexts, named.
 *
 * Named rather than boolean because the consequences differ and a caller that cannot tell them
 * apart has to take the worst action every time. A changed policy revision invalidates
 * permission-derived rendering; a changed scope epoch cancels in-flight work and drops caches;
 * a changed actor invalidates literally everything. The v1 `contextChanged` returned a boolean
 * and every caller responded by reloading the world.
 */
export function contextChanges(
  previous: FoundationContext | null,
  next: FoundationContext,
): readonly ContextChange[] {
  if (previous === null) return ['actor', 'company', 'product', 'scope_epoch'];
  const changes: ContextChange[] = [];
  if (previous.actor.subjectId !== next.actor.subjectId) changes.push('actor');
  if (previous.company.companyId !== next.company.companyId) changes.push('company');
  if (previous.product.productId !== next.product.productId) changes.push('product');
  if (previous.session.scopeEpoch !== next.session.scopeEpoch) changes.push('scope_epoch');
  if (previous.session.generation !== next.session.generation) changes.push('session_generation');
  if (previous.company.contextRevision !== next.company.contextRevision) {
    changes.push('context_revision');
  }
  if (previous.authorization.policyRevision !== next.authorization.policyRevision) {
    changes.push('policy_revision');
  }
  if (previous.authorization.entitlementRevision !== next.authorization.entitlementRevision) {
    changes.push('entitlement_revision');
  }
  return changes;
}

/** Whether a change requires company-scoped work to be cancelled and its caches dropped. */
export function requiresScopeReset(changes: readonly ContextChange[]): boolean {
  return (
    changes.includes('actor') ||
    changes.includes('company') ||
    changes.includes('product') ||
    changes.includes('scope_epoch')
  );
}
