// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { ArrowDown, ArrowUp, ChevronsUpDown, Columns3 } from 'lucide-react'
import { useMemo, useState } from 'react'
import {
  buildCadBomColumns,
  cadBomCellText,
  isCadBomCellMissing,
  sortCadBomRows,
} from './cadBom'
import type { CadBomColumn, CadBomRow, CadBomSort } from './cadBom'
import type { ReactNode } from 'react'
import { cn } from '@/utils'
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui'

/**
 * The local CAD parts of an assembly, as a flat table.
 *
 * These rows come from the connector's `CAD_BOM` item attribute, not from
 * relationship edges: they are local parts that are not (or not yet) Cascadia
 * items, so there is no tree and nothing to expand. The table's own state is
 * per-mount — which optional columns are hidden, which column sorts — and is
 * deliberately not persisted.
 *
 * Styling mirrors the BOM tree's grid layout in `BomTreeView` (same header
 * band, row heights and slate tokens) so the XREF tree and this table read as
 * two sections of one table.
 */
export function CadBomTable({ rows }: { rows: Array<CadBomRow> }) {
  const columns = useMemo(() => buildCadBomColumns(rows), [rows])
  const [hiddenColumnIds, setHiddenColumnIds] = useState<Set<string>>(
    () => new Set(),
  )
  const [sort, setSort] = useState<CadBomSort | null>(null)

  const visibleColumns = columns.filter(
    (column) => !column.hideable || !hiddenColumnIds.has(column.id),
  )
  const orderedRows = useMemo(
    () => sortCadBomRows(rows, columns, sort),
    [rows, columns, sort],
  )

  const toggleColumn = (columnId: string) => {
    setHiddenColumnIds((previous) => {
      const next = new Set(previous)
      if (next.has(columnId)) {
        next.delete(columnId)
      } else {
        next.add(columnId)
      }
      return next
    })
  }

  const toggleSort = (columnId: string) => {
    setSort((previous) => {
      if (previous?.id !== columnId) return { id: columnId, direction: 'asc' }
      return {
        id: columnId,
        direction: previous.direction === 'asc' ? 'desc' : 'asc',
      }
    })
  }

  const optionalColumns = columns.filter((column) => column.hideable)

  return (
    <div className="border rounded-lg dark:border-slate-700 overflow-hidden">
      <div className="overflow-x-auto">
        <div role="table" className="min-w-[560px]">
          {/* Header row — same band as the BOM tree's grid header. */}
          <div
            role="row"
            className="flex items-center h-7 bg-slate-50 dark:bg-slate-800 border-b dark:border-slate-700 px-2 text-xs font-medium text-slate-600 dark:text-slate-400"
          >
            {visibleColumns.map((column) => (
              <div
                key={column.id}
                role="columnheader"
                aria-sort={
                  sort?.id === column.id
                    ? sort.direction === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : 'none'
                }
                className={cn(
                  'group relative select-none overflow-hidden',
                  column.width,
                  column.align === 'center' && 'text-center',
                )}
              >
                <button
                  type="button"
                  onClick={() => toggleSort(column.id)}
                  title={`Sort by ${column.label}`}
                  className={cn(
                    'flex items-center gap-1 w-full min-w-0 hover:text-slate-900 dark:hover:text-slate-100',
                    column.align === 'center' && 'justify-center',
                  )}
                >
                  <span className="truncate">{column.label}</span>
                  <SortIcon
                    active={sort?.id === column.id}
                    direction={sort?.direction}
                  />
                </button>
              </div>
            ))}
            {optionalColumns.length > 0 && (
              <div className="ml-auto flex-shrink-0 pl-2">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-1.5 text-xs font-medium"
                    >
                      <Columns3 className="mr-1 h-3.5 w-3.5" />
                      Columns
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    <DropdownMenuLabel className="text-xs font-normal text-slate-500 dark:text-slate-400">
                      Optional columns
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {optionalColumns.map((column) => (
                      <DropdownMenuCheckboxItem
                        key={column.id}
                        checked={!hiddenColumnIds.has(column.id)}
                        // Keep the menu open so several columns can be toggled.
                        onSelect={(event) => event.preventDefault()}
                        onCheckedChange={() => toggleColumn(column.id)}
                      >
                        {column.label}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>

          {/* Flat rows — no expansion, no children, no tree indent. */}
          <div>
            {orderedRows.map((row, index) => (
              <div
                key={`${row.line ?? ''}-${row.cadName ?? ''}-${index}`}
                role="row"
                className="flex items-center h-7 px-2 border-b border-slate-100 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 group text-sm"
              >
                {visibleColumns.map((column) => (
                  <Cell key={column.id} row={row} column={column} />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function SortIcon({
  active,
  direction,
}: {
  active: boolean
  direction?: 'asc' | 'desc'
}) {
  if (!active) {
    return (
      <ChevronsUpDown className="h-3 w-3 flex-shrink-0 text-slate-400 opacity-0 group-hover:opacity-100" />
    )
  }
  return direction === 'asc' ? (
    <ArrowUp className="h-3 w-3 flex-shrink-0 text-slate-500" />
  ) : (
    <ArrowDown className="h-3 w-3 flex-shrink-0 text-slate-500" />
  )
}

/** One cell, rendered with the same tokens as the tree's column cells. */
function Cell({ row, column }: { row: CadBomRow; column: CadBomColumn }) {
  const text = cadBomCellText(row, column)
  const missing = isCadBomCellMissing(row, column)
  let content: ReactNode = (
    <span
      className="truncate text-xs text-slate-600 dark:text-slate-400"
      title={missing ? undefined : text}
    >
      {text}
    </span>
  )
  if (column.kind === 'name' && !missing) {
    content = (
      <span
        className="font-medium text-slate-900 dark:text-white truncate"
        title={text}
      >
        {text}
      </span>
    )
  } else if (column.kind === 'type' && !missing) {
    content = (
      <Badge variant="outline" className="text-xs max-w-full truncate">
        {text}
      </Badge>
    )
  } else if (column.kind === 'qty') {
    content = <span className="text-xs text-slate-500">{text}</span>
  }

  return (
    <div
      role="cell"
      className={cn(
        'overflow-hidden',
        column.width,
        column.align === 'center' && 'flex justify-center',
      )}
    >
      {content}
    </div>
  )
}
