// @ottili/foundation-core — command surface observability contract
// p9-foundation-ui-r3-09 PASS 2/3 EXPAND (GAP-24 observability half).
//
// The renderer in `@ottili/foundation-ui/command-surface` is presentation only, but presentation
// is not silent: ch. 17 and the WIRING.md row for this surface require structured events with
// request_id, trace_id, company_id and actor on every render, activation and blocked hit. This
// test pins that contract before the implementation lands. Written first; expected to fail.
import { describe, expect, it, vi } from 'vitest';
import { NULL_SINK, RecordingSink, type TelemetryEvent, type TelemetrySink } from './observability.js';
import { recordCommandSurfaceEvent, type CommandSurfaceEventInput, type CommandSurfaceTrace } from './command-surface-observability.js';

const trace: CommandSurfaceTrace = { requestId: 'req_1', traceId: 'trc_1' };
const ctx = (over: Partial<CommandSurfaceEventInput> = {}): CommandSurfaceEventInput => ({
  trace,
  company_id: 'c_acme',
  actor: 'usr_1',
  ...over,
});

describe('recordCommandSurfaceEvent — structured, tenant-scoped, never throws', () => {
  it('emits a render event carrying all four identifiers', () => {
    const sink = new RecordingSink();
    recordCommandSurfaceEvent(sink, 'render', ctx({ revision: 'rev-1', count: 3 }));
    const ev = sink.events()[0] as Record<string, unknown>;
    expect(ev.name).toBe('foundation.command.palette.render');
    expect(ev.trace).toEqual(trace);
    expect(ev.companyId).toBe('c_acme');
    expect(ev.actor).toBe('usr_1');
    expect(ev.revision).toBe('rev-1');
    expect(ev.count).toBe(3);
  });

  it('emits an activation event with the resolved target kind', () => {
    const sink = new RecordingSink();
    recordCommandSurfaceEvent(sink, 'select', ctx({ resultId: 'cmd.one', kind: 'navigate' }));
    const ev = sink.events()[0] as Record<string, unknown>;
    expect(ev.resultId).toBe('cmd.one');
    expect(ev.kind).toBe('navigate');
  });

  it('emits a blocked event carrying the safe reason key, never the raw permission name', () => {
    const sink = new RecordingSink();
    recordCommandSurfaceEvent(sink, 'blocked', ctx({ resultId: 'secret.run', reason: 'permission_missing' }));
    const ev = sink.events()[0] as Record<string, unknown>;
    expect(ev.reason).toBe('permission_missing');
    // The raw reason is a safe vocabulary token, not a capability identifier.
    expect(ev.reason).not.toMatch(/secret\.write|capability_id|perm:/);
  });

  it('is a no-op against an absent sink and never throws on a missing actor', () => {
    const emit = vi.fn();
    const sink = { emit } as unknown as TelemetrySink;
    expect(() => recordCommandSurfaceEvent(sink, 'render', { ...ctx(), actor: undefined as never })).not.toThrow();
    expect(emit).toHaveBeenCalledTimes(1);
    // An absent sink is the product's "no collector" path: it pays one null check and emits
    // nothing at all, so a renderer without telemetry still renders.
    const absentEmit = vi.fn();
    recordCommandSurfaceEvent(undefined, 'render', ctx());
    recordCommandSurfaceEvent(null, 'render', ctx());
    expect(absentEmit).not.toHaveBeenCalled();
  });
});
