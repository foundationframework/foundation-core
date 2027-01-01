/**
 * Foundation event bus — SoT §31, §42, §46.
 *
 * SoT §42 names `window` events as a platform bus a forbidden anti-pattern, and the reason
 * is not stylistic: a `window` event carries no company scope, so a subscriber has no way to
 * tell whether an event belongs to the tenant it is rendering. That is a cross-tenant leak
 * waiting for a second company to be open in another tab.
 *
 * So this bus is explicit, company-scoped and validating. Three properties it guarantees:
 *
 *   1. **An event that fails validation is never delivered.** A malformed name or a missing
 *      company is dropped and reported, not passed on for subscribers to guess at.
 *   2. **A subscriber only ever sees its own company's events.** Scope is checked at
 *      delivery, not left to each subscriber to remember.
 *   3. **One throwing subscriber does not stop the others.** A widget that crashes on an
 *      event must not silently stop every other widget from refreshing.
 *
 * Ported from Foundation v1 (packages/foundation/core/src/events.ts) unchanged -- a real gap,
 * no v2 equivalent found anywhere. `FoundationEvent`/`FoundationEventType`/`isValidEventName`
 * didn't exist in v2's contracts either -- added as a new `foundation-contracts/events.ts`
 * module alongside this. `widgetsToRefresh` at the bottom is the join for
 * `OttiliWidgetDefinition.data.refreshPolicy === "event"` -- the counterpart to
 * `foundation-dashboard/providers.ts`'s `widgetsDueForRefresh`, which only covers the
 * `"interval"` policy. That dashboard port missed this half because it lived in this
 * different v1 file; it belongs here rather than being duplicated into foundation-dashboard.
 */
import type { FoundationEvent, FoundationEventType } from "@ottili/foundation-contracts/events";
import { isValidEventName } from "@ottili/foundation-contracts/events";

export type EventHandler<T = Record<string, unknown>> = (event: FoundationEvent<T>) => void;

export interface SubscriptionOptions {
  /**
   * Only deliver events for this company. Omitting it subscribes to the current company
   * only — never to everything, because "all companies" is not a thing a product surface
   * legitimately wants.
   */
  companyId?: string;
  /** Only deliver events for this product. Omitted means any product in scope. */
  productId?: string;
  /** Delivered once, then unsubscribed. */
  once?: boolean;
}

export type EventRejectionCode =
  | "invalid_event_name"
  | "missing_company"
  | "missing_actor"
  | "missing_occurred_at";

export interface EventRejection {
  code: EventRejectionCode;
  eventType: string;
  detail: string;
}

export interface EventBusOptions {
  /** The company this bus is scoped to. Every delivery is checked against it. */
  companyId: string;
  /** Reports a rejected publish. Wired to logging, never to the customer. */
  onRejected?: (rejection: EventRejection) => void;
  /** Reports a subscriber that threw, so a broken widget is visible rather than silent. */
  onHandlerError?: (eventType: string, error: unknown) => void;
  /** Events kept for late subscribers and diagnostics. */
  historyLimit?: number;
}

interface Subscription {
  pattern: string;
  handler: EventHandler<never>;
  options: SubscriptionOptions;
}

const DEFAULT_HISTORY_LIMIT = 50;

export class FoundationEventBus {
  private readonly subscriptions = new Set<Subscription>();
  private readonly recent: FoundationEvent[] = [];
  private readonly options: EventBusOptions;

  constructor(options: EventBusOptions) {
    this.options = options;
  }

  /**
   * Subscribes to an event type or a wildcard pattern.
   *
   * `"platform.notification.*"` matches every notification event; `"*"` matches everything
   * in scope. Wildcards only span one segment each, so `"platform.*"` does not match
   * `"platform.notification.created"` — a pattern that quietly matched more than it looks
   * like it does is how a subscriber ends up handling events it never meant to.
   */
  on<T = Record<string, unknown>>(
    pattern: FoundationEventType | string,
    handler: EventHandler<T>,
    options: SubscriptionOptions = {},
  ): () => void {
    const subscription: Subscription = {
      pattern,
      handler: handler as EventHandler<never>,
      options,
    };
    this.subscriptions.add(subscription);
    return () => void this.subscriptions.delete(subscription);
  }

