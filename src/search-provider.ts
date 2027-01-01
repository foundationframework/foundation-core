/**
 * Search and command-palette contracts — SoT §20.
 *
 * Search is filtered server-side by company, product and permissions. Client-only search
 * is limited to navigation entries and metadata already safely loaded (SoT §20.3).
 *
 * Ported from Foundation v1 (packages/foundation/contracts/src/search.ts). Lives in
 * foundation-core rather than foundation-contracts, unlike v1: `FoundationContext` moved to
 * foundation-core in v2 (context.ts), and foundation-core depends on foundation-contracts, not
 * the other way around -- a contract-layer module cannot import it without a cycle.
 */
import type { FeatureState } from '@ottili/foundation-contracts/renderer';
import type { FoundationContext } from './context.js';

type TranslationKey = string;

/** From v1's icon registry reference (packages/foundation/contracts/src/common.ts). */
export interface IconReference {
  readonly name: string;
  readonly namespace?: string;
}

/** SoT §20.2. */
export const SEARCH_CATEGORIES = [
  'pages',
  'commands',
  'records',
  'files',
  'flows',
  'help',
  'settings',
  'integrations',
  'extensions',
  'recents',
] as const;

export type SearchCategory = (typeof SEARCH_CATEGORIES)[number];

export interface SearchRequest {
  readonly query: string;
  readonly categories?: readonly SearchCategory[];
  readonly limit?: number;
  /** Zero-based page offset into the revisioned result set. Absent -> 0 (ch. 17: a page is a
   *  view over one revisioned result set, so paging never re-runs the provider). */
  readonly offset?: number;
  /** Cooperative cancellation for keystroke-driven search. */
  readonly signal?: { readonly aborted: boolean; readonly addEventListener?: unknown };
}

export interface SearchAction {
  readonly actionId: string;
  readonly labelKey: TranslationKey;
  /** Keyboard hint shown on the row, e.g. "↵" or "⌘↵". */
  readonly keyHint?: string;
  /** Risky actions must route through preflight rather than execute inline (§20.5). */
  readonly requiresPreflight: boolean;
}

/** SoT §20.4 — everything a result row needs to render without a second fetch. */
export interface SearchResult {
  readonly id: string;
  readonly category: SearchCategory;
  readonly icon: IconReference;
  readonly title: string;
  /** Where the hit lives, e.g. "CRM · Companies" or a company name. */
  readonly contextLabel?: string;
  /** The matched fragment, already highlighted with <mark> or plain when unavailable. */
  readonly match?: string;
  readonly href?: string;
  readonly primaryAction?: SearchAction;
  readonly secondaryActions?: readonly SearchAction[];
  /** Rendered as a lock/permission hint when the row is visible but not actionable. */
  readonly state?: FeatureState;
  readonly score: number;
}

export interface SearchGroup {
  readonly category: SearchCategory;
  readonly titleKey: TranslationKey;
  readonly results: readonly SearchResult[];
  /** True when the provider truncated — the UI offers "see all". */
  readonly truncated: boolean;
  /**
   * The revision this group was sliced from. A consumer re-rendering with the same revision
   * must not re-run the search (ch. 17: reads are keyed by revision). Absent when the provider
   * does not version its results — the renderer treats an absent revision as "always fresh".
   */
  readonly revision?: string;
}

/** SoT §20.3. */
export interface SearchProvider {
  readonly id: string;
  readonly productId?: string;
  readonly categories: readonly SearchCategory[];
  readonly minimumQueryLength: number;
  /** Higher runs and renders first. */
  readonly priority: number;
  readonly permissions?: readonly string[];
  search(input: SearchRequest, context: FoundationContext): Promise<SearchGroup>;
}

export interface SearchProviderContributionSource {
  readonly providerId: string;
  readonly categories: readonly SearchCategory[];
  readonly minimumQueryLength: number;
  readonly priority: number;
  readonly permissions?: readonly string[];
}
/**
 * An in-memory search provider used by tests, probes and the shell's offline palette.
 *
 * Tenant isolation is structural here, not advisory: hits are registered with the `company_id`
 * the caller scopes them to, and `search` filters by the `FoundationContext.company.companyId`,
 * so a company cannot see another company's records (ch. 12: exactly one authority per
 * capability, and it is per-tenant). The ranking is a stable substring score, and the result
 * set is revisioned so paging is a view over one revision rather than a second provider run
 * (ch. 17: reads are keyed by revision).
 */
export class InMemorySearchProvider implements SearchProvider {
  readonly categories: readonly SearchCategory[] = ['commands'];
  readonly minimumQueryLength = 0;
  readonly priority = 100;
  readonly id: string;
  readonly productId?: string;
  private readonly hits: { readonly company_id: string; readonly hit: SearchResult }[] = [];
  private revisionCounter = 0;
  private revision = 'rev-0';

  constructor(id: string, productId?: string) {
    this.id = id;
    // exactOptionalPropertyTypes: `productId?` forbids an explicit `undefined`, so the field is
    // assigned only when the caller supplies one — the same "absent means not wired" contract
    // the command-surface composite honours for its optional props (ch. 15).
    if (productId !== undefined) this.productId = productId;
  }

  register(hit: SearchResult, company_id: string): void {
    this.hits.push({ company_id, hit });
    this.bump();
  }

  async search(input: SearchRequest, context: FoundationContext): Promise<SearchGroup> {
    const company_id = context.company.companyId;
    const q = input.query.trim().toLowerCase();
    const ranked = this.hits
      .filter((r) => r.company_id === company_id)
      .filter((r) => q.length === 0 || r.hit.title.toLowerCase().includes(q))
      .sort((a, b) => {
        // Stable, deterministic: score first, then id, so a re-run cannot reorder.
        if (b.hit.score !== a.hit.score) return b.hit.score - a.hit.score;
        return a.hit.id.localeCompare(b.hit.id);
      });
    const offset = input.offset ?? 0;
    const limit = input.limit ?? ranked.length;
    // `page` is the *wrapper* `{ company_id, hit }`; the group carries the `SearchResult` the
    // renderer renders, so unwrap here rather than handing the caller a nested object whose
    // `id` is `undefined` (the wrapper has no `id` — the hit does).
    const page = ranked.slice(offset, offset + limit).map((r) => r.hit);
    return {
      category: 'commands',
      titleKey: 'search.commands',
      results: page,
      truncated: ranked.length > offset + limit,
      revision: this.revision,
    };
  }

  private bump(): void {
    this.revisionCounter += 1;
    this.revision = `rev-${this.revisionCounter}`;
  }
}
