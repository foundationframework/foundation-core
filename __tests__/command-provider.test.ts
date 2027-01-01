// @ottili/foundation-core — command-provider tests
// p9-foundation-ui-r3-09 Command surface and renderer (GAP-24 provider half).
//
// These tests exercise the provider contract and the resolution helper the palette renderer
// depends on. They run under vitest against the source (no host needed), exactly like the
// sibling `blocked-state-safety.test.ts`.

import { describe, expect, it } from 'vitest';
import type { CommandContribution } from '@ottili/foundation-contracts/manifest';
import type { FoundationContext } from './context.js';
import {
  commandTarget,
  resolveCommandExecution,
  isConsentScopeEffective,
  type CommandProviderSnapshot,
  type OfficeConsentItem,
} from './command-provider.js';

const ctx = { revision: 'r1' } as unknown as FoundationContext;

const contrib = (over: Partial<CommandContribution> = {}): CommandContribution => ({
  command_id: 'cmd.one',
  owner: { kind: 'platform' },
  title_key: 'cmd.one.title',
  ...over,
});

const snap = (entries: CommandProviderSnapshot['entries'], consents: OfficeConsentItem[] = []): CommandProviderSnapshot => ({
  revision: 'rev-1',
  generated_at: '2026-10-13T00:00:00.000Z',
  entries,
  consents,
});

const entry = (over: Partial<CommandProviderSnapshot['entries'][number]> = {}) => ({
  command_id: 'cmd.one',
  label_key: 'cmd.one.title',
  category: 'commands',
  keywords: [],
  available: true,
  ...over,
});

describe('commandTarget — a contribution points at exactly one behaviour', () => {
  it('resolves a route contribution to navigate', () => {
    expect(commandTarget(contrib({ route: '/customers' }))).toEqual({ kind: 'navigate', route: '/customers' });
  });

  it('resolves an action contribution to action', () => {
    expect(commandTarget(contrib({ action_id: 'hq.customer.read' }))).toEqual({ kind: 'action', actionId: 'hq.customer.read' });
  });

  it('refuses a contribution carrying both route and action', () => {
    const t = commandTarget(contrib({ route: '/x', action_id: 'x.run' }));
    expect(t).toEqual({ kind: 'invalid', reason: 'ambiguous_target' });
  });

  it('refuses a contribution carrying neither', () => {
    expect(commandTarget(contrib())).toEqual({ kind: 'invalid', reason: 'no_target' });
  });
});

describe('resolveCommandExecution — discovery and execution are separate', () => {
  it('returns navigate for an enabled route entry', () => {
    const r = resolveCommandExecution(contrib({ route: '/customers' }), snap([entry()]), ctx);
    expect(r).toEqual({ kind: 'navigate', target: { kind: 'navigate', route: '/customers' } });
  });

  it('returns action for an enabled action entry', () => {
    const r = resolveCommandExecution(contrib({ action_id: 'hq.customer.read' }), snap([entry()]), ctx);
    expect(r.kind).toBe('action');
  });

  it('blocks an entry that is present but disabled, and never throws', () => {
    const r = resolveCommandExecution(
      contrib({ command_id: 'secret.run', action_id: 'secret.run' }),
      snap([entry({ command_id: 'secret.run', available: false, unavailable_reason: 'permission_missing' })]),
      ctx,
    );
    expect(r).toEqual({ kind: 'blocked', reason: 'permission_missing', requires_step_up: false });
  });

  it('reports step-up when the entry requires it — a step-up entry is blocked, not runnable', () => {
    const r = resolveCommandExecution(
      contrib({ command_id: 'pay.run', action_id: 'pay.run' }),
      snap([entry({ command_id: 'pay.run', available: true, requires_step_up: true })]),
      ctx,
    );
    expect(r).toEqual({ kind: 'blocked', reason: 'dependency_degraded', requires_step_up: true });
  });

  it('is invalid when the contribution itself is malformed, regardless of the snapshot', () => {
    const r = resolveCommandExecution(contrib({ route: '/x', action_id: 'x.run' }), snap([entry()]), ctx);
    expect(r).toEqual({ kind: 'invalid', reason: 'ambiguous_target' });
  });
});

describe('isConsentScopeEffective — a withdrawal is a versioned record', () => {
  const now = new Date('2026-10-13T00:00:00.000Z');
  const granted: OfficeConsentItem = {
    consent_id: 'c1', scope: 'office:ai', granted: true, legal_basis: 'consent',
    actor_ref: 'usr_1', granted_at: '2026-10-01T00:00:00.000Z',
  };
  const superseded: OfficeConsentItem = { ...granted, consent_id: 'c0', superseded_by: 'c1' };
  const withdrawn: OfficeConsentItem = { ...granted, granted: false };
  const expired: OfficeConsentItem = { ...granted, expires_at: '2026-10-12T00:00:00.000Z' };

  it('is effective when granted, latest for its scope and unexpired', () => {
    expect(isConsentScopeEffective(granted, now, new Map([['office:ai', 'c1']]))).toBe(true);
  });

  it('is not effective when a later record supersedes it', () => {
    expect(isConsentScopeEffective(superseded, now, new Map([['office:ai', 'c1']]))).toBe(false);
  });

  it('is not effective when withdrawn', () => {
    expect(isConsentScopeEffective(withdrawn, now, new Map([['office:ai', 'c1']]))).toBe(false);
  });

  it('is not effective when expired', () => {
    expect(isConsentScopeEffective(expired, now, new Map([['office:ai', 'c1']]))).toBe(false);
  });
});
