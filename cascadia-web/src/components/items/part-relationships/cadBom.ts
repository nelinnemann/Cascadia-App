// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * The connector's local-part rows, as they arrive on the assembly item.
 *
 * A CAD assembly is built from local parts that need not be Cascadia items:
 * until an XREF resolves one, there is nothing to link a BOM edge to. The
 * connector parks the list on the item's `attributes` JSON under `CAD_BOM`
 * instead, and the BOM tab renders it as flat virtual rows beside the real
 * tree — they are neither items nor relationship edges.
 *
 * Everything here is pure so the parsing, the column union and the sort
 * orders can be exercised without a browser: the component owns only the
 * interaction state (which optional columns are hidden, which column sorts).
 */

/** The `attributes` key the connector writes the local-part rows to. */
export const CAD_BOM_ATTRIBUTE = 'CAD_BOM'

/** Cell text where a row carries no value. */
export const MISSING_CELL = '—'

/** Column id prefix for a dynamic `Properties` column. */
const PROPERTY_COLUMN_PREFIX = 'property:'

/**
 * `Properties` keys that already have a column of their own. The connector
 * has written the part type both top-level (`"Type": "Elbow"`) and inside the
 * mechanical properties (`Properties.Type`); the dedicated Type column reads
 * either, so the dynamic union must not repeat it as a second column.
 */
const RESERVED_PROPERTY_KEYS = new Set(['Type'])

export type CadBomSortDirection = 'asc' | 'desc'

export interface CadBomSort {
  /** A `CadBomColumn['id']`. */
  id: string
  direction: CadBomSortDirection
}

export interface CadBomRow {
  /** `Line`: the connector's own line number; the default order. */
  line: string | number | null
  /** `CadName`: the CAD component name. */
  cadName: string | null
  /** `Type` (from `PartProperties/Type`); absent on some parts. */
  type: string | null
  /** `Quantity` verbatim — never parsed, so a unit or format is not lost. */
  quantity: string | null
  /**
   * The part's mechanical properties verbatim. Every distinct key across the
   * rows becomes one column, so no property list is hard-coded here.
   */
  properties: Record<string, unknown>
}

export type CadBomColumnKind = 'name' | 'type' | 'qty' | 'property'

export interface CadBomColumn {
  id: string
  label: string
  kind: CadBomColumnKind
  /** Set only on a `property` column. */
  propertyKey: string | null
  /**
   * False for Name and Qty: they are part of the row's identity, so the
   * column menu does not offer to hide them.
   */
  hideable: boolean
  /** Width classes, mirroring the BOM tree's column tokens. */
  width: string
  align: 'left' | 'center'
}

/**
 * A stable, numeric-aware collator. It is created once because it is the
 * fallback comparison for every column: `"DN80"` sorts after `"DN8"` and
 * `"10"` after `"2"`, and plain strings compare case-insensitively.
 */
const collator = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
})

/** Cell text for one value, `null` where the value is absent or blank. */
function textOf(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value.trim() === '' ? null : value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  try {
    return JSON.stringify(value)
  } catch {
    return null
  }
}

function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  return value as Record<string, unknown>
}

/**
 * The raw entries, whether the attribute holds the array the connector writes
 * or a JSON-encoded string of it (an attribute edited by hand can be one).
 */
