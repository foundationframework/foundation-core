// @ottili/foundation-core — subpath "./commands"
//
// Command palette matching, as a pure function over the registered commands.
//
// Pure because the palette runs on every keystroke and has to behave identically in a browser,
// in the terminal shell and in a test. The React binding in `@ottili/foundation-react/commands`
// supplies the keystrokes and the focus handling; the ranking lives here so both renderers rank
// the same way and a Rooke user and a web user build the same muscle memory.

import type { CommandContribution } from '@ottili/foundation-contracts/manifest';
import type { FoundationContext } from './context.js';
import { visibility } from './policy.js';

export const MODULE_ID = 'ottili.foundation.core/commands' as const;

export interface CommandMatch {
  readonly command: CommandContribution;
  readonly score: number;
  readonly matchedOn: 'title' | 'keyword' | 'subsequence';
}

/**
 * Rank commands against a query.
 *
 * Subsequence matching is last and scores lowest because it is the one that produces surprising
 * hits: "cn" matches "Create iNvoice", which is useful when you meant it and noise when you did
 * not. Ranking it below the exact and prefix matches means it only surfaces when nothing better
 * exists.
 */
export function matchCommands(
  commands: readonly CommandContribution[],
  query: string,
  context: FoundationContext,
  translate: (key: string) => string = (key) => key,
): readonly CommandMatch[] {
  const needle = query.trim().toLowerCase();
  const permitted = commands.filter(
    (c) => visibility(context, { permissions: c.required_permissions ?? [] }).kind === 'show',
  );
  if (!needle) {
    return permitted
      .map((command) => ({ command, score: 0, matchedOn: 'title' as const }))
      .sort((a, b) => compareTitles(a.command, b.command, translate));
  }

  const matches: CommandMatch[] = [];
  for (const command of permitted) {
    const title = translate(command.title_key).toLowerCase();
    const keywords = (command.keywords ?? []).map((k) => k.toLowerCase());
    if (title === needle) matches.push({ command, score: 1000, matchedOn: 'title' });
    else if (title.startsWith(needle)) matches.push({ command, score: 800, matchedOn: 'title' });
    else if (title.includes(needle)) matches.push({ command, score: 600, matchedOn: 'title' });
    else if (keywords.some((k) => k.includes(needle))) {
      matches.push({ command, score: 400, matchedOn: 'keyword' });
    } else if (isSubsequence(needle, title)) {
      matches.push({ command, score: 100, matchedOn: 'subsequence' });
    }
  }
  return matches.sort(
    (a, b) => b.score - a.score || compareTitles(a.command, b.command, translate),
  );
}

function compareTitles(
  a: CommandContribution,
  b: CommandContribution,
  translate: (key: string) => string,
): number {
  const ta = translate(a.title_key);
  const tb = translate(b.title_key);
  return ta < tb ? -1 : ta > tb ? 1 : 0;
}

export function isSubsequence(needle: string, haystack: string): boolean {
  let index = 0;
  for (const character of haystack) {
    if (character === needle[index]) index += 1;
    if (index === needle.length) return true;
  }
  return needle.length === 0;
}

/**
 * What running a command means, resolved once.
 *
 * A contribution carrying both a route and an action is a contribution with two behaviours, and
 * the palette would have to pick one. Refusing here means the ambiguity is caught when the
 * command is registered rather than when someone presses Enter.
 */
export type CommandTarget =
  | { readonly kind: 'navigate'; readonly route: string }
  | { readonly kind: 'action'; readonly actionId: string }
  | { readonly kind: 'invalid'; readonly reason: 'no_target' | 'ambiguous_target' };

export function commandTarget(command: CommandContribution): CommandTarget {
  const hasRoute = typeof command.route === 'string';
  const hasAction = typeof command.action_id === 'string';
  if (hasRoute && hasAction) return { kind: 'invalid', reason: 'ambiguous_target' };
  if (hasRoute) return { kind: 'navigate', route: command.route as string };
  if (hasAction) return { kind: 'action', actionId: command.action_id as string };
  return { kind: 'invalid', reason: 'no_target' };
}

/**
 * Rank a single piece of text against a query.
 *
 * Ported additively from foundation-2.1's `foundation-command` search ranking so the
 * foundation-shell QuickCreate can re-point to the platform's canonical command-ranking owner
 * (`@ottili/foundation-core/commands`, WS-E) instead of adopting the out-of-scope
 * `foundation-command` package (which maps to WS-J). Pure and shared so browser and shell
 * rank identically.
 */
export function scoreText(text: string, needle: string): number {
  const haystack = text.toLowerCase();

  if (haystack === needle) return SCORE_EXACT;
  if (haystack.startsWith(needle)) return SCORE_PREFIX + lengthBonus(haystack, needle);
  if (new RegExp(`\\b${escapeRegExp(needle)}`).test(haystack)) {
    return SCORE_WORD_PREFIX + lengthBonus(haystack, needle);
  }
  if (haystack.includes(needle)) return SCORE_SUBSTRING + lengthBonus(haystack, needle);
  if (isSubsequence(needle, haystack)) return SCORE_SUBSEQUENCE + lengthBonus(haystack, needle);

  const budget = typoBudget(needle);
  if (budget > 0 && anyWordWithinDistance(haystack, needle, budget)) return SCORE_FUZZY;
  return 0;
}

const SCORE_EXACT = 1000;
const SCORE_PREFIX = 800;
const SCORE_WORD_PREFIX = 600;
const SCORE_SUBSTRING = 400;
const SCORE_SUBSEQUENCE = 200;
const SCORE_FUZZY = 100;

function lengthBonus(haystack: string, needle: string): number {
  return Math.max(0, 100 - (haystack.length - needle.length));
}

function typoBudget(query: string): number {
  if (query.length < 4) return 0;
  if (query.length < 8) return 1;
  return 2;
}

function anyWordWithinDistance(haystack: string, needle: string, budget: number): boolean {
  for (const word of haystack.split(/[\s\-_/.]+/)) {
    if (Math.abs(word.length - needle.length) > budget) continue;
    if (levenshteinWithin(word, needle, budget)) return true;
  }
  return false;
}

function levenshteinWithin(a: string, b: string, budget: number): boolean {
  if (Math.abs(a.length - b.length) > budget) return false;
  if (a === b) return true;

  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMinimum = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(current[j - 1]! + 1, previous[j]! + 1, previous[j - 1]! + cost);
      current.push(value);
      rowMinimum = Math.min(rowMinimum, value);
    }
    if (rowMinimum > budget) return false;
    previous = current;
  }
  return previous[b.length]! <= budget;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
