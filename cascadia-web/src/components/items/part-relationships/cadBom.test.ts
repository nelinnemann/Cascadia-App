// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * The CAD BOM virtual rows: parsing, the dynamic column union and the sorts.
 *
 * These are the whole of the data behaviour of the local-parts table. The
 * values must survive verbatim — `"1000.00"` is what the connector wrote, and
 * this table has no business turning it into `1000` or guessing a unit — so
 * the tests pin the exact cell text as well as the orders.
 *
 * Run: npx vitest run cascadia-web/src/components/items/part-relationships/cadBom.test.ts
 */

import { describe, expect, it } from 'vitest'
import {
  CAD_BOM_ATTRIBUTE,
  MISSING_CELL,
  buildCadBomColumns,
  cadBomCellText,
  compareCadBomLines,
  isCadBomCellMissing,
  parseCadBom,
  sortCadBomRows,
} from './cadBom'
import type { CadBomColumn, CadBomRow } from './cadBom'

/** The connector's example payload, in its own (line 2, 10, 1) order. */
const attributes: Record<string, unknown> = {
  [CAD_BOM_ATTRIBUTE]: [
    {
      Line: '2',
      CadName: 'Flange-EN-1092-1-DN80',
      Type: 'Flange',
      Quantity: '2',
      Properties: { Standard: 'EN 1092-1', Size: 'DN80' },
      Source: 'local',
    },
    {
      Line: '10',
      CadName: 'Elbow-EN-10253-4-90-DN80x2',
      Quantity: '1',
      // The connector also writes the type inside the mechanical properties
      // (a live assembly does); the dedicated Type column reads it there.
      Properties: {
        Type: 'Elbow',
        Standard: 'EN 10253-4',
        Size: 'DN80',
        ProfileLength: '1000.00',
      },
      Source: 'local',
    },
    {
      Line: '1',
      CadName: 'Pipe-DN80',
      Quantity: '1',
      Properties: { Size: 'DN80', Material: '1.4404' },
      Source: 'local',
    },
  ],
}

function column(rows: Array<CadBomRow>, id: string): CadBomColumn {
  const found = buildCadBomColumns(rows).find((entry) => entry.id === id)
  if (!found) throw new Error(`no column ${id}`)
  return found
}

/** The repo's strict tsconfig has `noUncheckedIndexedAccess`; assert the row. */
function rowAt(rows: Array<CadBomRow>, index: number): CadBomRow {
  const row = rows[index]
  if (!row) throw new Error(`no row ${index}`)
  return row
}

describe('parseCadBom', () => {
  it('reads the CAD_BOM array without rewriting the values', () => {
    const rows = parseCadBom(attributes)
    expect(rows).toHaveLength(3)
    expect(rowAt(rows, 1).cadName).toBe('Elbow-EN-10253-4-90-DN80x2')
    expect(rowAt(rows, 1).quantity).toBe('1')
    expect(rowAt(rows, 1).line).toBe('10')
    expect(rowAt(rows, 1).properties.ProfileLength).toBe('1000.00')
    // `Source` is present on every row but is not a property column.
    expect(rowAt(rows, 1).properties).not.toHaveProperty('Source')
  })

  it('keeps an absent Type absent rather than inventing one', () => {
    const rows = parseCadBom(attributes)
    expect(rowAt(rows, 2).type).toBeNull()
  })

  it('surfaces a nested Properties.Type in the Type column, not twice', () => {
    const rows = parseCadBom(attributes)
    expect(rowAt(rows, 1).type).toBe('Elbow')
    expect(cadBomCellText(rowAt(rows, 1), column(rows, 'type'))).toBe('Elbow')
    expect(
      buildCadBomColumns(rows).some((col) => col.id === 'property:Type'),
    ).toBe(false)
  })

  it('prefers a top-level Type over the nested property', () => {
    const rows = parseCadBom({
      [CAD_BOM_ATTRIBUTE]: [
        {
          Line: '1',
          CadName: 'X',
          Type: 'Top',
          Properties: { Type: 'Nested' },
        },
      ],
    })
    expect(rowAt(rows, 0).type).toBe('Top')
  })

  it('treats a missing, empty or malformed attribute as no rows', () => {
    expect(parseCadBom(undefined)).toEqual([])
    expect(parseCadBom(null)).toEqual([])
    expect(parseCadBom({})).toEqual([])
    expect(parseCadBom({ [CAD_BOM_ATTRIBUTE]: 'not json' })).toEqual([])
    expect(parseCadBom({ [CAD_BOM_ATTRIBUTE]: { Line: '1' } })).toEqual([])
  })

  it('skips non-object entries instead of dropping the section', () => {
    const rows = parseCadBom({
      [CAD_BOM_ATTRIBUTE]: [null, 'x', 7, { CadName: 'Bolt M8' }],
    })
    expect(rows).toHaveLength(1)
    expect(rowAt(rows, 0).cadName).toBe('Bolt M8')
    expect(rowAt(rows, 0).properties).toEqual({})
  })

  it('accepts a JSON-encoded attribute value', () => {
    const rows = parseCadBom({
      [CAD_BOM_ATTRIBUTE]: JSON.stringify([
        { Line: 1, CadName: 'Pipe', Quantity: 1, Properties: {} },
      ]),
    })
    expect(rows).toHaveLength(1)
    expect(rowAt(rows, 0).line).toBe(1)
    expect(rowAt(rows, 0).quantity).toBe('1')
  })
})

