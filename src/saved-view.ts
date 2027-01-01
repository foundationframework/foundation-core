/**
 * Saved views and table configuration — SoT §14.14, §18.6, §44.4.
 *
 * Filter evaluation, column resolution, sorting, grouping and the sharing rules for a saved
 * view. Pure functions over data the caller already holds.
 *
 * Two rules run through this file, and both are about not lying to the user.
 *
 * **A permission-aware column is removed, not blanked.** SoT §14.14 lists "Permission-aware
 * Columns", and a column of empty cells says "this record has no value here" when the truth
 * is "you may not see it" — a different statement, and the wrong one.
 *
 * **Client-side filtering never widens a result set.** These functions run over rows the
 * server already scoped and returned. Filtering here is presentation; it can only ever
 * remove rows the user was already permitted to see.
 *
 * Ported from Foundation v1 (packages/foundation/core/src/saved-view.ts) unchanged -- a real
 * gap, no v2 equivalent found anywhere. `ColumnConfiguration`/`FilterCondition`/
 * `FilterExpression`/`GroupExpression`/`SavedView`/`SortExpression`/`EMPTY_FILTER` didn't
 * exist in v2's contracts either -- added as a new `foundation-contracts/saved-view.ts`
 * module alongside this.
 */
import type {
  ColumnConfiguration,
  FilterCondition,
  FilterExpression,
  GroupExpression,
  SavedView,
  SortExpression,
} from "@ottili/foundation-contracts/saved-view";
import { EMPTY_FILTER } from "@ottili/foundation-contracts/saved-view";

// --- Filter evaluation --------------------------------------------------------------------

export type FieldReader<T> = (row: T, field: string) => unknown;

/** Reads `a.b.c` from a plain object. Returns undefined rather than throwing on a gap. */
export function defaultFieldReader<T>(row: T, field: string): unknown {
  let current: unknown = row;
  for (const segment of field.split(".")) {
    if (current === null || current === undefined || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export function evaluateFilter<T>(
  row: T,
  expression: FilterExpression,
  read: FieldReader<T> = defaultFieldReader,
): boolean {
  switch (expression.kind) {
    case "and":
      // An empty AND is true: `EMPTY_FILTER` is the "no filter" value, and a no-op filter
      // that excluded everything would make an unfiltered table render empty.
      return expression.children.every((child) => evaluateFilter(row, child, read));
    case "or":
      // An empty OR is false, matching boolean algebra — but it is never the default.
      return expression.children.some((child) => evaluateFilter(row, child, read));
    case "not":
      return !evaluateFilter(row, expression.child, read);
    case "condition":
      return evaluateCondition(read(row, expression.field), expression);
  }
}

export function evaluateCondition(value: unknown, condition: FilterCondition): boolean {
  const { operator, value: operand } = condition;

  switch (operator) {
    case "is_null":
      return value === null || value === undefined;
    case "is_not_null":
      return value !== null && value !== undefined;
    default:
      break;
  }

  // Every remaining operator compares against something. A null field cannot satisfy any of
  // them — including `neq`, because "not equal to X" over a missing value is a claim about
  // data that is not there.
  if (value === null || value === undefined) return false;

  switch (operator) {
    case "eq":
      return sameValue(value, operand);
    case "neq":
      return !sameValue(value, operand);
    case "gt":
      return compare(value, operand) > 0;
    case "gte":
      return compare(value, operand) >= 0;
    case "lt":
      return compare(value, operand) < 0;
    case "lte":
      return compare(value, operand) <= 0;
    case "contains":
      return text(value).includes(text(operand));
    case "starts_with":
      return text(value).startsWith(text(operand));
    case "in":
      return Array.isArray(operand) && operand.some((entry) => sameValue(value, entry));
    case "not_in":
      return Array.isArray(operand) && !operand.some((entry) => sameValue(value, entry));
    case "between": {
      if (!Array.isArray(operand) || operand.length !== 2) return false;
      // Inclusive at both ends: a date range that excluded its own end date would drop the
      // most recent day, which is the one people usually mean.
      return compare(value, operand[0]) >= 0 && compare(value, operand[1]) <= 0;
    }
  }
}

/** Case- and accent-insensitive, because a filter the user typed is not a database key. */
function text(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "string" || typeof b === "string") return text(a) === text(b);
  if (a instanceof Date || b instanceof Date) return compare(a, b) === 0;
  return false;
}

/**
 * Orders two values of unknown type.
 *
 * Dates are compared as instants and numbers as numbers, because comparing either as text
 * gets the answer wrong in a way that looks plausible — "10" sorts before "9", and
 * "2026-01-02" before "2026-01-10" only by luck of ISO formatting.
 */
export function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;

  const dateA = asDate(a);
  const dateB = asDate(b);
  if (dateA !== null && dateB !== null) return dateA - dateB;

  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);

  const numberA = Number(a);
  const numberB = Number(b);
  if (!Number.isNaN(numberA) && !Number.isNaN(numberB)) return numberA - numberB;

  // `localeCompare` rather than `<`: it puts "Ärger" next to "Arger" instead of after "Z".
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function asDate(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  // Only ISO-shaped strings. `Date.parse("5")` succeeds and would silently turn a numeric
  // id into a date in the year 2005.
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}([T ]|$)/.test(value)) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

