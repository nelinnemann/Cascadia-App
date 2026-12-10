// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import {
  formatOptionText,
  formatPartDesignation,
} from '@cascadia/commons/types/variants'
import type { BOMTreeNode } from './types'
import { downloadDatedCsv } from '@/utils/download'

/** The local CAD BOM row shape from `items/part-relationships/cadBom`. */
interface CadBomCsvRow {
  cadName: string | null
  type: string | null
  quantity: string | null
  properties: Record<string, unknown>
}

interface ExportOptions {
  filename?: string
  includeChangeOrderFields?: boolean
  /**
   * CAD-only rows from the item's CAD_BOM attribute. When supplied, they are
   * appended below the linked BOM rows with Source=CAD-only, and the union of
   * their property keys becomes extra columns. The linked rows keep their
   * existing column positions and get blank cells in those columns.
   */
  cadBomRows?: Array<CadBomCsvRow>
}

interface FlattenedNode {
  level: number
  itemNumber: string
  name: string
  revision: string
  state: string
  itemType: string
  quantity?: number
  findNumber?: number
  referenceDesignator?: string
  option?: string
  targetMakeCode?: string
  designation: string
  designCode?: string
  isExternal?: boolean
  changeAction?: string | null
  isInEco?: boolean
}

/**
 * Recursively flattens a BOM tree into a flat array with level indicators
 */
function flattenBomTree(
  nodes: Array<BOMTreeNode>,
  level: number = 0,
): Array<FlattenedNode> {
  const result: Array<FlattenedNode> = []

  for (const node of nodes) {
    result.push({
      level,
      itemNumber: node.itemNumber,
      name: node.name ?? '',
      revision: node.revision,
      state: node.state,
      itemType: node.itemType,
      quantity: node.quantity,
      findNumber: node.findNumber,
      referenceDesignator: node.referenceDesignator ?? undefined,
      option: formatOptionText(node.option) || undefined,
      targetMakeCode: node.targetMakeCode ?? undefined,
      designation: formatPartDesignation({
        itemNumber: node.itemNumber,
        revision: node.revision,
        makeCode: node.targetMakeCode,
      }),
      designCode: node.designCode,
      isExternal: node.isExternal,
      changeAction: node.changeAction,
      isInEco: node.isInEco,
    })

    if (node.children && node.children.length > 0) {
      result.push(...flattenBomTree(node.children, level + 1))
    }
  }

  return result
}

/**
 * Escapes a value for CSV format
 */
function escapeCSV(value: unknown): string {
  if (value === null || value === undefined) {
    return ''
  }
  const strValue = String(value)
  if (
    strValue.includes(',') ||
    strValue.includes('"') ||
    strValue.includes('\n')
  ) {
    return `"${strValue.replace(/"/g, '""')}"`
  }
  return strValue
}

/**
 * Exports a BOM tree to CSV and triggers download
 */
export function exportBomTreeToCsv(
  nodes: Array<BOMTreeNode>,
  options: ExportOptions = {},
): void {
  const {
    filename = 'bom-structure',
    includeChangeOrderFields: includeChangeOrderFields = false,
    cadBomRows = [],
  } = options

  const flattened = flattenBomTree(nodes)
  const includeCad = cadBomRows.length > 0
  const cadPropertyColumns = includeCad
    ? Array.from(
        new Set(cadBomRows.flatMap((row) => Object.keys(row.properties ?? {}))),
      )
        .filter((key) => !['Name', 'Type', 'Qty', 'Quantity'].includes(key))
        .sort((left, right) => left.localeCompare(right))
    : []

  // Build headers
  const headers = [
    'Level',
    'Item Number',
    'Designation',
    'Name',
    'Revision',
    'State',
    'Type',
    'Quantity',
    'Find Number',
    'Reference Designator',
    'Option',
    'Target Execution',
    'Design',
    'External',
  ]

  if (includeChangeOrderFields) {
    headers.push('In ECO', 'Change Action')
  }
  if (includeCad) {
    headers.push('Source', ...cadPropertyColumns)
  }

  const cadProperties = (row: CadBomCsvRow): Array<string> =>
    cadPropertyColumns.map((key) => {
      const value = row.properties?.[key]
      return value == null ? '' : String(value)
    })

  // Build rows. Linked parts stay in their existing columns; CAD-only rows are
  // marked in Source and carry their CAD-authored properties in the appended
  // columns. Their CadName is the Designation/Name because they have no item
  // number or PDM revision.
  const rows: Array<Array<unknown>> = flattened.map((node) => {
    const row: Array<unknown> = [
      node.level,
      node.itemNumber,
      node.designation,
      node.name,
      node.revision,
      node.state,
      node.itemType,
      node.quantity ?? '',
      node.findNumber ?? '',
      node.referenceDesignator ?? '',
      node.option ?? '',
      node.targetMakeCode ?? '',
      node.designCode ?? '',
      node.isExternal ? 'Yes' : '',
    ]

    if (includeChangeOrderFields) {
      row.push(node.isInEco ? 'Yes' : '', node.changeAction ?? '')
    }
    if (includeCad) {
      row.push('BOM', ...cadPropertyColumns.map(() => ''))
    }
    return row
  })

  if (includeCad) {
    for (const cadRow of cadBomRows) {
      const row: Array<unknown> = [
        0,
        '',
        cadRow.cadName,
        cadRow.cadName,
        '',
        '',
        cadRow.type ?? '',
        cadRow.quantity ?? '',
        '',
        '',
        '',
        '',
        '',
        '',
      ]
      if (includeChangeOrderFields) {
        row.push('', '')
      }
      row.push('CAD-only', ...cadProperties(cadRow))
      rows.push(row)
    }
  }

  // Combine headers and rows
  const csvContent = [
    headers.join(','),
    ...rows.map((row) => row.map(escapeCSV).join(',')),
  ].join('\n')

  downloadDatedCsv(csvContent, filename)
}
/**
 * Exports a flat list of affected items to CSV (for ECO table view)
 */
export function exportAffectedItemsToCsv(
  items: Array<{
    itemNumber?: string | null
    name?: string | null
    itemType?: string | null
    designCode?: string | null
    changeAction?: string | null
    currentRevision?: string | null
    currentState?: string | null
    targetRevision?: string | null
    targetState?: string | null
  }>,
  filename: string = 'affected-items',
): void {
  const headers = [
    'Item Number',
    'Name',
    'Type',
    'Design',
    'Change Action',
    'Current Revision',
    'Current State',
    'Target Revision',
    'Target State',
  ]

  const rows = items.map((item) => [
    escapeCSV(item.itemNumber ?? ''),
    escapeCSV(item.name ?? ''),
    escapeCSV(item.itemType ?? ''),
    escapeCSV(item.designCode ?? ''),
    escapeCSV(item.changeAction ?? ''),
    escapeCSV(item.currentRevision ?? ''),
    escapeCSV(item.currentState ?? ''),
    escapeCSV(item.targetRevision ?? ''),
    escapeCSV(item.targetState ?? ''),
  ])

  const csvContent = [
    headers.join(','),
    ...rows.map((row) => row.join(',')),
  ].join('\n')

  downloadDatedCsv(csvContent, filename)
}
