// @ottili/foundation-core — office-consent-provider tests
// p9-foundation-ui-r3-09 Command surface and renderer (GAP-24 consent half).
//
// These tests exercise the consent provider contract and the "most recent per scope" map the
// renderer uses to decide whether a consent scope still gates an install. Written first; the
// implementation in `office-consent-provider.ts` lands right after.

import { describe, expect, it } from 'vitest';
import type { FoundationContext } from './context.js';
import {
  isConsentScopeEffective,
  latestConsentsByScope,
  type OfficeConsentItem,
  type OfficeConsentPage,
  type OfficeConsentProvider,
} from './office-consent-provider.js';

const item = (over: Partial<OfficeConsentItem> = {}): OfficeConsentItem => ({
  consent_id: 'c1',
  scope: 'office:ai',
  granted: true,
  legal_basis: 'consent',
  actor_ref: 'usr_1',
  ...over,
});

const page = (items: readonly OfficeConsentItem[]): OfficeConsentPage => ({
  revision: 'rev-1',
  generated_at: '2026-10-13T00:00:00.000Z',
  items: [...items],
});

describe('latestConsentsByScope — most-recent-per-scope, never a silent unset', () => {
  it('keeps the highest consent_id per scope', () => {
    const map = latestConsentsByScope([
      item({ consent_id: 'c0', scope: 'office:ai' }),
      item({ consent_id: 'c1', scope: 'office:ai' }),
      item({ consent_id: 'c2', scope: 'office:files' }),
    ]);
    expect(map.get('office:ai')).toBe('c1');
    expect(map.get('office:files')).toBe('c2');
  });

  it('returns an empty map for an empty page', () => {
    expect(latestConsentsByScope([]).size).toBe(0);
  });
});

describe('isConsentScopeEffective — the renderer gate', () => {
  const now = new Date('2026-10-13T00:00:00.000Z');
  const granted = item({ granted_at: '2026-10-01T00:00:00.000Z' });

  it('is effective when granted, latest and unexpired', () => {
    expect(isConsentScopeEffective(granted, now, new Map([['office:ai', 'c1']]))).toBe(true);
  });

  it('is not effective when withdrawn (granted:false is a record, not a missing one)', () => {
    expect(isConsentScopeEffective(item({ granted: false }), now, new Map([['office:ai', 'c1']]))).toBe(false);
  });

  it('is not effective when a later record supersedes it', () => {
    expect(
      isConsentScopeEffective(item({ consent_id: 'c0', superseded_by: 'c1' }), now, new Map([['office:ai', 'c1']])),
    ).toBe(false);
  });

  it('is not effective when expired', () => {
    expect(
      isConsentScopeEffective(item({ expires_at: '2026-10-12T00:00:00.000Z' }), now, new Map([['office:ai', 'c1']])),
    ).toBe(false);
  });
});

describe('OfficeConsentProvider — the contract shape', () => {
  it('is a structurally valid provider', async () => {
    const provider: OfficeConsentProvider = {
      id: 'ottili.foundation.core/office-consent',
      priority: 0,
      list: async () => page([]),
    };
    const result = await provider.list({ context: {} as unknown as FoundationContext });
    expect(result.revision).toBe('rev-1');
    expect(result.items).toHaveLength(0);
  });
});