export function applyFilter<T>(
  rows: readonly T[],
  expression: FilterExpression = EMPTY_FILTER,
  read: FieldReader<T> = defaultFieldReader,
): T[] {
  return rows.filter((row) => evaluateFilter(row, expression, read));
}

/** Counts the leaf conditions, for the "Clear N filters" affordance. */
export function countConditions(expression: FilterExpression): number {
  switch (expression.kind) {
    case "condition":
      return 1;
    case "not":
      return countConditions(expression.child);
    default:
      return expression.children.reduce((total, child) => total + countConditions(child), 0);
  }
}

export function isEmptyFilter(expression: FilterExpression): boolean {
  return countConditions(expression) === 0;
}

// --- Sorting ------------------------------------------------------------------------------

export function applySort<T>(
  rows: readonly T[],
  sort: readonly SortExpression[],
  read: FieldReader<T> = defaultFieldReader,
): T[] {
  if (sort.length === 0) return [...rows];

  // Stable by construction: `Array.prototype.sort` is stable in every supported engine, and
  // the comparator falls through to 0 so equal rows keep their incoming order. A table that
  // reshuffled ties on every re-render would make a list impossible to read.
  return [...rows].sort((a, b) => {
    for (const expression of sort) {
      const result = compare(read(a, expression.field), read(b, expression.field));
      if (result !== 0) return expression.direction === "desc" ? -result : result;
    }
    return 0;
  });
}

/**
 * Cycles a column through ascending → descending → unsorted.
 *
 * The third state matters: without it a user who sorted by the wrong column can never get
 * back to the list's natural order.
 */
export function toggleSort(
  sort: readonly SortExpression[],
  field: string,
  additive = false,
): SortExpression[] {
  const existing = sort.find((entry) => entry.field === field);
  const others = additive ? sort.filter((entry) => entry.field !== field) : [];

  if (!existing) return [...others, { field, direction: "asc" }];
  if (existing.direction === "asc") return [...others, { field, direction: "desc" }];
  return [...others];
}

// --- Grouping -----------------------------------------------------------------------------

export interface RowGroup<T> {
  field: string;
  /** The raw group value, so the caller can format it. */
  value: unknown;
  label: string;
  rows: readonly T[];
  collapsed: boolean;
}

/**
 * Groups by the first grouping expression.
 *
 * One level, deliberately. Multi-level grouping in a table is a report, and a report is a
 * different surface with different affordances — offering it here would produce something
 * that looks like a pivot table and behaves like neither.
 */
export function applyGrouping<T>(
  rows: readonly T[],
  grouping: readonly GroupExpression[] | undefined,
  read: FieldReader<T> = defaultFieldReader,
  format: (value: unknown) => string = (value) => (value === null || value === undefined ? "—" : String(value)),
): RowGroup<T>[] {
  const expression = grouping?.[0];
  if (!expression) return [];

  const buckets = new Map<string, { value: unknown; rows: T[] }>();

  for (const row of rows) {
    const value = read(row, expression.field);
    const key = String(value ?? " empty");
    const bucket = buckets.get(key) ?? { value, rows: [] };
    bucket.rows.push(row);
    buckets.set(key, bucket);
  }

  return [...buckets.values()]
    .sort((a, b) => compare(a.value, b.value))
    .map((bucket) => ({
      field: expression.field,
      value: bucket.value,
      label: format(bucket.value),
      rows: bucket.rows,
      collapsed: expression.collapsed ?? false,
    }));
}

// --- Columns ------------------------------------------------------------------------------

export interface ResolvedColumn extends ColumnConfiguration {
  /** False when the actor lacks a permission this column requires. */
  permitted: boolean;
}

