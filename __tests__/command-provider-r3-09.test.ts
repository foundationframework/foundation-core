/**
 * Command surface and renderer -- task p9-foundation-ui-r3-09 (GAP-24), provider edge cases.
 *
 * Written FIRST. These rows fail until the InMemoryCommandProvider honours the tenant-isolation
 * and idempotency contracts its own header declares (ch. 12: exactly one authority per
 * capability, and it is per-tenant; ch. 17: grants are append-only and idempotent keyed by
 * request_id, so two in-flight approvals for the same scope cannot double-grant).
 */
import { describe, expect, it } from 'vitest';
import { InMemoryCommandProvider, type CommandExecutionRequest } from '../src/command-provider.js';
import type { FoundationContext } from '../src/context.js';
import type { CommandsCommandEntry } from '@ottili/foundation-contracts/commands';

const ctx = (company: string): FoundationContext => ({
  company: {companyId: company, company_ref: `company:${company}` } as never,
  actor: { actor_ref: 'usr_1', roles: ['owner'] } as never,
  product: { product_id: 'one.ld3' } as never,
  locale: 'en',
  trace: { request_id: 'req_1', trace_id: 'tr_1' },
} as unknown as FoundationContext);

const entry = (command_id: string, available = true): CommandsCommandEntry => ({
  command_id,
  owner: { kind: 'platform' },
  title_key: `${command_id}.title`,
  available,
  requires_step_up: false,
  unavailable_reason: available ? undefined : 'permission_missing',
} as unknown as CommandsCommandEntry);

const grant = (over: Partial<CommandExecutionRequest> = {}): CommandExecutionRequest => ({
  request_id: 'req_grant_1',
  company_id: 'co_a',
  scope: 'office:ai',
  granted_by: 'usr_1',
  ...over,
} as CommandExecutionRequest);

describe('InMemoryCommandProvider -- tenant isolation (ch. 12)', () => {
  it('never exposes another company entries or consents through list', async () => {
    const p = new InMemoryCommandProvider();
    p.register(entry('cmd.a.one'), 'co_a');
    p.register(entry('cmd.b.one'), 'co_b');
    await p.grantConsent(grant({ company_id: 'co_b' }));
    const a = await p.list({ context: ctx('co_a') });
    const b = await p.list({ context: ctx('co_b') });
    expect(a.entries.map((e) => e.command_id)).toEqual(['cmd.a.one']);
    expect(b.entries.map((e) => e.command_id)).toEqual(['cmd.b.one']);
    expect(a.consents).toHaveLength(0);
    expect(b.consents).toHaveLength(1);
  });

  it('a grant scoped to co_a never appears in co_b snapshot', async () => {
    const p = new InMemoryCommandProvider();
    await p.grantConsent(grant({ company_id: 'co_a' }));
    const b = await p.list({ context: ctx('co_b') });
    expect(b.consents).toHaveLength(0);
  });
});

describe('InMemoryCommandProvider -- idempotency (ch. 17)', () => {
  it('a second grant with the same request_id is a replay, not a double grant', async () => {
    const p = new InMemoryCommandProvider();
    const first = await p.grantConsent(grant({ request_id: 'req_dup' }));
    const second = await p.grantConsent(grant({ request_id: 'req_dup' }));
    expect(first.granted).toBe(true);
    expect(second.granted).toBe(false);
    expect(second.idempotent_replay_of).toBe('req_dup');
    const snap = await p.list({ context: ctx('co_a') });
    expect(snap.consents).toHaveLength(1);
  });

  it('two grants with DIFFERENT request_ids for the same scope still do not double-grant', async () => {
    const p = new InMemoryCommandProvider();
    const first = await p.grantConsent(grant({ request_id: 'req_1' }));
    const second = await p.grantConsent(grant({ request_id: 'req_2' }));
    expect(first.granted).toBe(true);
    expect(second.granted).toBe(false);
    expect(second.idempotent_replay_of).toBe('req_1');
    const snap = await p.list({ context: ctx('co_a') });
    expect(snap.consents).toHaveLength(1);
  });

  it('a grant for a different scope is a separate consent', async () => {
    const p = new InMemoryCommandProvider();
    await p.grantConsent(grant({ request_id: 'req_1', scope: 'office:ai' }));
    const second = await p.grantConsent(grant({ request_id: 'req_2', scope: 'office:files' }));
    expect(second.granted).toBe(true);
    const snap = await p.list({ context: ctx('co_a') });
    expect(snap.consents).toHaveLength(2);
  });

  it('revision bumps on every grant and on every register', async () => {
    const p = new InMemoryCommandProvider();
    const r0 = (await p.list({ context: ctx('co_a') })).revision;
    p.register(entry('cmd.a.one'), 'co_a');
    const r1 = (await p.list({ context: ctx('co_a') })).revision;
    await p.grantConsent(grant({ request_id: 'req_x' }));
    const r2 = (await p.list({ context: ctx('co_a') })).revision;
    expect(r1).not.toBe(r0);
    expect(r2).not.toBe(r1);
  });
});
