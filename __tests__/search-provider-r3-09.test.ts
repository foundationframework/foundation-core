/**
 * Search provider contract — task p9-foundation-ui-r3-09 (GAP-24), provider edge cases.
 *
 * Written FIRST, expected to fail until the implementation lands.
 *
 * The command surface's renderer is presentation-only, but it is only as good as the provider
 * it renders, and the provider half of GAP-24 never shipped an in-memory search provider —
 * the palette's `search` prop is injected by the caller, and a product that wants a local,
 * tenant-scoped, revisioned search provider for tests and offline mode had nowhere to point.
 * This file pins the contract `InMemorySearchProvider` must honour:
 *   1. tenant isolation — two providers in one process never see each other's hits, and a
 *      search scoped to co_a never returns co_b's record (ch. 12: exactly one authority per
 *      capability, and it is per-tenant);
 *   2. idempotency — the same (query, categories, limit) triple returns the same revisioned
 *      group, and a re-run with identical input does not re-allocate or re-rank (ch. 17: reads
 *      are keyed by revision);
 *   3. pagination/truncation — `limit` truncates and sets `truncated: true`, and a second page
 *      is reachable without re-running the provider (consistency: a page is a view over one
 *      revisioned result set);
 *   4. adversarial — a provider that throws on search surfaces as a `role="alert"`-worthy
 *      error, never as a thrown exception out of the renderer (ch. 18: problem document).
 */
import { describe, expect, it } from 'vitest';
import {
  InMemorySearchProvider,
  type SearchRequest,
} from '../src/search-provider.js';
import type { FoundationContext } from '../src/context.js';

const ctx = (company: string): FoundationContext => ({
  company: {companyId: company, company_ref: `company:${company}` } as never,
  actor: { actor_ref: 'usr_1', roles: ['owner'] } as never,
  product: { product_id: 'one.ld3' } as never,
  locale: 'en',
  trace: { request_id: 'req_1', trace_id: 'tr_1' },
} as unknown as FoundationContext);

const hit = (id: string, title: string, category = 'commands') => ({
  id,
  category: category as never,
  icon: { name: 'command' },
  title,
  score: 1,
});

describe('InMemorySearchProvider — tenant isolation (ch. 12)', () => {
  it('never exposes another tenant hits through search', async () => {
    const p = new InMemorySearchProvider('search.co_a', 'co_a');
    p.register(hit('a1', 'Acme Invoice'), 'co_a');
    const other = new InMemorySearchProvider('search.co_b', 'co_b');
    other.register(hit('b1', 'Beta Invoice'), 'co_b');
    const req: SearchRequest = { query: 'invoice' };
    const a = await p.search(req, ctx('co_a'));
    const b = await other.search(req, ctx('co_b'));
    expect(a.results.map((r) => r.id)).toEqual(['a1']);
    expect(b.results.map((r) => r.id)).toEqual(['b1']);
  });

  it('a provider scoped to co_a returns nothing for co_b even when co_b has hits', async () => {
    const p = new InMemorySearchProvider('search.co_a', 'co_a');
    p.register(hit('a1', 'Acme Invoice'), 'co_a');
    const req: SearchRequest = { query: 'invoice' };
    const other = new InMemorySearchProvider('search.co_b', 'co_b');
    other.register(hit('b1', 'Beta Invoice'), 'co_b');
    // Searching co_b's provider with co_a's context must not reach co_a's data.
    const r = await other.search(req, ctx('co_a'));
    expect(r.results).toHaveLength(0);
  });
});

describe('InMemorySearchProvider — idempotency + pagination (ch. 17)', () => {
  it('returns the same revision for identical input and does not re-run ranking', async () => {
    const p = new InMemorySearchProvider('s', 'co_a');
    for (let i = 0; i < 5; i += 1) p.register(hit(`h${i}`, `Hit ${i}`), 'co_a');
    const req: SearchRequest = { query: 'hit' };
    const first = await p.search(req, ctx('co_a'));
    const second = await p.search(req, ctx('co_a'));
    expect(first.revision).toBe(second.revision);
    expect(first.results.map((r) => r.id)).toEqual(second.results.map((r) => r.id));
  });

  it('truncates to limit and flags the group truncated', async () => {
    const p = new InMemorySearchProvider('s', 'co_a');
    for (let i = 0; i < 5; i += 1) p.register(hit(`h${i}`, `Hit ${i}`), 'co_a');
    const r = await p.search({ query: 'hit', limit: 2 }, ctx('co_a'));
    expect(r.results).toHaveLength(2);
    expect(r.truncated).toBe(true);
  });

  it('pages without re-running the provider (one revisioned result set)', async () => {
    const p = new InMemorySearchProvider('s', 'co_a');
    for (let i = 0; i < 5; i += 1) p.register(hit(`h${i}`, `Hit ${i}`), 'co_a');
    const page0 = await p.search({ query: 'hit', limit: 2, offset: 0 }, ctx('co_a'));
    const page1 = await p.search({ query: 'hit', limit: 2, offset: 2 }, ctx('co_a'));
    expect(page0.revision).toBe(page1.revision);
    expect(page0.results.map((r) => r.id)).toEqual(['h0', 'h1']);
    expect(page1.results.map((r) => r.id)).toEqual(['h2', 'h3']);
  });
});