export interface ColumnPermissionSource {
  columnId: string;
  /** Permissions required to see this column at all (SoT §14.14). */
  permissions?: readonly string[];
  /** A column the user may never hide — usually the row's own identity. */
  required?: boolean;
}

/**
 * Resolves the column set a user actually sees.
 *
 * A column the actor may not see is **removed**, not rendered empty: a column of blank cells
 * says "this record has no value here", which is a different claim from "you may not see
 * it", and the wrong one.
 */
export function resolveColumns(
  configuration: readonly ColumnConfiguration[],
  sources: readonly ColumnPermissionSource[],
  heldPermissions: ReadonlySet<string>,
): ResolvedColumn[] {
  const byId = new Map(sources.map((source) => [source.columnId, source]));

  return configuration
    .map((column) => {
      const source = byId.get(column.columnId);
      const permitted = (source?.permissions ?? []).every((permission) => heldPermissions.has(permission));
      return {
        ...column,
        permitted,
        // A required column cannot be hidden by a saved view — otherwise a shared view could
        // leave the next person with a table they cannot identify a row in.
        visible: source?.required ? true : column.visible,
      };
    })
    .filter((column) => column.permitted)
    .sort((a, b) => a.order - b.order || a.columnId.localeCompare(b.columnId));
}

export function visibleColumns(columns: readonly ResolvedColumn[]): ResolvedColumn[] {
  const pinnedLeft = columns.filter((column) => column.visible && column.pinned === "left");
  const unpinned = columns.filter((column) => column.visible && !column.pinned);
  const pinnedRight = columns.filter((column) => column.visible && column.pinned === "right");
  // Pinned columns keep their edge regardless of order, which is the whole point of pinning.
  return [...pinnedLeft, ...unpinned, ...pinnedRight];
}

/** Moves a column, renumbering the rest so `order` stays dense and comparable. */
export function reorderColumn(
  columns: readonly ColumnConfiguration[],
  columnId: string,
  toIndex: number,
): ColumnConfiguration[] {
  const ordered = [...columns].sort((a, b) => a.order - b.order);
  const fromIndex = ordered.findIndex((column) => column.columnId === columnId);
  if (fromIndex === -1) return ordered;

  const [moved] = ordered.splice(fromIndex, 1);
  ordered.splice(Math.max(0, Math.min(toIndex, ordered.length)), 0, moved!);
  return ordered.map((column, index) => ({ ...column, order: index }));
}

export function setColumnVisible(
  columns: readonly ColumnConfiguration[],
  columnId: string,
  visible: boolean,
): ColumnConfiguration[] {
  return columns.map((column) => (column.columnId === columnId ? { ...column, visible } : column));
}

/** Clamped, because a column dragged to 12px is unreadable and unrecoverable by dragging. */
export const MIN_COLUMN_WIDTH = 48;
export const MAX_COLUMN_WIDTH = 800;

export function setColumnWidth(
  columns: readonly ColumnConfiguration[],
  columnId: string,
  width: number,
): ColumnConfiguration[] {
  const clamped = Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, Math.round(width)));
  return columns.map((column) => (column.columnId === columnId ? { ...column, width: clamped } : column));
}

// --- Saved views --------------------------------------------------------------------------

export interface ViewPermissions {
  /** The actor may create and edit their own views. */
  canSaveOwn: boolean;
  /** The actor may publish a view to the whole company. */
  canShareCompany: boolean;
  canShareTeam?: boolean;
  canShareRole?: boolean;
}

export type ViewScope = SavedView["scope"];

/**
 * Whether the actor may save a view at this scope.
 *
 * Sharing scopes are separate permissions because they are separate decisions: publishing a
 * view to a whole company changes what everyone's default list looks like, which is nearer
 * to a configuration change than to a personal preference.
 */
export function canSaveAtScope(scope: ViewScope, permissions: ViewPermissions): boolean {
  switch (scope) {
    case "user":
      return permissions.canSaveOwn;
    case "team":
      return permissions.canShareTeam ?? false;
    case "role":
      return permissions.canShareRole ?? false;
    case "company":
      return permissions.canShareCompany;
  }
}

/** Precedence when several views claim to be the default, narrowest first. */
const SCOPE_PRECEDENCE: readonly ViewScope[] = ["user", "team", "role", "company"];

/**
 * Picks the view to apply when none is explicitly selected.
 *
 * A user's own default beats a team's, which beats the company's — the narrowest scope
 * wins, because it is the one set closest to the person looking at the list.
 */
