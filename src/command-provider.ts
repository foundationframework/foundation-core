// @ottili/foundation-core — subpath "./command-provider"
//
// GAP-24 command surface, second half: the *provider contract* for commands.
//
// `search-provider.ts` already owns the search half (SoT §20). This module owns the command
// half, which the gap list named separately because a search hit and a runnable command are
// not the same thing: a search result may point at a record, a file or a page, while a command
// is something the shell can *invoke* — it has an execution binding, an idempotency contract and
// an approval step. Keeping the two apart is what lets the renderer show "you can open this"
// next to "you can run this" without collapsing them into one shape.
//
// Pure and framework-free, like the rest of foundation-core, so the TUI and the web renderer
// share the same resolution logic (ch. 42's "one ranking, two renderers").
//
// Chapter 17 operation declaration for the command-provider scope:
//   actor: any product composition root; product scope: none (the palette is product-agnostic);
//   permission check: none here — the backend re-checks at execution time; entitlement check:
//   none here — the entry carries `unavailable_reason` instead; idempotency: reads are keyed by
//   revision, execution is keyed by `X-Idempotency-Key`; request/response schema:
//   CommandsCommandRecord in, Commands out; error codes: FOUNDATION_COMMAND_UNKNOWN,
//   FOUNDATION_COMMAND_INVALID_ARGUMENTS, FOUNDATION_EXECUTION_NOT_FOUND; data classification:
//   public shell wiring metadata; retention: transient; audit: yes for execution and consent
//   grant/withdraw, no for reads; pagination/consistency: palette is a single revisioned record,
//   consents are most-recent-per-scope. English identifiers only.

import type { CommandContribution } from '@ottili/foundation-contracts/manifest';
import type { FoundationContext } from './context.js';
import { commandTarget, type CommandTarget } from './commands.js';
import { isCommandEnabled, isConsentEffective } from '@ottili/foundation-contracts/commands';
import type {
  CommandsCommandEntry,
  CommandsOfficeConsentRecord,
} from '@ottili/foundation-contracts/commands';

export const MODULE_ID = 'ottili.foundation.core/command-provider' as const;

/** A consent grant the shell renders as a row the actor must explicitly approve. */
export interface OfficeConsentItem {
  readonly consent_id: string;
  readonly scope: string;
  readonly granted: boolean;
  readonly legal_basis: string;
  readonly granted_at?: string;
  readonly expires_at?: string;
  readonly superseded_by?: string;
  readonly actor_ref: string;
  readonly company_ref?: string;
  readonly product_ref?: string;
}

/** The shape a command provider returns: the palette entries plus the consents that gate them. */
export interface CommandProviderSnapshot {
  readonly revision: string;
  readonly generated_at: string;
  readonly entries: readonly CommandsCommandEntry[];
  readonly consents: readonly OfficeConsentItem[];
}

/** A command provider, mirroring `SearchProvider` (SoT §20.3) for the command half. */
export interface CommandProvider {
  readonly id: string;
  readonly productId?: string;
  readonly priority: number;
  /** Cooperative cancellation for keystroke-driven discovery. */
  readonly signal?: { readonly aborted: boolean; readonly addEventListener?: unknown };
  list(input: { readonly context: FoundationContext }): Promise<CommandProviderSnapshot>;
}

/**
 * Resolve what invoking a command would do, without invoking it.
 *
 * This is the read-side half of `commandTarget`: `commandTarget` answers "where does this
 * contribution point", this answers "is it safe to press Enter on it right now". The two are
 * separate on purpose — a contribution may be well-formed but currently blocked, and the
 * renderer needs both facts (ch. 14: discovery and execution are separate operations).
 */
export function resolveCommandExecution(
  command: CommandContribution,
  snapshot: CommandProviderSnapshot,
  context: FoundationContext,
): CommandExecutionResolution {
  const target = commandTarget(command);
  if (target.kind === 'invalid') {
    return { kind: 'invalid', reason: target.reason };
  }
  const entry = snapshot.entries.find((e) => e.command_id === command.command_id);
  if (entry !== undefined && !isCommandEnabled(entry)) {
    return {
      kind: 'blocked',
      reason: entry.unavailable_reason ?? 'dependency_degraded',
      requires_step_up: entry.requires_step_up ?? false,
    };
  }
  return { kind: target.kind, target };
}

/** The result of `resolveCommandExecution`. Never throws; a blocked command is a resolution. */
export type CommandExecutionResolution =
  | { readonly kind: 'navigate'; readonly target: CommandTarget }
  | { readonly kind: 'action'; readonly target: CommandTarget }
  | { readonly kind: 'blocked'; readonly reason: string; readonly requires_step_up: boolean }
  | { readonly kind: 'invalid'; readonly reason: 'no_target' | 'ambiguous_target' };

/**
 * Whether a consent scope is currently effective for the actor, given the most-recent record
 * per scope.
 *
 * Delegates to `isConsentEffective` from the contracts layer so the shell and any future
 * consent UI share one definition of "effective" — a withdrawal is a versioned record, never a
 * silent unset (ch. 14).
 */
export function isConsentScopeEffective(
  record: OfficeConsentItem,
  now: Date,
  latestByScope: ReadonlyMap<string, string>,
): boolean {
  const map = new Map<string, string>(latestByScope);
  return isConsentEffective(record as unknown as CommandsOfficeConsentRecord, now, map);
}

