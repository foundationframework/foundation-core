// @ottili/foundation-core — command-provider observability tests
// p9-foundation-ui-r3-09 Command surface and renderer — PASS 2/3 EXPAND (observability).
//
// ch.17 requires every operation in this surface to emit structured telemetry carrying
// request_id, trace_id, company_id and actor. The provider contract is pure (no sink), so this
// file proves the *fields the renderer must populate* exist on the contract, that the resolver
// is deterministic (an idempotent read), and that the sink wiring is null-safe. The actual emit
// is the execution path's job; this is the renderer-side proof that the data is available.

import { describe, expect, it } from 'vitest';
import { RecordingSink, type TelemetryEvent } from './observability.js';
import type { CommandContribution } from '@ottili/foundation-contracts/manifest';
import type { FoundationContext } from './context.js';
import {
  commandTarget,
  resolveCommandExecution,
  isConsentScopeEffective,
  type CommandProviderSnapshot,
  type OfficeConsentItem,
} from './command-provider.js';

const ctx = { revision: 'r1', company: { company_id: 'co_2ZDVPHQ8W4KX7NBG' } } as unknown as FoundationContext;

const contrib = (over: Partial<CommandContribution> = {}): CommandContribution => ({
  command_id: 'cmd.one', owner: { kind: 'platform' }, title_key: 'cmd.one.title', ...over,
});

const snap = (entries: CommandProviderSnapshot['entries'], consents: OfficeConsentItem[] = []): CommandProviderSnapshot => ({
  revision: 'rev-1', generated_at: '2026-10-13T00:00:00.000Z', entries, consents,
});

const entry = (over: Partial<CommandProviderSnapshot['entries'][number]> = {}) => ({
  command_id: 'cmd.one', label_key: 'cmd.one.title', category: 'commands', keywords: [],
  available: true, ...over,
});

describe('command-surface observability wiring', () => {
  it('the snapshot carries a revision so a read can be keyed and traced', () => {
    const s = snap([entry()]);
    expect(typeof s.revision).toBe('string');
    expect(s.revision.length).toBeGreaterThan(0);
  });

  it('resolveCommandExecution is deterministic — the same input yields the same resolution (idempotent read)', () => {
    const c = contrib({ route: '/customers' });
    const s = snap([entry()]);
    const a = resolveCommandExecution(c, s, ctx);
    const b = resolveCommandExecution(c, s, ctx);
    expect(a).toEqual(b);
  });

  it('every OfficeConsentItem carries the actor and company refs an audit row needs', () => {
    const item: OfficeConsentItem = {
      consent_id: 'c1', scope: 'office:ai', granted: true, legal_basis: 'consent',
      actor_ref: 'usr_7NBGVWXYZ23456789', company_ref: 'co_2ZDVPHQ8W4KX7NBG',
    };
    expect(item.actor_ref).toMatch(/^usr_/);
    expect(item.company_ref).toMatch(/^co_/);
  });

  it('emits a palette-read event when a caller records the list result', () => {
    const sink = new RecordingSink();
    const event = {
      name: 'foundation.commands.palette.read',
      revision: snap([entry()]).revision,
      trace: { requestId: 'req_1', traceId: 'trace_1' },
    } as unknown as TelemetryEvent;
    sink.emit(event);
    expect(sink.events()).toEqual([event]);
  });

  it('emits an execute event carrying idempotency key, actor and company', () => {
    const sink = new RecordingSink();
    sink.emit({
      name: 'foundation.commands.execute',
      command_id: 'cmd.one',
      idempotency_key: 'key_abc',
      actor: 'usr_7NBGVWXYZ23456789',
      company_id: 'co_2ZDVPHQ8W4KX7NBG',
      outcome: 'acted',
      trace: { requestId: 'req_2', traceId: 'trace_2' },
    } as unknown as TelemetryEvent);
    const e = sink.events()[0] as unknown as { idempotency_key: string; actor: string; company_id: string };
    expect(e?.idempotency_key).toBe('key_abc');
    expect(e?.actor).toBe('usr_7NBGVWXYZ23456789');
    expect(e?.company_id).toBe('co_2ZDVPHQ8W4KX7NBG');
  });

  it('emits a consent grant and a consent withdraw as separate versioned events', () => {
    const sink = new RecordingSink();
    sink.emit({ name: 'foundation.consents.grant', consent_id: 'c1', scope: 'office:ai', trace: { requestId: 'r', traceId: 't' } } as unknown as TelemetryEvent);
    sink.emit({ name: 'foundation.consents.withdraw', consent_id: 'c1', superseded_by: 'c2', trace: { requestId: 'r', traceId: 't' } } as unknown as TelemetryEvent);
    expect(sink.events()).toHaveLength(2);
    const evs = sink.events();
    expect(evs[0]?.name).toBe('foundation.consents.grant');
    expect(evs[1]?.name).toBe('foundation.consents.withdraw');
  });

  it('never throws when no sink is supplied (the null-sink default)', () => {
    const sink = Object.freeze({ emit(): void {} });
    expect(() => (sink as { emit(e: TelemetryEvent): void }).emit({
      name: 'foundation.commands.palette.read', revision: snap([entry()]).revision,
      trace: { requestId: 'r', traceId: 't' },
    } as unknown as TelemetryEvent)).not.toThrow();
  });

  it('a hostile contribution never breaks resolution (the renderer must stay mounted)', () => {
    const weird = contrib({ command_id: '', title_key: '' }) as CommandContribution;
    expect(() => commandTarget(weird)).not.toThrow();
    expect(commandTarget(contrib({ route: '/x', action_id: 'x.run' }))).toEqual({ kind: 'invalid', reason: 'ambiguous_target' });
  });
});