function entriesOf(value: unknown): Array<unknown> {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

/**
 * The virtual rows on one item, in the order the connector wrote them.
 *
 * Anything that is not an object is skipped: the array is free-form JSON, so
 * a malformed entry must not take the whole section down. `Line` is kept raw
 * (string or number) because the default sort reads it, not displays it.
 */
export function parseCadBom(
  attributes: Record<string, unknown> | null | undefined,
): Array<CadBomRow> {
  const rows: Array<CadBomRow> = []
  for (const entry of entriesOf(attributes?.[CAD_BOM_ATTRIBUTE])) {
    const record = recordOf(entry)
    if (!record) continue
    const line = record.Line
    const properties = recordOf(record.Properties) ?? {}
    rows.push({
      line: typeof line === 'string' || typeof line === 'number' ? line : null,
      cadName: textOf(record.CadName),
      // The connector has written `Type` both top-level and inside the
      // mechanical properties (`PartProperties/Type`); read either.
      type: textOf(record.Type) ?? textOf(properties.Type),
      quantity: textOf(record.Quantity),
      properties,
    })
  }
  return rows
}

/**
 * Name, Type and Qty, then one column per distinct `Properties` key. The key
 * order is first appearance across the rows, so the table is stable from one
 * render to the next; it is not sorted, because the connector's property
 * order is the only statement anyone made about it.
 */
export function buildCadBomColumns(
  rows: Array<CadBomRow>,
): Array<CadBomColumn> {
  const columns: Array<CadBomColumn> = [
    {
      id: 'name',
      label: 'Name',
      kind: 'name',
      propertyKey: null,
      hideable: false,
      width: 'w-64 flex-shrink-0',
      align: 'left',
    },
    {
      id: 'type',
      label: 'Type',
      kind: 'type',
      propertyKey: null,
      hideable: true,
      width: 'w-20 flex-shrink-0',
      align: 'center',
    },
    {
      id: 'qty',
      label: 'Qty',
      kind: 'qty',
      propertyKey: null,
      hideable: false,
      width: 'w-14 flex-shrink-0',
      align: 'center',
    },
  ]

  const seen = new Set<string>()
  for (const row of rows) {
    for (const key of Object.keys(row.properties)) {
      if (seen.has(key) || RESERVED_PROPERTY_KEYS.has(key)) continue
      seen.add(key)
      columns.push({
        id: `${PROPERTY_COLUMN_PREFIX}${key}`,
        label: key,
        kind: 'property',
        propertyKey: key,
        hideable: true,
        width: 'w-28 flex-shrink-0',
        align: 'left',
      })
    }
  }
  return columns
}

/** The value behind one cell, for display and for sorting. */
export function cadBomColumnValue(
  row: CadBomRow,
  column: CadBomColumn,
): unknown {
  switch (column.kind) {
    case 'name':
      return row.cadName
    case 'type':
      return row.type
    case 'qty':
      return row.quantity
    case 'property':
      return column.propertyKey === null
        ? null
        : row.properties[column.propertyKey]
  }
}

/** Whether the row has no value for the cell (absent or blank). */
export function isCadBomCellMissing(
  row: CadBomRow,
  column: CadBomColumn,
): boolean {
  return textOf(cadBomColumnValue(row, column)) === null
}

/** Cell text: the value verbatim, or the em dash where it is absent. */
export function cadBomCellText(row: CadBomRow, column: CadBomColumn): string {
  return textOf(cadBomColumnValue(row, column)) ?? MISSING_CELL
}

/** Comparison text; a missing value sorts as the empty string. */
function sortTextOf(value: unknown): string {
  return textOf(value) ?? ''
}

function finiteNumberOf(text: string): number | null {
  if (text.trim() === '') return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

/**
 * Numeric when both values read as numbers (`"1000.00"` vs `"900"`), the
 * numeric-aware collator otherwise. Sorting never rewrites the cell text.
 */
function compareValues(a: unknown, b: unknown): number {
  const at = sortTextOf(a)
  const bt = sortTextOf(b)
  const an = finiteNumberOf(at)
  const bn = finiteNumberOf(bt)
  if (an !== null && bn !== null) return an - bn
  return collator.compare(at, bt)
}

/** `Line` order: numeric-aware, falling back to a string comparison. */
export function compareCadBomLines(a: CadBomRow, b: CadBomRow): number {
  return compareValues(a.line, b.line)
}

/**
 * The rows as the table renders them. Without an explicit sort that is
 * `Line` order; a sort whose column no longer exists (the menu can hide it,
 * but never remove it) also falls back to `Line`. The input is not mutated.
 */
export function sortCadBomRows(
  rows: Array<CadBomRow>,
  columns: Array<CadBomColumn>,
  sort: CadBomSort | null,
): Array<CadBomRow> {
  const ordered = [...rows]
  const column =
    sort === null ? undefined : columns.find((col) => col.id === sort.id)
  if (!sort || !column) return ordered.sort(compareCadBomLines)
  const direction = sort.direction === 'asc' ? 1 : -1
  return ordered.sort(
    (a, b) =>
      direction *
      compareValues(cadBomColumnValue(a, column), cadBomColumnValue(b, column)),
  )
}