  once<T = Record<string, unknown>>(
    pattern: FoundationEventType | string,
    handler: EventHandler<T>,
    options: Omit<SubscriptionOptions, "once"> = {},
  ): () => void {
    return this.on(pattern, handler, { ...options, once: true });
  }

  /**
   * Publishes an event. Returns false when it was rejected.
   *
   * Validation happens before any subscriber runs, so an invalid event cannot be
   * half-delivered — some subscribers acting on it and others not is worse than none.
   */
  publish<T = Record<string, unknown>>(event: FoundationEvent<T>): boolean {
    const rejection = validateEvent(event);
    if (rejection) {
      this.options.onRejected?.(rejection);
      return false;
    }

    // An event for another company never enters this bus at all. Checking here rather than
    // at delivery means it cannot reach history either.
    if (event.company_id !== this.options.companyId) {
      this.options.onRejected?.({
        code: "missing_company",
        eventType: event.event_type,
        detail: "Event belongs to a different company.",
      });
      return false;
    }

    this.recent.push(event as FoundationEvent);
    const limit = this.options.historyLimit ?? DEFAULT_HISTORY_LIMIT;
    while (this.recent.length > limit) this.recent.shift();

    // Snapshotted before dispatch: a handler that subscribes or unsubscribes during
    // delivery must not change who receives *this* event.
    for (const subscription of [...this.subscriptions]) {
      if (!matches(subscription, event as FoundationEvent, this.options.companyId)) continue;

      try {
        subscription.handler(event as never);
      } catch (error) {
        // One broken subscriber must not stop the rest — a widget that crashes on an event
        // would otherwise silently stop every other widget from refreshing.
        this.options.onHandlerError?.(event.event_type, error);
      }

      if (subscription.options.once) this.subscriptions.delete(subscription);
    }

    return true;
  }

  /** Recent events, oldest first. For diagnostics and late subscribers. */
  history(pattern?: string): readonly FoundationEvent[] {
    if (!pattern) return [...this.recent];
    return this.recent.filter((event) => patternMatches(pattern, event.event_type));
  }

  get subscriberCount(): number {
    return this.subscriptions.size;
  }

  clear(): void {
    this.subscriptions.clear();
    this.recent.length = 0;
  }
}

export function validateEvent(event: Partial<FoundationEvent<unknown>>): EventRejection | null {
  const eventType = event.event_type ?? "(none)";

  if (typeof event.event_type !== "string" || !isValidEventName(event.event_type)) {
    return {
      code: "invalid_event_name",
      eventType,
      detail: "Event names must be domain.entity.action, lowercase.",
    };
  }
  if (typeof event.company_id !== "string" || event.company_id.length === 0) {
    return { code: "missing_company", eventType, detail: "Every event is company-scoped." };
  }
  if (!event.actor || typeof event.actor.id !== "string") {
    return { code: "missing_actor", eventType, detail: "Every event names who caused it." };
  }
  if (typeof event.occurred_at !== "string" || Number.isNaN(Date.parse(event.occurred_at))) {
    return { code: "missing_occurred_at", eventType, detail: "occurred_at must be an ISO timestamp." };
  }
  return null;
}

function matches(subscription: Subscription, event: FoundationEvent, busCompanyId: string): boolean {
  if (!patternMatches(subscription.pattern, event.event_type)) return false;

  // Defaults to the bus's own company rather than to "any": a subscription that silently
  // widened to every tenant would be the exact leak this bus exists to prevent.
  const companyId = subscription.options.companyId ?? busCompanyId;
  if (event.company_id !== companyId) return false;

  if (subscription.options.productId && event.product_id !== subscription.options.productId) {
    return false;
  }
  return true;
}

/** Segment-wise wildcard match. `*` spans exactly one segment; a bare `*` matches all. */
export function patternMatches(pattern: string, eventType: string): boolean {
  if (pattern === "*") return true;

  const patternParts = pattern.split(".");
  const eventParts = eventType.split(".");
  if (patternParts.length !== eventParts.length) return false;

  return patternParts.every((part, index) => part === "*" || part === eventParts[index]);
}

/**
 * Builds a well-formed event.
 *
 * Exists so a caller cannot forget `occurred_at` or `correlation_id` — the two fields that
 * are useless to reconstruct after the fact and are exactly what an incident investigation
 * needs.
 */
