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
 * Everything here is pure so the parsing, the column union, the default-visible
 * set and the cell text can be exercised without a browser: `CadBomTable` owns
 * only the interaction state (which columns are visible) and hands the rows to
 * the mainline `DataGrid`, which owns the grid and its sorting.
 */

import {
  fromDbStructure,
  matchSnapshotRowCandidate,
  toMatchCandidate,
} from '@cascadia/commons/vault/cad-nodes'
import type { BOMTreeNode } from '@/components/bom/types'
import type { CadFileStructure } from '@cascadia/commons/vault/file-structure'

/** The `attributes` key the connector writes the local-part rows to. */
export const CAD_BOM_ATTRIBUTE = 'CAD_BOM'

/** Cell text where a row carries no value. */
export const MISSING_CELL = '-'

/** Column id prefix for a dynamic `Properties` column. */
const PROPERTY_COLUMN_PREFIX = 'property:'

/**
 * `Properties` keys that already have a column of their own. The connector
 * has written the part type both top-level (`"Type": "Elbow"`) and inside the
 * mechanical properties (`Properties.Type`); the dedicated Type column reads
 * either, so the dynamic union must not repeat it as a second column.
 */
const RESERVED_PROPERTY_KEYS = new Set(['Type'])

/**
 * The `Properties` keys the table shows by default, in the order they appear
 * after Name, Type and Qty. A key no row carries has no column at all, so this
 * is a preference list, not a guarantee; every other property key still gets a
 * column, hidden until the user turns it on in the Columns menu.
 */
export const DEFAULT_VISIBLE_PROPERTY_KEYS = [
  'Subcategory',
  'Size',
  'Thickness',
  'Standard',
  'Material',
] as const

/** A plain decimal: optional sign, digits, optional fraction. */
const PLAIN_DECIMAL = /^-?\d+(\.\d+)?$/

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
  /**
   * When the row resolved to exactly one PDM BOM child (same rule as the GLB
   * tree's handle join), the item a right-click navigates to. Absent on a
   * CAD-only row that has no PDM item behind it.
   */
  itemId?: string
  itemNumber?: string
  itemType?: string
}

export type CadBomColumnKind = 'name' | 'type' | 'qty' | 'property'

export interface CadBomColumn {
  id: string
  label: string
  kind: CadBomColumnKind
  /** Set only on a `property` column. */
  propertyKey: string | null
  /** False only for Name: it is the row's identity, so it cannot be hidden. */
  hideable: boolean
  /** Whether the Columns menu shows it before the user changes anything. */
  defaultVisible: boolean
  /** Width for the DataGrid column's `meta`. */
  width: string
  align: 'left' | 'center'
}

/**
 * A stable, numeric-aware collator. It is created once because it is the
 * fallback comparison for every value: `"DN80"` sorts after `"DN8"` and `"10"`
 * after `"2"`, and plain strings compare case-insensitively.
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

/**
 * Display text for one value: a plain decimal loses its trailing zeros
 * (`"2.000000"` -> `"2"`, `"88.900000"` -> `"88.9"`), every other value is
 * shown verbatim, and a missing value is `MISSING_CELL`.
 *
 * This formats for display only. The parsed row keeps exactly the text the
 * connector wrote, so a later save or export still sees `"2.000000"`.
 */