export function resolveDefaultView(views: readonly SavedView[]): SavedView | null {
  for (const scope of SCOPE_PRECEDENCE) {
    const candidate = views.find((view) => view.isDefault && view.scope === scope);
    if (candidate) return candidate;
  }
  return views[0] ?? null;
}

export interface ViewDiff {
  columnsChanged: boolean;
  filtersChanged: boolean;
  sortChanged: boolean;
  groupingChanged: boolean;
  densityChanged: boolean;
  dirty: boolean;
}

/**
 * Compares the working state against the saved view.
 *
 * Drives the "unsaved view changes" affordance. Structural rather than reference equality,
 * so re-deriving an identical column array does not falsely report a change and train the
 * user to ignore the badge.
 */
export function diffView(saved: SavedView, current: Partial<SavedView>): ViewDiff {
  const columnsChanged =
    current.columns !== undefined && !sameJson(normalizeColumns(saved.columns), normalizeColumns(current.columns));
  const filtersChanged = current.filters !== undefined && !sameJson(saved.filters, current.filters);
  const sortChanged = current.sort !== undefined && !sameJson(saved.sort, current.sort);
  const groupingChanged =
    current.grouping !== undefined && !sameJson(saved.grouping ?? [], current.grouping ?? []);
  const densityChanged = current.density !== undefined && saved.density !== current.density;

  return {
    columnsChanged,
    filtersChanged,
    sortChanged,
    groupingChanged,
    densityChanged,
    dirty: columnsChanged || filtersChanged || sortChanged || groupingChanged || densityChanged,
  };
}

