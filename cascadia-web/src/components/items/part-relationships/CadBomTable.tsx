// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { Columns3 } from 'lucide-react'
import { useMemo, useState } from 'react'
import {
  buildCadBomColumns,
  cadBomCellText,
  cadBomColumnValue,
  compareCadBomLines,
  defaultVisibleColumnIds,
  isCadBomCellMissing,
} from './cadBom'
import type { CadBomColumn, CadBomRow } from './cadBom'
import type { ReactNode } from 'react'
import type { DataGridColumn } from '@/components/ui/DataGrid'
import {
  Badge,
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  DataGrid,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui'

/**
 * The local CAD parts of an assembly, in the mainline `DataGrid`.
 *
 * These rows come from the connector's `CAD_BOM` item attribute, not from
 * relationship edges: they are local parts that are not (or not yet) Cascadia
 * items, so there is no tree and nothing to expand. The table is deliberately
 * thin — Name, Type, Qty and the connector's common mechanical properties —
 * and any other `Properties` key is one checkbox away in the Columns menu.
 *
 * `DataGrid` has no column-visibility API, so the visible set is this
 * component's state and DataGrid receives the already-filtered `columns`
 * array. Sorting is DataGrid's (TanStack); the order it starts from is `Line`
 * order, which is the connector's own. The state is per-mount and
 * deliberately not persisted.
 */
export function CadBomTable({
  rows,
  renderContextMenu,
}: {
  rows: Array<CadBomRow>
  /** Optional right-click menu for a row (e.g. the matched BOM item's View). */
  renderContextMenu?: (row: CadBomRow) => ReactNode
}) {
  const columns = useMemo(() => buildCadBomColumns(rows), [rows])
  const [visibleColumnIds, setVisibleColumnIds] = useState<Set<string>>(
    () => new Set(defaultVisibleColumnIds(columns)),
  )

  // Name is not hideable, so it survives an empty visible set; every other
  // column is shown only while its id is in the set.
  const visibleColumns = useMemo(
    () =>
      columns.filter(
        (column) => !column.hideable || visibleColumnIds.has(column.id),
      ),
    [columns, visibleColumnIds],
  )

  // DataGrid receives the rows in Line order; its own sorting state takes
  // over from there.
  const orderedRows = useMemo(() => [...rows].sort(compareCadBomLines), [rows])

  const gridColumns = useMemo<Array<DataGridColumn<CadBomRow>>>(
    () =>
      visibleColumns.map((column) => ({
        id: column.id,
        header: column.label,
        accessorFn: (row) => cadBomColumnValue(row, column),
        meta: { width: column.width, align: column.align },
        cell: ({ row }) => renderCell(row.original, column, renderContextMenu),
      })),
    [visibleColumns],
  )

  const toggleColumn = (columnId: string) => {
    const column = columns.find((entry) => entry.id === columnId)
    // Name is the row identity; the menu disables it, and this guard makes
    // sure a stray event cannot hide it either.
    if (!column?.hideable) return
    setVisibleColumnIds((previous) => {
      const next = new Set(previous)
      if (next.has(columnId)) {
        next.delete(columnId)
      } else {
        next.add(columnId)
      }
      return next
    })
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-end">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs font-medium text-fg-muted"
            >
              <Columns3 className="mr-1 h-3.5 w-3.5" />
              Columns
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuLabel className="text-xs font-normal text-fg-muted">
              Show columns
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {columns.map((column) => (
              <DropdownMenuCheckboxItem
                key={column.id}
                checked={!column.hideable || visibleColumnIds.has(column.id)}
                disabled={!column.hideable}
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
      <DataGrid<CadBomRow>
        data={orderedRows}
        columns={gridColumns}
        getRowId={(row) => String(row.line ?? '')}
        enablePagination={false}
        enableGlobalFilter={false}
        enableFiltering={false}
        enableExport={false}
      />
    </div>
  )
}

/** One cell, rendered in the same tokens as the BOM tree's cells. */
function renderCell(
  row: CadBomRow,
  column: CadBomColumn,
  renderContextMenu?: (row: CadBomRow) => ReactNode,
): ReactNode {
  const text = cadBomCellText(row, column)
  const missing = isCadBomCellMissing(row, column)

  if (column.kind === 'name') {
    const content = <span className="font-medium text-fg">{text}</span>
    const contextMenu = renderContextMenu?.(row)
    if (!contextMenu) return content
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>{content}</ContextMenuTrigger>
        <ContextMenuContent className="w-40">{contextMenu}</ContextMenuContent>
      </ContextMenu>
    )
  }
  if (column.kind === 'type') {
    if (missing) return <span className="text-xs text-fg-subtle">{text}</span>
    return (
      <Badge variant="outline" className="text-xs">
        {text}
      </Badge>
    )
  }
  if (column.kind === 'qty') {
    return <span className="text-xs text-fg-muted">{text}</span>
  }
  return (
    <span
      className="text-xs text-fg-secondary"
      title={missing ? undefined : text}
    >
      {text}
    </span>
  )
}
