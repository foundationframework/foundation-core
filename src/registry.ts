// @ottili/foundation-core — subpath "./registry"
//
// The contribution registries: navigation, settings and commands, each keyed by id and each
// able to drop everything one owner contributed in a single call.
//
// That last capability is the reason these are classes rather than arrays. An extension being
// disabled has to take its contributions with it, immediately and completely, and a host that
// had to remember which ids an extension had registered would eventually forget one. Ported
// from `O@5af72b13:packages/foundation/core/src/settings.ts`'s `SettingsRegistry`, generalised
// over the three contribution kinds so the removal semantics cannot differ between them.

import type {
  CommandContribution,
  ContributionOwner,
  NavigationContribution,
  SettingsSectionContribution,
} from '@ottili/foundation-contracts/manifest';

export const MODULE_ID = 'ottili.foundation.core/registry' as const;

export function ownerKey(owner: ContributionOwner): string {
  switch (owner.kind) {
    case 'platform':
      return 'platform';
    case 'product':
      return `product:${owner.product_id}`;
    case 'extension':
      return `extension:${owner.extension_id}`;
  }
}

export interface Contribution {
  readonly owner: ContributionOwner;
}

/**
 * A registry of contributions of one kind.
 *
 * Duplicate registration of an id replaces rather than throws: a hot-reloading host registers
 * the same contribution repeatedly, and a registry that threw would make development impossible
 * while catching nothing a review would not.
 */
export class ContributionRegistry<T extends Contribution> {
  readonly #entries = new Map<string, T>();
  readonly #idOf: (entry: T) => string;

  public constructor(idOf: (entry: T) => string) {
    this.#idOf = idOf;
  }

  public register(entry: T): void {
    this.#entries.set(this.#idOf(entry), entry);
  }

  public registerAll(entries: readonly T[]): void {
    for (const entry of entries) this.register(entry);
  }

  public unregister(id: string): boolean {
    return this.#entries.delete(id);
  }

  /** Removes every contribution one owner made. The extension kill switch. */
  public unregisterOwner(owner: ContributionOwner): number {
    const key = ownerKey(owner);
    let removed = 0;
    for (const [id, entry] of this.#entries) {
      if (ownerKey(entry.owner) === key) {
        this.#entries.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  public get(id: string): T | undefined {
    return this.#entries.get(id);
  }

  public get size(): number {
    return this.#entries.size;
  }

  public list(): readonly T[] {
    return [...this.#entries.values()];
  }

  public clear(): void {
    this.#entries.clear();
  }
}

export const navigationRegistry = (): ContributionRegistry<NavigationContribution> =>
  new ContributionRegistry<NavigationContribution>((c) => c.id);

export const settingsRegistry = (): ContributionRegistry<SettingsSectionContribution> =>
  new ContributionRegistry<SettingsSectionContribution>((c) => c.section_id);

export const commandRegistry = (): ContributionRegistry<CommandContribution> =>
  new ContributionRegistry<CommandContribution>((c) => c.command_id);