export function formatCadBomCellValue(value: unknown): string {
  const text = textOf(value)
  if (text === null) return MISSING_CELL
  if (!PLAIN_DECIMAL.test(text)) return text
  return text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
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
 * A `local`/`library` snapshot row that resolved to exactly one PDM BOM child,
 * the target a right-click navigates to. Absent on a CAD-only row that has no
 * PDM item behind it.
 */
export interface MatchedBomItem {
  itemId: string
  itemNumber: string
  itemType: string
}

/**
 * Every node in a (possibly nested) BOM tree, deduplicated by `masterId` so a
 * part used under several parents appears once — the same rule the server's
 * `CadModelNodeService.bomCandidates` applies when it walks the BOM to leaf
 * depth. A flat list already satisfies it and passes through unchanged; a
 * nested tree is walked recursively so a matched snapshot row can resolve to a
 * part at any depth, not only to a top-level child.
 */
function flattenBomNodes(nodes: Array<BOMTreeNode>): Array<BOMTreeNode> {
  const byMaster = new Map<string, BOMTreeNode>()
  const walk = (list: Array<BOMTreeNode>): void => {
    for (const node of list) {
      const key = node.masterId ?? node.itemId
      if (!byMaster.has(key)) byMaster.set(key, node)
      if (node.children) walk(node.children)
    }
  }
  walk(nodes)
  return [...byMaster.values()]
}

/**
 * The `local` and `library` rows of a DB CAD structure snapshot (schemaVersion
 * 2) that resolve to exactly one PDM BOM child, keyed by the snapshot row's
 * `rowKey`. The shared matcher (`fromDbStructure` + `matchSnapshotRowCandidate`)
 * is the single rule, the same one the GLB tree's handle join uses — a row's
 * exact `itemNumber` that normalises to exactly one BOM child is linkable.
 * `external` rows are PDM edges and already render in the linked tree, so they
 * are not matched here. Candidates are every BOM descendant (flattened), not
 * only the direct children, so a nested subassembly's part can resolve too.
 */
export function matchedBomItemsByRowKey(
  snapshot: CadFileStructure,
  bomNodes: Array<BOMTreeNode>,
): Map<string, MatchedBomItem> {
  const matched = new Map<string, MatchedBomItem>()
  const bom = fromDbStructure(snapshot)
  if (!bom) return matched
  const candidates = flattenBomNodes(bomNodes).map((node) =>
    toMatchCandidate({
      id: node.itemId,
      masterId: node.masterId ?? node.itemId,
      itemNumber: node.itemNumber,
      name: node.name,
      itemType: node.itemType,
      revision: node.revision,
      state: node.state,
    }),
  )
  for (const row of bom.rows) {
    if (row.class !== 'local' && row.class !== 'library') continue
    const candidate = matchSnapshotRowCandidate(row, candidates)
    if (candidate && row.rowKey) {
      matched.set(row.rowKey, {
        itemId: candidate.itemId,
        itemNumber: candidate.itemNumber,
        itemType: candidate.itemType,
      })
    }
  }
  return matched
}

/**
 * Name, Type and Qty, then one column per distinct `Properties` key.
 *
 * The property columns are ordered by `DEFAULT_VISIBLE_PROPERTY_KEYS` first —
 * that is the default-visible set a workshop table needs — and then the
 * remaining keys in first appearance across the rows, so an unknown property
 * still gets a column but starts hidden and never displaces a known one.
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
      defaultVisible: true,
      width: '220px',
      align: 'left',
    },
    {
      id: 'type',
      label: 'Type',
      kind: 'type',
      propertyKey: null,
      hideable: true,
      defaultVisible: true,
      width: '90px',
      align: 'center',
    },
    {
      id: 'qty',
      label: 'Qty',
      kind: 'qty',
      propertyKey: null,
      hideable: true,
      defaultVisible: true,
      width: '70px',
      align: 'center',
    },
  ]

  // First appearance is the connector's property order — the only statement
  // anyone made about it — and it is stable from one render to the next.
  const propertyKeys: Array<string> = []
  const seen = new Set<string>()
  for (const row of rows) {
    for (const key of Object.keys(row.properties)) {
      if (seen.has(key) || RESERVED_PROPERTY_KEYS.has(key)) continue
      seen.add(key)
      propertyKeys.push(key)
    }
  }

  const defaultKeys = DEFAULT_VISIBLE_PROPERTY_KEYS.filter((key) =>
    seen.has(key),
  )
  const defaultKeySet = new Set<string>(defaultKeys)
  const orderedKeys = [
    ...defaultKeys,
    ...propertyKeys.filter((key) => !defaultKeySet.has(key)),
  ]

  for (const key of orderedKeys) {
    columns.push({
      id: `${PROPERTY_COLUMN_PREFIX}${key}`,
      label: key,
      kind: 'property',
      propertyKey: key,
      hideable: true,
      defaultVisible: defaultKeySet.has(key),
      width: '120px',
      align: 'left',
    })
  }
  return columns
}

/** The column ids shown before the user opens the Columns menu. */
export function defaultVisibleColumnIds(
  columns: Array<CadBomColumn>,
): Array<string> {
  return columns
    .filter((column) => column.defaultVisible)
    .map((column) => column.id)
}

/** The value behind one cell, for display and for DataGrid's accessor. */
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

/** Cell text: the formatted value, or the missing marker. */
export function cadBomCellText(row: CadBomRow, column: CadBomColumn): string {
  return formatCadBomCellValue(cadBomColumnValue(row, column))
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

/**
 * `Line` order: numeric-aware, falling back to a string comparison. The table
 * starts from this order; DataGrid's own sorting state takes over from there.
 */
export function compareCadBomLines(a: CadBomRow, b: CadBomRow): number {
  return compareValues(a.line, b.line)
}