describe('buildCadBomColumns', () => {
  it('is Name, Type, Qty then the Properties union in first-appearance order', () => {
    const columns = buildCadBomColumns(parseCadBom(attributes))
    expect(columns.map((entry) => entry.label)).toEqual([
      'Name',
      'Type',
      'Qty',
      'Standard',
      'Size',
      'ProfileLength',
      'Material',
    ])
    // Name and Qty are the row's identity; only Type and Properties are optional.
    expect(
      columns.filter((entry) => !entry.hideable).map((entry) => entry.label),
    ).toEqual(['Name', 'Qty'])
  })

  it('has no columns for a missing attribute', () => {
    const columns = buildCadBomColumns(parseCadBom(undefined))
    expect(columns.map((entry) => entry.label)).toEqual(['Name', 'Type', 'Qty'])
  })
})

describe('cadBomCellText', () => {
  const rows = parseCadBom(attributes)

  it('renders values verbatim and missing values as an em dash', () => {
    const name = column(rows, 'property:Standard')
    expect(cadBomCellText(rowAt(rows, 1), name)).toBe('EN 10253-4')
    const profileLength = column(rows, 'property:ProfileLength')
    expect(cadBomCellText(rowAt(rows, 1), profileLength)).toBe('1000.00')
    expect(cadBomCellText(rowAt(rows, 0), profileLength)).toBe(MISSING_CELL)
    expect(isCadBomCellMissing(rowAt(rows, 0), profileLength)).toBe(true)
    expect(cadBomCellText(rowAt(rows, 2), column(rows, 'type'))).toBe(
      MISSING_CELL,
    )
  })

  it('renders a blank string as missing', () => {
    const rowsWithBlank = parseCadBom({
      [CAD_BOM_ATTRIBUTE]: [
        { Line: '1', CadName: '  ', Properties: { Size: '' } },
      ],
    })
    expect(
      cadBomCellText(rowAt(rowsWithBlank, 0), column(rowsWithBlank, 'name')),
    ).toBe(MISSING_CELL)
    expect(
      cadBomCellText(
        rowAt(rowsWithBlank, 0),
        column(rowsWithBlank, 'property:Size'),
      ),
    ).toBe(MISSING_CELL)
  })
})

describe('sortCadBomRows', () => {
  const rows = parseCadBom(attributes)
  const columns = buildCadBomColumns(rows)

  it('defaults to Line order, numeric-aware', () => {
    const ordered = sortCadBomRows(rows, columns, null)
    expect(ordered.map((row) => row.line)).toEqual(['1', '2', '10'])
    // The input keeps its wire order.
    expect(rows.map((row) => row.line)).toEqual(['2', '10', '1'])
  })

  it('falls back to a string comparison for non-numeric lines', () => {
    const alpha = parseCadBom({
      [CAD_BOM_ATTRIBUTE]: [
        { Line: 'B', CadName: 'B' },
        { Line: 'A', CadName: 'A' },
      ],
    })
    expect([...alpha].sort(compareCadBomLines).map((row) => row.line)).toEqual([
      'A',
      'B',
    ])
  })

  it('sorts a clicked column ascending and descending', () => {
    const nameColumn = column(rows, 'name')
    const ascending = sortCadBomRows(rows, columns, {
      id: nameColumn.id,
      direction: 'asc',
    })
    expect(ascending.map((row) => row.cadName)).toEqual([
      'Elbow-EN-10253-4-90-DN80x2',
      'Flange-EN-1092-1-DN80',
      'Pipe-DN80',
    ])
    const descending = sortCadBomRows(rows, columns, {
      id: nameColumn.id,
      direction: 'desc',
    })
    expect(descending.map((row) => row.cadName)).toEqual([
      'Pipe-DN80',
      'Flange-EN-1092-1-DN80',
      'Elbow-EN-10253-4-90-DN80x2',
    ])
  })

  it('sorts a dynamic property column numerically without rewriting it', () => {
    const values = parseCadBom({
      [CAD_BOM_ATTRIBUTE]: [
        { Line: '1', CadName: 'C', Properties: { Length: '1000.00' } },
        { Line: '2', CadName: 'A', Properties: { Length: '80' } },
        { Line: '3', CadName: 'B', Properties: { Length: '900' } },
      ],
    })
    const length = column(values, 'property:Length')
    const ordered = sortCadBomRows(values, buildCadBomColumns(values), {
      id: length.id,
      direction: 'asc',
    })
    expect(ordered.map((row) => cadBomCellText(row, length))).toEqual([
      '80',
      '900',
      '1000.00',
    ])
  })

  it('falls back to Line order when the sorted column does not exist', () => {
    const ordered = sortCadBomRows(rows, columns, {
      id: 'property:Missing',
      direction: 'asc',
    })
    expect(ordered.map((row) => row.line)).toEqual(['1', '2', '10'])
  })
})