export function createEvent<T = Record<string, unknown>>(input: {
  eventType: FoundationEventType | string;
  companyId: string;
  productId: string;
  actor: FoundationEvent["actor"];
  data: T;
  resource?: FoundationEvent["resource"];
  correlationId?: string;
  eventVersion?: string;
}): FoundationEvent<T> {
  return {
    event_id: randomId("evt"),
    event_type: input.eventType,
    event_version: input.eventVersion ?? "1",
    company_id: input.companyId,
    product_id: input.productId,
    actor: input.actor,
    ...(input.resource ? { resource: input.resource } : {}),
    occurred_at: new Date().toISOString(),
    correlation_id: input.correlationId ?? randomId("cor"),
    data: input.data,
  };
}

function randomId(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  return `${prefix}_${random}`;
}

// --- Widget event refresh (SoT §22.4 `refreshPolicy: "event"`) -----------------------------

/**
 * Which widget instances an event should refresh.
 *
 * `OttiliWidgetDefinition.data` declares `refreshPolicy: "event"` and `eventTopics`, and
 * until now there was no bus to drive it — a widget could ask to refresh on an event that
 * could never arrive. This is the join between the two.
 */
export interface EventRefreshTarget {
  instanceId: string;
  refreshPolicy: string;
  eventTopics?: readonly string[];
}

export function widgetsToRefresh(
  targets: readonly EventRefreshTarget[],
  eventType: string,
): string[] {
  return targets
    .filter((target) => target.refreshPolicy === "event")
    .filter((target) => (target.eventTopics ?? []).some((topic) => patternMatches(topic, eventType)))
    .map((target) => target.instanceId);
}

// --- Minimal payload (SoT §31.3) ----------------------------------------------------------
//
// Ported from Foundation v1's core/event-stream.ts -- only this piece of that file. Its
// RevisionLedger/EventStreamTracker/EVENT_REVISION_KEYS are explicitly, confirmedly
// superseded: v2's real foundation-client/streaming.ts header names event-stream.ts directly
// ("Its sibling core/src/event-stream.ts had the right idea and no transport... This module
// is the two halves joined, with the rule from that file kept intact") and re-implements the
// same ledger with a real transport (FoundationStream, StreamPorts, reconnect backoff, poll
// fallback) event-stream.ts never had. checkEventPayload is the one thing neither v1's
// runtime-only file nor v2's transport-focused one covers: it validates what SHAPE an event's
// data may carry, independent of how the event gets delivered.

export interface PayloadViolation {
  code: "payload_too_large" | "payload_carries_record";
  detail: string;
}

/**
 * The size past which an event stops being a notification and starts being a data feed.
 *
 * §31.3 says "minimaler Payload", and the reason is not bandwidth. An event fans out to
 * every subscriber on the bus, and a subscriber's permissions are only rechecked when it
 * *fetches* — so a payload carrying the record itself hands data to surfaces that would
 * never have been allowed to fetch it.
 */
export const MAX_EVENT_PAYLOAD_BYTES = 2048;

/** Keys that indicate the event is carrying the record rather than pointing at it. */
const RECORD_SHAPED_KEYS = ["items", "records", "rows", "entries", "results", "payload", "document"];

export function checkEventPayload(data: unknown): PayloadViolation | null {
  let serialized: string;
  try {
    serialized = JSON.stringify(data ?? {});
  } catch {
    return { code: "payload_carries_record", detail: "Event data is not serialisable." };
  }

  if (serialized.length > MAX_EVENT_PAYLOAD_BYTES) {
    return {
      code: "payload_too_large",
      detail: `Event data is ${serialized.length} bytes; the limit is ${MAX_EVENT_PAYLOAD_BYTES}. Send an id and let the subscriber fetch, so permissions are rechecked.`,
    };
  }

  if (typeof data === "object" && data !== null && !Array.isArray(data)) {
    const offending = Object.keys(data).find(
      (key) => RECORD_SHAPED_KEYS.includes(key) && Array.isArray((data as Record<string, unknown>)[key]),
    );
    if (offending) {
      return {
        code: "payload_carries_record",
        detail: `Event data carries a "${offending}" collection. Events reference resources; subscribers fetch them, and that fetch is where permission is rechecked.`,
      };
    }
  }

  return null;
}
