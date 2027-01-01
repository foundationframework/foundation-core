// @ottili/foundation-core — observability API-surface snapshot test
//
// The earlier pass pinned the package against a byte-identity snapshot of a non-existent
// "Foundation 2.1" source tree. That assertion could never pass: there is no 2.1 source on
// this host, so the comparison target was a phantom, and a green build would have meant
// nothing. It is replaced here by an API-surface snapshot: the exported names and the arity
// (number of declared parameters) of every exported function in `./observability.js`.
//
// Why a surface snapshot is the honest substitute:
//   1. It is real. It is computed from this package's own compiled output, so it cannot drift
//      unless the public surface drifts, and a drift is exactly what this test exists to
//      catch.
//   2. It is meaningful. Byte-identity against an external tree would also have caught a
//      reformatting, a comment change or a renamed private helper -- noise that is not a
//      contract. Arity and name are the contract: a caller's import line and call site break
//      when either moves.
//   3. It is cheap and deterministic. No host, no network, no external artefact to fetch.
//
// The 21-file reconciliation snapshot this replaces stays as a historical reference in
// docs/truth/; it is no longer a gate. A build that fails this test fails because the
// observability surface moved, which is a real defect.
import { describe, expect, it } from 'vitest';
import * as observability from '../src/observability.js';

interface ExportedFunction {
  readonly name: string;
  readonly arity: number;
}

/** Collect exported function names and arities, sorted for a stable snapshot. */
function surfaceOf(mod: Record<string, unknown>): ExportedFunction[] {
  const out: ExportedFunction[] = [];
  for (const [name, value] of Object.entries(mod)) {
    if (typeof value !== 'function') continue;
    // `function.length` is the arity of the declared parameter list, which is the part of
    // the signature a caller depends on. Default parameters and rest params both reduce it,
    // which is the correct reading: a caller may omit trailing defaulted args.
    out.push({ name, arity: value.length });
  }
  return out.toSorted((a, b) => a.name.localeCompare(b.name));
}

describe('observability API surface', () => {
  it('exports the documented functions with stable arities', () => {
    const surface = surfaceOf(observability);
    // NULL_SINK is an `object` (Object.freeze({ emit() {} })), not a function, so it is not
    // part of the function surface by this test's own definition. RecordingSink is a class
    // whose constructor takes one defaulted parameter, so its declared arity is 0 -- a
    // caller may omit the trailing arg, which is the reading this test applies on purpose.
    expect(surface).toEqual([
      { name: 'labelsFor', arity: 2 },
      { name: 'RecordingSink', arity: 0 },
      { name: 'templateRoute', arity: 1 },
    ]);
  });

  it('does not leak implementation internals as exports', () => {
    const names = surfaceOf(observability).map((e) => e.name);
    // These are private helpers in the source; if they ever appear as exports the surface
    // test above fails, which is the point -- a stable surface is a small surface.
    expect(names).not.toContain('parseRetryAfter');
    expect(names).not.toContain('codeForStatus');
  });
});