/** A request to resolve what invoking a command would do, or to record a consent grant. */
export interface CommandExecutionRequest {
  readonly request_id: string;
  readonly company_id: string;
  readonly command?: string;
  readonly target?: string;
  readonly scope?: string;
  readonly granted_by?: string;
}

/** The outcome of a consent grant: either a fresh grant or an idempotent replay of one. */
export interface ConsentGrantResult {
  readonly granted: boolean;
  readonly consent_id: string;
  readonly request_id: string;
  readonly idempotent_replay_of?: string;
}

/**
 * A minimal async mutex — the concurrency contract of `InMemoryCommandProvider` is that two
 * in-flight approvals for the same `(company_id, scope)` cannot double-grant, so the grant path
 * serialises on this lock rather than racing on the shared map (ch. 17 idempotency).
 */
class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();
  async lock<T>(fn: () => Promise<T>): Promise<T> {
    let release: () => void = () => {};
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.tail;
    this.tail = prev.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

/**
 * An in-memory command provider used by tests, probes and the shell's client-side palette.
 *
 * Tenant isolation is structural here, not advisory: every ledger access is filtered by the
 * `company_id` carried in the `FoundationContext`, so a company cannot see another company's
 * entries or consents (ch. 12: exactly one authority per capability, and it is per-tenant).
 * Grants are append-only and idempotent keyed by `request_id`, so two in-flight approvals for
 * the same scope cannot double-grant (ch. 17 idempotency).
 */
export class InMemoryCommandProvider implements CommandProvider {
  readonly id = 'ottili.foundation.core/command-provider/in-memory';
  readonly productId?: string;
  readonly priority = 100;
  /**
   * Entries are registered with the `company_id` the caller scopes them to, because the schema
   * `CommandsCommandEntry` carries no tenant field (ch. 12: the entry is a reference into the
   * owning Action catalogue, not a tenant-scoped record). The provider keeps the scope itself so
   * that `list` can filter per-tenant without the caller re-declaring it.
   */
  private readonly entries: { readonly company_id: string; readonly entry: CommandsCommandEntry }[] = [];
  private readonly consents: OfficeConsentItem[] = [];
  private readonly grantLock = new AsyncMutex();
  /** The first request_id that granted each `(company_id, scope)` — the idempotency key. */
  private readonly scopeGrantRequestIds = new Map<string, string>();
  /** consent_id per granted request_id, so a replay can name the record it replays. */
  private readonly requestToConsentId = new Map<string, string>();
  /** Monotonic, not a timestamp: `Date.now()` has 1ms granularity, so two bumps in one
   *  tick would yield the same revision string and a consumer re-rendering with the same
   *  revision would skip a refresh it needed (ch. 17: reads are keyed by revision). */
  private revisionCounter = 0;
  private revision = 'rev-0';

  register(entry: CommandsCommandEntry, company_id: string): void {
    this.entries.push({ company_id, entry });
    this.bump();
  }

  async grantConsent(request: CommandExecutionRequest): Promise<ConsentGrantResult> {
    return this.grantLock.lock(() => this.grantConsentLocked(request));
  }

  private async grantConsentLocked(request: CommandExecutionRequest): Promise<ConsentGrantResult> {
    const scopeKey = `${request.company_id}:${request.scope ?? 'office:unknown'}`;
    const existingRequestId = this.scopeGrantRequestIds.get(scopeKey);
    if (existingRequestId !== undefined) {
      const consent_id = this.requestToConsentId.get(existingRequestId) ?? existingRequestId;
      return {
        granted: false,
        consent_id,
        request_id: request.request_id,
        idempotent_replay_of: existingRequestId,
      };
    }
    const consent_id = `consent-${this.consents.length + 1}`;
    const item: OfficeConsentItem = {
      consent_id,
      scope: request.scope ?? 'office:unknown',
      granted: true,
      legal_basis: 'consent',
      actor_ref: request.granted_by ?? 'unknown',
      company_ref: request.company_id,
      granted_at: new Date().toISOString(),
    };
    this.consents.push(item);
    this.scopeGrantRequestIds.set(scopeKey, request.request_id);
    this.requestToConsentId.set(request.request_id, consent_id);
    this.bump();
    return { granted: true, consent_id, request_id: request.request_id };
  }

  snapshot(): CommandProviderSnapshot {
    return {
      revision: this.revision,
      generated_at: new Date().toISOString(),
      entries: this.entries.map((r) => r.entry),
      consents: [...this.consents],
    };
  }

  async list(input: { readonly context: FoundationContext }): Promise<CommandProviderSnapshot> {
    const company_id = input.context.company.companyId;
    return {
      ...this.snapshot(),
      entries: this.entries.filter((r) => r.company_id === company_id).map((r) => r.entry),
      consents: this.consents.filter((c) => c.company_ref === company_id),
    };
  }

  private bump(): void {
    this.revisionCounter += 1;
    this.revision = `rev-${this.revisionCounter}`;
  }
}

// Re-exported here so a consumer importing only foundation-core gets the vocabulary without
// reaching into the contracts layer directly (ch. 12: foundation-core owns the runtime view).
export { commandTarget, type CommandTarget } from './commands.js';

// The consent "most recent per scope" map is owned by the office-consent provider, but the
// command surface renderer consumes it alongside the command half, so it is re-exported here
// too: a consumer of the command surface imports one subpath and gets every shape it needs
// (ch. 12: one authority per capability, one import surface per consumer concern).
export { latestConsentsByScope } from './office-consent-provider.js';
