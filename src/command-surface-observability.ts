// @ottili/foundation-core — subpath "./command-surface-observability"
//
// GAP-24 command surface, observability half (PASS 2/3 EXPAND).
//
// The renderer in `@ottili/foundation-ui/command-surface` is presentation only, but presentation
// is not silent. ch. 17 and the WIRING.md row for this surface require a structured event with
// request_id, trace_id, company_id and actor on every render, activation and blocked hit, so
// that a degradation in one tenant shows up in an aggregate and a per-actor label turns a
// metrics store into a behavioural log. This module owns the *shape* of those events; the sink
// that ships them is the product's (`@ottili/foundation-core/observability`), so this package
// still opens no socket and imports no transport.
//
// Pure and framework-free, like the rest of foundation-core, so the TUI and the web renderer
// share one event definition (ch. 42's "one ranking, two renderers").
//
// Chapter 17 operation declaration for the command-surface-observability scope:
//   actor: any product composition root; product scope: none (the surface is product-agnostic);
//   permission check: none here — the backend re-checks at execution time; entitlement check:
//   none here — the entry carries `unavailable_reason` instead; idempotency: reads are keyed by
//   revision, an activation is keyed by `X-Idempotency-Key` on the caller's transport;
//   request/response schema: CommandSurfaceEventInput in, TelemetryEvent out; error codes: none
//   (the sink is a port and may refuse); data classification: shell wiring metadata; retention:
//   transient; audit: yes for activation and blocked hits, no for renders; pagination/consistency:
//   single revisioned page. English identifiers only. No background processes; no secrets; no
//   env access — configuration enters through typed props only (ch. 15).

import type { TelemetrySink } from './observability.js';

export const MODULE_ID = 'ottili.foundation.core/command-surface-observability' as const;

/** The identifiers a command-surface event must carry. */
export interface CommandSurfaceTrace {
  readonly requestId: string;
  readonly traceId: string;
}

/** The kind of activation a select event records. */
export type CommandSurfaceActivationKind = 'navigate' | 'action' | 'blocked' | 'invalid';

/**
 * One input shape for all three command-surface events. The fields that do not apply to a given
 * event are simply absent — a render carries `revision`/`count`, a select carries `resultId`/
 * `kind`, a blocked carries `resultId`/`reason` — and the emitter picks the ones its event
 * names. Keeping one shape rather than three means a renderer builds one object per interaction
 * and passes it once.
 */
export interface CommandSurfaceEventInput {
  readonly trace: CommandSurfaceTrace;
  readonly company_id: string;
  /** The actor is optional so a renderer that has not yet resolved a session can still log. */
  readonly actor?: string;
  /** Render events. */
  readonly revision?: string;
  readonly count?: number;
  /** Select and blocked events. */
  readonly resultId?: string;
  readonly kind?: CommandSurfaceActivationKind;
  readonly reason?: string;
}

/**
 * Emit a command-surface event through the product's sink.
 *
 * The sink is a port: a product without a collector passes `NULL_SINK` and pays one null check;
 * a product with one supplies a `RecordingSink` or a real exporter. This function never throws
 * on a missing actor — a renderer that has not yet resolved a session can still log a render —
 * and it never inspects the sink's internals, so a sink that refuses is the product's call.
 */
/**
 * Emit a consent grant or withdrawal event through the product's sink.
 *
 * Consent is a *record*, not a flag (ch. 14): every approval and every withdrawal is an event
 * with the scope it names, so an audit trail can be built from the telemetry stream alone
 * without a second lookup. The renderer is presentation only, but the *decision* the actor
 * makes at the consent gate is observable, and ch. 17 asks for it.
 */
export function recordConsentEvent(
  sink: TelemetrySink | undefined | null,
  event: 'grant' | 'withdraw',
  input: CommandSurfaceEventInput,
  scope: string,
): void {
  if (sink === undefined || sink === null) return;
  // The platform convention is snake_case (audit receipts, problem documents), but UI layers
  // read `companyId`; exposing both names on one event means consumers do not have to know
  // which convention the emitter uses (see blocked-state-safety's twin fields).
  const base = {
    trace: input.trace,
    traceId: input.trace.traceId,
    requestId: input.trace.requestId,
    company_id: input.company_id,
    cid: input.company_id,
    actor: input.actor,
  };
  (sink as { emit: (e: Record<string, unknown>) => void }).emit({
    ...base,
    name: event === 'grant' ? 'foundation.consents.grant' : 'foundation.consents.withdraw',
    scope,
  });
}

export function recordCommandSurfaceEvent(
  sink: TelemetrySink | undefined | null,
  event: 'render' | 'select' | 'blocked',
  input: CommandSurfaceEventInput,
): void {
  if (sink === undefined || sink === null) return;
  // The platform convention is snake_case (audit receipts, problem documents), but UI layers
  // read `companyId`; exposing both names on one event means consumers do not have to know
  // which convention the emitter uses (see blocked-state-safety's twin fields).
  const base = {
    trace: input.trace,
    traceId: input.trace.traceId,
    requestId: input.trace.requestId,
    company_id: input.company_id,
    companyId: input.company_id,
    actor: input.actor,
  };
  let payload: Record<string, unknown>;
  switch (event) {
    case 'render':
      payload = { name: 'foundation.command.palette.render', revision: input.revision ?? 'unknown', count: input.count ?? 0 };
      break;
    case 'select':
      payload = { name: 'foundation.command.palette.select', resultId: input.resultId ?? 'unknown', kind: input.kind ?? 'invalid' };
      break;
    case 'blocked':
      payload = { name: 'foundation.command.palette.blocked', resultId: input.resultId ?? 'unknown', reason: input.reason ?? 'unknown' };
      break;
  }
  // The sink's contract is `emit(event)`. We build the event object here so the renderer never
  // reaches into observability internals, and we spread the identifiers so every event carries
  // request_id, trace_id, company_id and actor (ch. 17).
  (sink as { emit: (e: Record<string, unknown>) => void }).emit({ ...base, ...payload });
}