/** Sorted and width-normalised, so an unchanged view compares equal whatever order it arrives in. */
function normalizeColumns(columns: readonly ColumnConfiguration[]): unknown {
  return [...columns]
    .sort((a, b) => a.columnId.localeCompare(b.columnId))
    .map((column) => ({
      columnId: column.columnId,
      visible: column.visible,
      order: column.order,
      pinned: column.pinned ?? null,
      width: column.width ?? null,
    }));
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Applies a view to a row set: filter, then sort, then group. */
export interface AppliedView<T> {
  rows: readonly T[];
  groups: readonly RowGroup<T>[];
  columns: readonly ResolvedColumn[];
  /** Rows before filtering, so the empty state can say "0 of 312 match". */
  totalBeforeFilter: number;
}

export function applyView<T>(
  rows: readonly T[],
  view: Pick<SavedView, "columns" | "filters" | "sort" | "grouping">,
  options: {
    columnSources?: readonly ColumnPermissionSource[];
    permissions?: ReadonlySet<string>;
    read?: FieldReader<T>;
    formatGroup?: (value: unknown) => string;
  } = {},
): AppliedView<T> {
  const read = options.read ?? defaultFieldReader;

  const filtered = applyFilter(rows, view.filters, read);
  const sorted = applySort(filtered, view.sort, read);
  const groups = applyGrouping(sorted, view.grouping, read, options.formatGroup);
  const columns = resolveColumns(
    view.columns,
    options.columnSources ?? [],
    options.permissions ?? new Set<string>(),
  );

  return { rows: sorted, groups, columns, totalBeforeFilter: rows.length };
}

// --- Saving a view (SoT §44.4) --------------------------------------------------------------

/**
 * Concurrency for saved views.
 *
 * `SavedView.version` has been in the contract from the start and nothing read it, which
 * means every product was left to invent its own answer to the same question — and the
 * answer most of them reach for is last-write-wins. That is fine for a personal view and
 * quietly destructive for a shared one: two administrators tidy the company deal list on the
 * same afternoon, and whoever saves second silently discards the other's work with no error
 * and nothing to recover from.
 *
 * So a save carries the version it was based on, the server compares, and a stale save comes
 * back as a conflict rather than as a write.
 */
export type ViewSaveRejection = "missing_permission" | "empty_name" | "unknown_scope";

export interface ViewSaveRequest {
  viewId: string;
  scope: ViewScope;
  name: string;
  columns: readonly ColumnConfiguration[];
  filters: FilterExpression;
  sort: readonly SortExpression[];
  grouping?: readonly GroupExpression[];
  density?: SavedView["density"];
  /** The version this edit was based on. The server rejects a save that is behind. */
  baseVersion: number;
  isDefault?: boolean;
}

export type ViewSavePlan =
  | { ok: true; request: ViewSaveRequest }
  | { ok: false; reason: ViewSaveRejection; detail: string };

/**
 * Validates a save before it leaves the client.
 *
 * The scope check is the one that matters: a user who may only save their own view must not
 * be able to submit a company-scoped write and have it refused three seconds later, after
 * they have navigated away believing it worked.
 */
export function prepareViewSave(
  saved: SavedView,
  current: Partial<SavedView>,
  permissions: ViewPermissions,
): ViewSavePlan {
  const scope = (current.scope ?? saved.scope) as ViewScope;
  if (!SCOPE_PRECEDENCE.includes(scope)) {
    return { ok: false, reason: "unknown_scope", detail: "That sharing scope is not recognised." };
  }
  if (!canSaveAtScope(scope, permissions)) {
    return {
      ok: false,
      reason: "missing_permission",
      detail:
        scope === "user"
          ? "You cannot save views."
          : `You cannot share a view with the whole ${scope === "company" ? "company" : scope}.`,
    };
  }

  const name = (current.name ?? saved.name).trim();
  if (name.length === 0) {
    // A nameless view is unpickable in the switcher — the user would have to open each one
    // to find out which is which.
    return { ok: false, reason: "empty_name", detail: "A view needs a name." };
  }

  return {
    ok: true,
    request: {
      viewId: saved.viewId,
      scope,
      name,
      columns: current.columns ?? saved.columns,
      filters: current.filters ?? saved.filters,
      sort: current.sort ?? saved.sort,
      ...(current.grouping ?? saved.grouping ? { grouping: current.grouping ?? saved.grouping } : {}),
      ...(current.density ?? saved.density ? { density: current.density ?? saved.density } : {}),
      baseVersion: saved.version,
      ...(current.isDefault ?? saved.isDefault ? { isDefault: current.isDefault ?? saved.isDefault } : {}),
    },
  };
}

export interface ViewConflict {
  /** What the server holds now. */
  remote: SavedView;
  /** Which parts the other person changed. */
  remoteChanges: ViewDiff;
  /** Which parts this user changed. */
  localChanges: ViewDiff;
  /**
   * True when the two edits touched different parts, so keeping both is possible without
   * either person losing work.
   */
  automergeable: boolean;
}

/**
 * Describes a version conflict, and whether it can be resolved without asking.
 *
 * The distinction is worth the code. Two people editing *different* aspects of the same view
 * — one adding a column, the other changing the sort — is the common case, and forcing a
 * "keep mine or theirs" choice there makes someone throw away a change they did not need to.
 * Two people editing the *same* aspect genuinely needs a decision, and quietly picking one
 * is how the other person's work disappears.
 */
export function describeViewConflict(
  base: SavedView,
  local: Partial<SavedView>,
  remote: SavedView,
): ViewConflict {
  const localChanges = diffView(base, local);
  const remoteChanges = diffView(base, remote);

  const overlapping =
    (localChanges.columnsChanged && remoteChanges.columnsChanged) ||
    (localChanges.filtersChanged && remoteChanges.filtersChanged) ||
    (localChanges.sortChanged && remoteChanges.sortChanged) ||
    (localChanges.groupingChanged && remoteChanges.groupingChanged) ||
    (localChanges.densityChanged && remoteChanges.densityChanged);

  return { remote, remoteChanges, localChanges, automergeable: !overlapping };
}

/**
 * Combines two non-overlapping edits onto the remote version.
 *
 * Starts from `remote` rather than from the local copy, so anything the other person changed
 * survives by default and only the fields this user actually touched are applied over it.
 * Refuses when the edits overlap — a merge that silently picked a winner would be the
 * last-write-wins behaviour this whole mechanism exists to replace.
 */
export function mergeViewChanges(
  base: SavedView,
  local: Partial<SavedView>,
  remote: SavedView,
): SavedView | null {
  const conflict = describeViewConflict(base, local, remote);
  if (!conflict.automergeable) return null;

  const merged: SavedView = { ...remote };
  if (conflict.localChanges.columnsChanged && local.columns) merged.columns = local.columns;
  if (conflict.localChanges.filtersChanged && local.filters) merged.filters = local.filters;
  if (conflict.localChanges.sortChanged && local.sort) merged.sort = local.sort;
  if (conflict.localChanges.groupingChanged && local.grouping) merged.grouping = local.grouping;
  if (conflict.localChanges.densityChanged && local.density) merged.density = local.density;
  return merged;
}
