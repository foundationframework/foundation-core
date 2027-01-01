// @ottili/foundation-core — subpath "./observability"
//
// Telemetry as a port, and the route templating that makes it safe to emit.
//
// Foundation ships no telemetry transport. A product without a collector pays one null check
// and emits nothing; a product with one supplies a sink. That is deliberate: a package that
// shipped its own exporter would be a package that can open a socket, and this one must not.
//
// `templateRoute` is the part that is not merely plumbing. A timing keyed on
// `/c/acme/crm/customers/cus_01H8…` puts a customer identifier into a metrics label, where it
// is retained on a different schedule than the record it names and aggregates to nothing.
// Templating first is what makes the measurement useful and the label safe at the same time.

import type { FoundationContext } from './context.js';

export const MODULE_ID = 'ottili.foundation.core/observability' as const;

export interface TraceRef {
  readonly requestId: string;
  readonly traceId: string;
}

export type TelemetryEvent =
  | {
      readonly name: 'foundation.api.timing';
      readonly route: string;
      readonly status: number;
      readonly durationMs: number;
      readonly trace: TraceRef;
    }
  | {
      readonly name: 'foundation.bootstrap.loaded';
      readonly revision: string;
      readonly durationMs: number;
      readonly trace: TraceRef;
    }
  | {
      readonly name: 'foundation.contract.violation';
      readonly contractId: string;
      readonly reason: string;
      readonly trace: TraceRef;
    }
  | {
      readonly name: 'foundation.stream.state';
      readonly state: 'connected' | 'disconnected' | 'resumed' | 'gap' | 'polling';
      readonly scopeEpoch: number;
    }
  | {
      readonly name: 'foundation.scope.reset';
      readonly cancelled: number;
      readonly droppedCaches: number;
    }
  | {
      readonly name: 'foundation.command.palette.render';
      readonly trace: TraceRef;
      readonly revision: string;
      readonly count: number;
    }
  | {
      readonly name: 'foundation.command.palette.select';
      readonly trace: TraceRef;
      readonly resultId: string;
      readonly kind: 'navigate' | 'action' | 'blocked' | 'invalid';
    }
  | {
      readonly name: 'foundation.command.palette.blocked';
      readonly trace: TraceRef;
      readonly resultId: string;
      readonly reason: string;
    }
  | {
      readonly name: 'foundation.consents.grant';
      readonly trace: TraceRef;
      readonly scope: string;
    }
  | {
      readonly name: 'foundation.consents.withdraw';
      readonly trace: TraceRef;
      readonly scope: string;
    }
  | {
      readonly name: 'foundation.adapter.call';
      readonly adapterId: string;
      readonly outcome: 'translated' | 'refused';
      readonly reason: string | null;
    };

export interface TelemetrySink {
  emit(event: TelemetryEvent): void;
}

/**
 * Labels every event carries.
 *
 * Company and product are included because a degradation that affects one tenant and not
 * another is invisible in an aggregate; the actor is not, because a per-actor label turns a
 * metrics store into a behavioural log.
 */
export interface TelemetryLabels {
  readonly companyId: string;
  readonly productId: string;
  readonly scopeEpoch: number;
  readonly foundationVersion: string;
}

export function labelsFor(context: FoundationContext, foundationVersion: string): TelemetryLabels {
  return {
    companyId: context.company.companyId,
    productId: context.product.productId,
    scopeEpoch: context.session.scopeEpoch,
    foundationVersion,
  };
}

/** Segments that are identifiers rather than route structure. */
const ID_SEGMENT =
  /^([a-z][a-z0-9]{1,15}_[0-9ABCDEFGHJKMNPQRSTVWXYZ]{16,32}|\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u;

/**
 * Replace identifier segments with `{id}` and the company slug with `{company}`.
 *
 * The slug is templated too. It is not secret, but a per-tenant route label produces one time
 * series per customer, and a metric with ten thousand series is a metric nobody can chart.
 */
export function templateRoute(route: string): string {
  const [path = '', ...rest] = route.split('?');
  const templated = path
    .split('/')
    .map((segment, index, all) => {
      if (segment === '') return segment;
      if (all[index - 1] === 'c') return '{company}';
      return ID_SEGMENT.test(segment) ? '{id}' : segment;
    })
    .join('/');
  // The query string is dropped entirely rather than templated: it is where filter values live,
  // and a filter value is customer data.
  return rest.length > 0 ? `${templated}` : templated;
}

/** A sink that discards everything. The default, so a null check never reaches a call site. */
export const NULL_SINK: TelemetrySink = Object.freeze({ emit(): void {} });

/**
 * A sink that records, for tests and for the Lab's degraded-mode surface.
 *
 * Bounded, because an unbounded recorder in a long-running Lab session is a memory leak that
 * looks like a Foundation bug.
 */
export class RecordingSink implements TelemetrySink {
  readonly #events: TelemetryEvent[] = [];
  readonly #limit: number;

  public constructor(limit = 1000) {
    this.#limit = limit;
  }

  public emit(event: TelemetryEvent): void {
    this.#events.push(event);
    if (this.#events.length > this.#limit) this.#events.shift();
  }

  public events(): readonly TelemetryEvent[] {
    return [...this.#events];
  }

  public clear(): void {
    this.#events.length = 0;
  }
}
