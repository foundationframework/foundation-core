import { describe, it, expect } from 'vitest';
import { InMemoryCommandProvider, resolveCommandExecution } from '../src/command-provider.js';
import type { CommandContribution } from '@ottili/foundation-contracts/manifest';
import type { FoundationContext } from '../src/context.js';

// Regression captured 2026-10-15 (pass 12/3 TEST+FIX): the monotonic-revision fix for
// InMemoryCommandProvider (pass 11 changed Date.now() -> a counter) made `revision` bump on
// every call that touched the ledger. This file pins the contract that reads must NOT move
// the revision: a consumer re-rendering with the same revision must skip a refresh it needs
// (ch. 17: reads are keyed by revision). `generated_at` is intentionally a per-call
// timestamp and is excluded from the identity assertion.
function contrib(over: Partial<CommandContribution> = {}): CommandContribution {
  return {
    id: 'cmd.customers',
    command_id: 'cmd.customers',
    route: '/customers',
    title: 'Customers',
    category: 'navigation',
    available: true,
    ...over,
  } as CommandContribution;
}

function ctx(company: string): FoundationContext {
  return {
    company: { id: company, name: company, locale: 'en', timezone: 'UTC' },
  } as unknown as FoundationContext;
}

describe('command-provider-tenant-r3-12 regression', () => {
  it('resolveCommandExecution does not move the provider revision (reads are revision-stable)', async () => {
    const provider = new InMemoryCommandProvider([contrib({ route: '/customers' })], 'company-1');
    const beforeRev = provider.snapshot().revision;
    const snap = await provider.list({ context: ctx('company-1') });
    resolveCommandExecution(contrib({ route: '/customers' }), snap, ctx('company-1'));
    resolveCommandExecution(contrib({ route: '/customers' }), snap, ctx('company-1'));
    expect(provider.snapshot().revision).toBe(beforeRev);
  });

  it('the ledger stays empty of grants after a read-only resolve (no phantom consent rows)', async () => {
    const provider = new InMemoryCommandProvider([contrib({ route: '/customers' })], 'company-1');
    const snap = await provider.list({ context: ctx('company-1') });
    resolveCommandExecution(contrib({ route: '/customers' }), snap, ctx('company-1'));
    expect(provider.snapshot().consents).toHaveLength(0);
  });
});
