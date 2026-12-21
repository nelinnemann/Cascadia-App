// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * The CAD BOM virtual rows: parsing, the column union and default-visible set,
 * the display formatting and the `Line` order.
 *
 * These are the whole of the data behaviour of the local-parts table. The
 * parsed values must survive verbatim — `"1000.00"` is what the connector
 * wrote, and this table has no business turning it into `1000` in the data —
 * so the tests pin the stored value separately from the display text. Display
 * formatting is the one deliberate rewrite: a plain decimal loses its trailing
 * zeros (`"88.900000"` shows as `"88.9"`).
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
  defaultVisibleColumnIds,
  formatCadBomCellValue,
  isCadBomCellMissing,
  matchedBomItemsByRowKey,
  parseCadBom,
} from './cadBom'
import type { CadBomColumn, CadBomRow } from './cadBom'
import type { BOMTreeNode } from '@/components/bom/types'
import type { CadFileStructure } from '@cascadia/commons/vault/file-structure'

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

/**
 * One row carrying every default-visible property key plus two unknown ones,
 * in an order that is neither the default column order nor alphabetical.
 */
const standardAttributes: Record<string, unknown> = {
  [CAD_BOM_ATTRIBUTE]: [
    {
      Line: '1',
      CadName: 'Pipe-DN80',
      Type: 'Pipe',
      Quantity: '1',
      Properties: {
        Material: '1.4404',
        Thickness: '3.6',
        Subcategory: 'Pipe',
        Standard: 'EN 10220',
        Size: 'DN80',
        Zeta: 'z',
        Alpha: 'a',
      },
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
  it('is Name, Type, Qty then the Properties union with the known keys first', () => {
    const columns = buildCadBomColumns(parseCadBom(attributes))
    expect(columns.map((entry) => entry.label)).toEqual([
      'Name',
      'Type',
      'Qty',
      'Size',
      'Standard',
      'Material',
      'ProfileLength',
    ])
    // Name is the row's identity; every other column can be hidden.
    expect(
      columns.filter((entry) => !entry.hideable).map((entry) => entry.label),
    ).toEqual(['Name'])
  })

  it('has no columns for a missing attribute', () => {
    const columns = buildCadBomColumns(parseCadBom(undefined))
    expect(columns.map((entry) => entry.label)).toEqual(['Name', 'Type', 'Qty'])
  })

  it('orders the default-visible keys as specified, whatever order the row uses them in', () => {
    const columns = buildCadBomColumns(parseCadBom(standardAttributes))
    expect(columns.map((entry) => entry.label)).toEqual([
      'Name',
      'Type',
      'Qty',
      'Subcategory',
      'Size',
      'Thickness',
      'Standard',
      'Material',
      'Zeta',
      'Alpha',
    ])
  })

  it('keeps unknown property keys after the known ones, in first-appearance order, hidden by default', () => {
    const rows = parseCadBom(standardAttributes)
    // The two unknown keys are last, in the order the row lists them.
    expect(
      buildCadBomColumns(rows)
        .map((entry) => entry.label)
        .slice(-2),
    ).toEqual(['Zeta', 'Alpha'])
    expect(column(rows, 'property:Zeta').defaultVisible).toBe(false)
    expect(column(rows, 'property:Alpha').defaultVisible).toBe(false)
    expect(column(rows, 'property:Material').defaultVisible).toBe(true)
  })
})

describe('defaultVisibleColumnIds', () => {
  it('is Name, Type, Qty and the common mechanical properties', () => {
    const columns = buildCadBomColumns(parseCadBom(standardAttributes))
    expect(defaultVisibleColumnIds(columns)).toEqual([
      'name',
      'type',
      'qty',
      'property:Subcategory',
      'property:Size',
      'property:Thickness',
      'property:Standard',
      'property:Material',
    ])
  })

  it('leaves every unknown property column off, even when the column exists', () => {
    const columns = buildCadBomColumns(parseCadBom(attributes))
    expect(columns.map((entry) => entry.id)).toContain('property:ProfileLength')
    expect(defaultVisibleColumnIds(columns)).not.toContain(
      'property:ProfileLength',
    )
  })
})

describe('formatCadBomCellValue', () => {
  it('drops trailing zeros from a plain decimal', () => {
    expect(formatCadBomCellValue('2.000000')).toBe('2')
    expect(formatCadBomCellValue('88.900000')).toBe('88.9')
    expect(formatCadBomCellValue('114.300000')).toBe('114.3')
    expect(formatCadBomCellValue('86')).toBe('86')
    expect(formatCadBomCellValue('1000.00')).toBe('1000')
    expect(formatCadBomCellValue('-12.500')).toBe('-12.5')
    expect(formatCadBomCellValue('0.000')).toBe('0')
  })

  it('leaves every non-decimal value verbatim', () => {
    expect(formatCadBomCellValue('DN80')).toBe('DN80')
    expect(formatCadBomCellValue('EN 10253-4')).toBe('EN 10253-4')
    // Ends in a non-zero digit, so nothing is trimmed.
    expect(formatCadBomCellValue('1.4404')).toBe('1.4404')
    expect(formatCadBomCellValue('2,5')).toBe('2,5')
    expect(formatCadBomCellValue(' 86 ')).toBe(' 86 ')
  })

  it('formats numeric values as well as numeric strings', () => {
    expect(formatCadBomCellValue(2)).toBe('2')
    expect(formatCadBomCellValue(88.9)).toBe('88.9')
    expect(formatCadBomCellValue(114.3)).toBe('114.3')
  })

  it('renders a missing value as the missing marker', () => {
    expect(formatCadBomCellValue(null)).toBe(MISSING_CELL)
    expect(formatCadBomCellValue(undefined)).toBe(MISSING_CELL)
    expect(formatCadBomCellValue('')).toBe(MISSING_CELL)
    expect(formatCadBomCellValue('   ')).toBe(MISSING_CELL)
  })
})

describe('cadBomCellText', () => {
  it('formats a plain decimal for display while the row keeps the connector text', () => {
    const rows = parseCadBom(attributes)
    const profileLength = column(rows, 'property:ProfileLength')
    expect(cadBomCellText(rowAt(rows, 1), profileLength)).toBe('1000')
    // Display formatting never touches the parsed value.
    expect(rowAt(rows, 1).properties.ProfileLength).toBe('1000.00')
  })

  it('renders strings verbatim and missing values as the missing marker', () => {
    const rows = parseCadBom(attributes)
    expect(
      cadBomCellText(rowAt(rows, 1), column(rows, 'property:Standard')),
    ).toBe('EN 10253-4')
    expect(
      cadBomCellText(rowAt(rows, 0), column(rows, 'property:ProfileLength')),
    ).toBe(MISSING_CELL)
    expect(
      isCadBomCellMissing(
        rowAt(rows, 0),
        column(rows, 'property:ProfileLength'),
      ),
    ).toBe(true)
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

describe('compareCadBomLines', () => {
  it('orders numeric lines numerically and leaves the input order untouched', () => {
    const rows = parseCadBom(attributes)
    expect([...rows].sort(compareCadBomLines).map((row) => row.line)).toEqual([
      '1',
      '2',
      '10',
    ])
    // The parsed rows keep the connector's wire order.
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
})

describe('matchedBomItemsByRowKey', () => {
  function structure(): CadFileStructure {
    return {
      schemaVersion: 2,
      cadSystem: 'BricsCAD V27.1',
      generator: 'cascadia-bricscad-connector/1.5.76',
      rows: [
        {
          rowKey: 'r1',
          parentRowKey: null,
          class: 'external',
          name: '10271',
          label: '10271',
          quantity: 1,
          occurrencePaths: [['499']],
          itemNumber: '10271',
        },
        {
          rowKey: 'r2',
          parentRowKey: null,
          class: 'local',
          name: 'Solid3D_1',
          label: 'Solid3D_1',
          quantity: 1,
          occurrencePaths: [['8A5']],
          properties: { Type: 'Solid' },
        },
        {
          rowKey: 'r3',
          parentRowKey: null,
          class: 'library',
          name: 'EN 1092-1',
          label: 'Flange',
          quantity: 2,
          occurrencePaths: [['3B1D']],
          itemNumber: '10273',
        },
      ],
      references: [],
    }
  }

  function bomNode(itemNumber: string): BOMTreeNode {
    return {
      itemId: `item-${itemNumber}`,
      masterId: `master-${itemNumber}`,
      itemNumber,
      name: `Part ${itemNumber}`,
      itemType: 'Part',
      revision: 'A',
      state: 'Draft',
    }
  }

  it('maps the resolved local/library row by rowKey, excluding external rows', () => {
    const matched = matchedBomItemsByRowKey(structure(), [
      bomNode('10271'),
      bomNode('10273'),
    ])

    // The library row (r3, itemNumber 10273) resolves to a BOM child; the
    // local row (r2) has no itemNumber and the external row (r1) is a PDM
    // edge, so neither is matched.
    expect(matched.size).toBe(1)
    expect(matched.get('r3')).toMatchObject({
      itemId: 'item-10273',
      itemNumber: '10273',
      itemType: 'Part',
    })
    expect(matched.get('r2')).toBeUndefined()
    expect(matched.get('r1')).toBeUndefined()
  })

  it('resolves a row to a nested BOM child, not only a top-level node', () => {
    // The BOM tree is nested (root -> child); the library row's itemNumber
    // names the child. A flat-only candidate set would miss it and leave the
    // row unmatched (the regression behind the right-click View gap).
    const root = bomNode('10271')
    root.children = [bomNode('10273')]

    const matched = matchedBomItemsByRowKey(structure(), [root])

    expect(matched.get('r3')).toMatchObject({
      itemId: 'item-10273',
      itemNumber: '10273',
      itemType: 'Part',
    })
  })

  it('returns an empty map for a snapshot with no local/library rows', () => {
    const snapshot = structure()
    snapshot.rows = snapshot.rows.filter((row) => row.class === 'external')
    expect(matchedBomItemsByRowKey(snapshot, [bomNode('10271')]).size).toBe(0)
  })
})
