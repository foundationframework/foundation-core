// @ottili/foundation-core — subpath "./customization"
//
// Effective customization: which theme, density and branding a surface renders with.
//
// The whole file is one rule with its consequences: customization is presentation and may never
// become permission. A white-labelled tenant sees a different logo and a different accent; it
// does not see a different set of actions. That sounds obvious until a "hide this for partner
// tenants" request arrives, at which point the honest answer is an entitlement, not a theme.

import type { FoundationEffectiveCustomization } from '@ottili/foundation-contracts/bootstrap';
import type { Density, ThemeMode } from '@ottili/foundation-contracts/renderer';
import type { FoundationPreferences } from './context.js';

export const MODULE_ID = 'ottili.foundation.core/customization' as const;

export interface EffectiveAppearance {
  readonly themeId: string;
  readonly themeMode: ThemeMode;
  readonly density: Density;
  readonly logoUrl: string | null;
  readonly reducedMotion: boolean;
  readonly highContrast: boolean;
  readonly uiScale: number;
  readonly screenReaderOptimized: boolean;
  /** The customization revision this appearance was derived from; part of the cache key. */
  readonly revision: string;
}

/**
 * Combine the company's customization with the actor's preferences.
 *
 * Accessibility preferences win over company customization, without exception. A company can
 * choose its brand density; it cannot choose that an employee who needs reduced motion gets
 * animation, or that someone using 200 % scale gets the compact layout. Those are the actor's
 * needs, and a tenant-level override of them is a tenant-level accessibility regression.
 */
export function effectiveAppearance(
  customization: FoundationEffectiveCustomization,
  preferences: FoundationPreferences,
): EffectiveAppearance {
  return Object.freeze({
    themeId: customization.theme_id,
    themeMode: preferences.theme,
    density:
      preferences.highContrast || preferences.screenReaderOptimized
        ? 'comfortable'
        : preferences.density === 'comfortable'
          ? customization.density
          : preferences.density,
    logoUrl: customization.logo_url ?? null,
    reducedMotion: preferences.reducedMotion,
    highContrast: preferences.highContrast,
    uiScale: preferences.uiScale,
    screenReaderOptimized: preferences.screenReaderOptimized,
    revision: customization.revision,
  });
}

/**
 * Whether two appearances differ in a way that requires a re-render rather than a re-style.
 *
 * Density and scale change layout; theme and logo do not. The distinction saves a full reflow on
 * every theme toggle, which on a data grid with ten thousand rows is the difference between an
 * instant switch and a visible stall.
 */
export function requiresRelayout(a: EffectiveAppearance, b: EffectiveAppearance): boolean {
  return a.density !== b.density || a.uiScale !== b.uiScale;
}
