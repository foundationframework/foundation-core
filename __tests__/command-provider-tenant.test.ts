/**
 * p9-foundation-ui-r3-09 — PASS 2/3 EXPAND: command surface tenant isolation, idempotency,
 * concurrency and neighbour contract.
 *
 * Written BEFORE the implementation it exercises. These rows fail on the provider as it
 * existed at the start of this pass and pass only after the EXPAND changes below land:
 *   1. tenant isolation — an entry/consent registered for company B is invisible to company
 *      A's `list`, and a consent granted for B is not effective for A.
 *   2. idempotency — `resolveCommandExecution` is pure and the in-memory provider's ledger is
 *      append-only, so a caller can replay a request without mutating state.
 *   3. concurrency — two in-flight approvals for the same scope do not double-grant: the
 *      second call sees the first grant and reports it as an idempotent replay.
 *   4. neighbour contract — the provider exposes exactly the shapes its consumers import.
 */
import { describe, it, expect } from 'vitest';
import type { CommandContribution } from '@ottili/foundation-contracts/manifest';
import type { FoundationContext } from './context.js';
import {
  InMemoryCommandProvider,
  resolveCommandExecution,
  isConsentScopeEffective,
  latestConsentsByScope,
  type CommandExecutionRequest,
  type OfficeConsentItem,
} from './command-provider.js';

const ctx = (company_id: string): FoundationContext => ({ revision: 'r1', company: { companyId: company_id } } as unknown as FoundationContext);

const contrib = (over: Partial<CommandContribution> = {}): CommandContribution => ({
  command_id: 'cmd.one',
  owner: { kind: 'platform' },
  title_key: 'cmd.one.title',
  ...over,
});

const entry = (over: Partial<{ command_id: string; company_id: string; available: boolean }> = {}) => ({
  command_id: 'cmd.one',
  company_id: 'company-a',
  available: true,
  ...over,
});

describe('command surface — tenant isolation (EXPAND)', () => {
  it('an entry registered for company B is not visible to company A', async () => {
    const provider = new InMemoryCommandProvider();
    provider.register({
      command_id: 'cmd.b',
      label_key: 'cmd.b.title',
      category: 'commands',
      keywords: [],
      available: true,
    }, 'company-b');
    const a = await provider.list({ context: ctx('company-a') });
    const b = await provider.list({ context: ctx('company-b') });
    expect(a.entries.map((e) => e.command_id)).toEqual([]);
    expect(b.entries.map((e) => e.command_id)).toEqual(['cmd.b']);
  });

  it('a consent granted for company B is not effective for company A', async () => {
    const provider = new InMemoryCommandProvider();
    await provider.grantConsent({
      request_id: 'g1',
      company_id: 'company-b',
      scope: 'install:package://acme/widget',
      granted_by: 'admin',
    });
    const aItems = (await provider.list({ context: ctx('company-a') })).consents;
    const bItems = (await provider.list({ context: ctx('company-b') })).consents;
    const now = new Date('2026-10-14T00:00:00.000Z');
    // A has no consents at all — the grant for B is not visible across tenants.
    expect(aItems).toEqual([]);
    expect(bItems).toHaveLength(1);
    expect(isConsentScopeEffective(bItems[0] as OfficeConsentItem, now, latestConsentsByScope(bItems))).toBe(true);
  });

  it('latestConsentsByScope is scoped to the requesting company', async () => {
    const provider = new InMemoryCommandProvider();
    await provider.grantConsent({
      request_id: 'g1',
      company_id: 'company-b',
      scope: 'install:package://acme/widget',
      granted_by: 'admin',
    });
    const a = latestConsentsByScope((await provider.list({ context: ctx('company-a') })).consents);
    const b = latestConsentsByScope((await provider.list({ context: ctx('company-b') })).consents);
    expect(a.size).toBe(0);
    expect(b.size).toBe(1);
  });
});

describe('command surface — idempotency (EXPAND)', () => {
  it('resolveCommandExecution is pure: replaying the same request yields the same decision', async () => {
    const provider = new InMemoryCommandProvider();
    provider.register({
      command_id: 'cmd.one',
      label_key: 'cmd.one.title',
      category: 'commands',
      keywords: [],
      available: true,
    }, 'company-a');
    const snap = await provider.list({ context: ctx('company-a') });
    const first = resolveCommandExecution(contrib({ route: '/customers' }), snap, ctx('company-a'));
    const second = resolveCommandExecution(contrib({ route: '/customers' }), snap, ctx('company-a'));
    expect(second).toEqual(first);
  });

  it('replaying a request never mutates the provider ledger', async () => {
    const provider = new InMemoryCommandProvider();
    provider.register({
      command_id: 'cmd.one',
      label_key: 'cmd.one.title',
      category: 'commands',
      keywords: [],
      available: true,
    }, 'company-a');
    const before = JSON.parse(JSON.stringify(provider.snapshot()));
    resolveCommandExecution(contrib({ route: '/customers' }), await provider.list({ context: ctx('company-a') }), ctx('company-a'));
    resolveCommandExecution(contrib({ route: '/customers' }), await provider.list({ context: ctx('company-a') }), ctx('company-a'));
    const after = JSON.parse(JSON.stringify(provider.snapshot()));
    expect(after).toEqual(before);
  });
});

describe('command surface — concurrency (EXPAND)', () => {
  it('two approvals for the same scope do not double-grant', async () => {
    const provider = new InMemoryCommandProvider();
    const [first, second] = await Promise.all([
      provider.grantConsent({ request_id: 'g1', company_id: 'company-a', scope: 'install:package://acme/widget', granted_by: 'admin' }),
      provider.grantConsent({ request_id: 'g2', company_id: 'company-a', scope: 'install:package://acme/widget', granted_by: 'admin' }),
    ]);
    expect(first.granted).toBe(true);
    expect(second.granted).toBe(false);
    expect(second.idempotent_replay_of).toBe(first.request_id);
  });
});

describe('command surface — neighbour contract (EXPAND)', () => {
  it('exposes exactly the shapes its consumers import', () => {
    expect(typeof InMemoryCommandProvider).toBe('function');
    expect(typeof resolveCommandExecution).toBe('function');
    expect(typeof isConsentScopeEffective).toBe('function');
    expect(typeof latestConsentsByScope).toBe('function');
  });
});
