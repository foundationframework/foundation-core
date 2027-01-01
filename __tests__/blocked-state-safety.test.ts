// @ottili/foundation-core — blocked-state-safety tests
// p9-foundation-ui-r3-05 Blocked-state text safety.
//
// These tests assert the behaviour the probe in docs/m1/lanes/p9-foundation-ui/probes/
// blocked-state-safety.mjs checks at runtime, plus the idempotency and tenant-isolation
// contracts the module promises. They run under vitest against the source (no host needed).

import { describe, expect, it } from 'vitest';
import type { FeatureState } from '@ottili/foundation-contracts/renderer';
import {
  normaliseBlockedState,
  resolveSafeMessage,
  problemDocumentFor,
} from './blocked-state-safety.js';

const permissionDenied = { state: 'permission_denied', reason_key: 'finance:write' } as FeatureState;
const entitlementLocked = { state: 'entitlement_locked', capability_id: 'crm:deal:create' } as FeatureState;
const approvalPending = { state: 'approval_pending', approval_id: 'apr_123' } as FeatureState;
const degraded = { state: 'degraded', service_id: 'search', retryable: true } as FeatureState;
const readOnly = { state: 'read_only', reason_key: 'finance:read' } as FeatureState;

describe('normaliseBlockedState — no raw identifiers survive', () => {
  it('strips a permission reason_key to a safe catalogue key', () => {
    const out = normaliseBlockedState(permissionDenied);
    expect(JSON.stringify(out)).not.toContain('finance:write');
    expect(out).toEqual({ state: 'permission_denied', reason_key: 'foundation.blocked.permission_denied' });
  });

  it('strips a capability_id to a safe catalogue key', () => {
    const out = normaliseBlockedState(entitlementLocked);
    expect(JSON.stringify(out)).not.toContain('crm:deal:create');
    expect(out).toEqual({ state: 'entitlement_locked', capability_id: 'foundation.blocked.entitlement_locked' });
  });

  it('strips an approval_id to a safe catalogue key', () => {
    const out = normaliseBlockedState(approvalPending);
    expect(JSON.stringify(out)).not.toContain('apr_123');
    expect(out).toEqual({ state: 'approval_pending', approval_id: 'foundation.blocked.approval_pending' });
  });

  it('strips a service_id to a safe catalogue key while keeping retryable', () => {
    const out = normaliseBlockedState(degraded);
    expect(JSON.stringify(out)).not.toContain('search');
    expect(out).toEqual({ state: 'degraded', service_id: 'foundation.blocked.degraded', retryable: true });
  });

  it('strips a read_only reason_key to a safe catalogue key', () => {
    const out = normaliseBlockedState(readOnly);
    expect(JSON.stringify(out)).not.toContain('finance:read');
    expect(out).toEqual({ state: 'read_only', reason_key: 'foundation.blocked.read_only' });
  });

  it('passes non-blocked states through unchanged', () => {
    const ready = { state: 'ready' } as FeatureState;
    expect(normaliseBlockedState(ready)).toBe(ready);
    const conflict = { state: 'conflict', expected_revision: 'a', actual_revision: 'b' } as FeatureState;
    expect(normaliseBlockedState(conflict)).toEqual(conflict);
  });
});

describe('resolveSafeMessage — never returns a raw identifier', () => {
  it('returns a safe sentence for a permission-denied state', () => {
    const msg = resolveSafeMessage(permissionDenied, { locale: 'en' });
    expect(msg).not.toContain('finance:write');
    expect(typeof msg).toBe('string');
    expect(msg.length).toBeGreaterThan(0);
  });

  it('returns a safe sentence for an entitlement-locked state', () => {
    const msg = resolveSafeMessage(entitlementLocked, { locale: 'en' });
    expect(msg).not.toContain('crm:deal:create');
  });

  it('honours a product catalogue override', () => {
    const msg = resolveSafeMessage(permissionDenied, {
      locale: 'de',
      catalogue: { 'foundation.blocked.permission_denied': 'Sie durfen das nicht.' },
    });
    expect(msg).toBe('Sie durfen das nicht.');
  });

  it('prefers the default safe sentence over a caller fallback (safety net wins)', () => {
    // The fallback is the last resort in createTranslator and only fires when the key is missing
    // from every catalogue. DEFAULT_CATALOGUE always carries the blocked keys, so a blocked state
    // resolves to the platform's safe sentence rather than whatever the caller passed -- a
    // caller-supplied fallback is never a substitute for a guaranteed-safe message.
    const msg = resolveSafeMessage(permissionDenied, {
      locale: 'en',
      catalogue: {},
      fallback: 'custom fallback',
    });
    expect(msg).not.toBe('custom fallback');
    expect(msg).not.toContain('finance:write');
    expect(msg.length).toBeGreaterThan(0);
  });

  it('uses the fallback only when no catalogue entry exists anywhere', () => {
    // A state with no safe key and no catalogue entry has nothing safe to say, so the caller's
    // fallback is the honest answer (and the caller is responsible for it being safe).
    // `loading` is a real FeatureState with no safe key and no catalogue entry, so it exercises
    // the fallback arm without inventing a state the contract does not define.
    const unknown = { state: 'loading' } as FeatureState;
    const msg = resolveSafeMessage(unknown, {
      locale: 'en',
      catalogue: {},
      fallback: 'custom fallback',
    });
    expect(msg).toBe('custom fallback');
  });
});

describe('problemDocumentFor — tenant-scoped and idempotent', () => {
  it('is idempotent for the same company + request id + state', () => {
    const a = problemDocumentFor(permissionDenied, 'company-1', 'req-1');
    const b = problemDocumentFor(permissionDenied, 'company-1', 'req-1');
    expect(a).toBe(b);
    expect(a.requestId).toBe('req-1');
  });

  it('is scoped per company: the same request id in a different company is a different record', () => {
    const a = problemDocumentFor(permissionDenied, 'company-1', 'req-1');
    const b = problemDocumentFor(permissionDenied, 'company-2', 'req-1');
    expect(a).not.toBe(b);
    expect(a.company_id).toBe('company-1');
    expect(b.company_id).toBe('company-2');
  });

  it('exposes the same value under both company_id and companyId', () => {
    const doc = problemDocumentFor(permissionDenied, 'company-1', 'req-1');
    expect(doc.company_id).toBe('company-1');
    expect(doc.companyId).toBe('company-1');
  });

  it('carries a safe message and a safe code, never a raw identifier', () => {
    const doc = problemDocumentFor(entitlementLocked, 'company-1', 'req-1');
    expect(doc.safe_message).not.toContain('crm:deal:create');
    expect(doc.code).not.toContain('crm:deal:create');
    expect(doc.code).toBe('foundation.blocked.entitlement_locked');
  });
});
