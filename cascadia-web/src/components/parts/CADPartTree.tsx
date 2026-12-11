// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Eye,
  EyeOff,
  Link2,
  Search,
  X,
} from 'lucide-react'
import { bomRowLabel, isBomRowPart } from './cad-node-part'
import { buildPartTree, descendantNodeKeys } from './part-tree-order'
import type { CadModelNode } from '@cascadia/commons/vault/cad-nodes'
import type { CADSelectionState } from './useCADSelectionState'
import type { PartTreeItem } from './part-tree-order'
import { Button } from '@/components/ui'

/**
 * The part structure of the assembly currently on the canvas, as a navigable
 * tree over the viewport.
 *
 * The data is the same `CADSelectionState` the canvas already picks against:
 * one `CadModelNode` per selectable part, with its instance path
 * (assembly-root → leaf). The tree is therefore built client-side from paths —
 * no extra query — and a leaf row is a node, addressed by its glTF `nodeKey`,
 * which is exactly what `selection.select` and the canvas highlight use.
 *
 * Rows above the leaves are grouping rows. A grouping row selects every part
 * below it - clicking "ISO 657-SQ PIPE" highlights all six occurrences, and an
 * XREF group selects its whole subtree - while its chevron only expands and
 * collapses it. Selection can arrive from the canvas too, so the panel expands
 * the selected leaf's ancestors and scrolls it into view.
 *
 * The tree starts fully collapsed: a native DWG's structure runs to hundreds of
 * rows, and the deterministic first level (assemblies/XREFs, then each node's
 * "Local parts" leaf) is the overview worth opening on.
 */
/** What the tree can do to the model's per-part visibility. */
export interface CADPartTreeVisibility {
  hiddenNodeKeys: Array<string>
  soloNodeKey: string | null
  onHide: (nodeKey: string) => void
  /** Hide a whole group selection in one update; falls back to `onHide`. */
  onHideMany?: (nodeKeys: Array<string>) => void
  onShowOnly: (nodeKey: string) => void
  onShowAll: () => void
}

export function CADPartTree({
  selection,
  visibility,
  onClose,
}: {
  selection: CADSelectionState
  visibility: CADPartTreeVisibility
  onClose: () => void
}) {
  const nodes = selection.nodes
  const hasItemCandidates = selection.candidates.length > 0
  const tree = useMemo(
    () =>
      buildPartTree(nodes, {
        hasItemCandidates,
        candidates: selection.candidates,
      }),
    [nodes, hasItemCandidates, selection.candidates],
  )
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const rowRefs = useRef(new Map<string, HTMLDivElement>())

  const hiddenKeys = useMemo(
    () => new Set(visibility.hiddenNodeKeys),
    [visibility.hiddenNodeKeys],
  )
  const hasHiddenOrSolo =
    visibility.hiddenNodeKeys.length > 0 || visibility.soloNodeKey !== null

  const normalizedQuery = query.trim().toLowerCase()

  // While filtering, a row is visible when it matches or has a matching
  // descendant; ancestors of a match are what keep the tree readable.
  const filteredIds = useMemo(() => {
    if (normalizedQuery === '') return null
    const visible = new Set<string>()
    for (const [id, item] of tree.byId) {
      if (item.matchText.includes(normalizedQuery)) visible.add(id)
    }
    // Add every ancestor of a visible row.
    for (const id of [...visible]) {
      let item = tree.byId.get(id)
      while (item?.parentId) {
        visible.add(item.parentId)
        item = tree.byId.get(item.parentId)
      }
    }
    return visible
  }, [normalizedQuery, tree])

  const rows = useMemo(() => {
    const out: Array<PartTreeItem> = []
    const visitFiltered = (item: PartTreeItem): void => {
      out.push(item)
      for (const child of item.children) {
        if (filteredIds?.has(child.id)) visitFiltered(child)
      }
    }
    const visitExpanded = (item: PartTreeItem): void => {
      out.push(item)
      if (!expanded.has(item.id)) return
      for (const child of item.children) visitExpanded(child)
    }
    if (filteredIds) {
      for (const root of tree.roots)
        if (filteredIds.has(root.id)) visitFiltered(root)
    } else {
      for (const root of tree.roots) visitExpanded(root)
    }
    return out
  }, [expanded, filteredIds, tree])

  // Canvas (or link) selection → open its ancestors and reveal the row.
  const selectedNodeKey = selection.selectedNodeKey
  useEffect(() => {
    if (!selectedNodeKey) return
    const item = tree.byKey.get(selectedNodeKey)
    if (!item) return
    setExpanded((previous) => {
      let changed = false
      const next = new Set(previous)
      let current = item.parentId
      while (current !== null) {
        if (!next.has(current)) {
          next.add(current)
          changed = true
        }
        current = tree.byId.get(current)?.parentId ?? null
      }
      return changed ? next : previous
    })
    const frame = window.requestAnimationFrame(() => {
      rowRefs.current.get(item.id)?.scrollIntoView({ block: 'nearest' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [selectedNodeKey, tree, filteredIds])

  const toggleExpanded = (id: string): void => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const expandAll = (): void => {
    setExpanded(new Set(tree.byId.keys()))
  }

  const collapseAll = (): void => {
    // Fully collapsed: the deterministic first level of roots is the overview.
    setExpanded(new Set())
  }

  const partCount = nodes.length
  const selectedNode = selection.selectedNode
  const selectedGroup = selection.selectedGroup

  // A grouping row's click selects its whole subtree; its chevron alone
  // expands it. Keeping the two on separate targets is what lets a reader
  // highlight all six occurrences without opening the row first.
  const selectGroup = (item: PartTreeItem): void => {
    const keys = descendantNodeKeys(item)
    if (keys.length > 0) {
      selection.selectNodes(keys, {
        id: item.id,
        label: item.label,
        ...(item.candidate ? { candidate: item.candidate } : {}),
      })
    }
  }

  return (
    <aside
      className="absolute right-3 top-3 bottom-3 z-20 flex w-[320px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-lg border border-slate-200 bg-white/95 text-slate-900 shadow-lg backdrop-blur-sm dark:border-slate-700 dark:bg-slate-900/95 dark:text-slate-100"
      aria-label="Part structure"
      data-testid="cad-part-tree"
    >
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-700">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Part structure
            </h3>
            {tree.byKey.size > 0 && (
              <span className="text-[11px] text-slate-400 dark:text-slate-500">
                {tree.byKey.size}
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
            {partCount > 0
              ? `${partCount} selectable ${partCount === 1 ? 'part' : 'parts'}`
              : 'No part structure in this model'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close part tree"
          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {nodes.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-4 text-center">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            No part structure in this model
          </p>
        </div>
      ) : (
        <>
          <div className="shrink-0 space-y-1.5 border-b border-slate-200 px-3 py-2 dark:border-slate-700">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Filter by name, number or path…"
                aria-label="Filter parts"
                data-testid="cad-part-tree-filter"
                className="h-7 w-full rounded border border-slate-300 bg-white pl-7 pr-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-cyan-500 focus:outline-none dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {filteredIds
                  ? `${filteredIds.size} matching rows`
                  : tree.roots.length === 0
                    ? 'No assemblies'
                    : `${tree.roots.length} ${tree.roots.length === 1 ? 'assembly' : 'assemblies'}`}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 px-1.5 text-[11px]"
                  onClick={expandAll}
                  title="Expand all"
                >
                  <ChevronsUpDown className="h-3 w-3" />
                  Expand
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 px-1.5 text-[11px]"
                  onClick={collapseAll}
                  title="Collapse all"
                >
                  <ChevronsDownUp className="h-3 w-3" />
                  Collapse
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 px-1.5 text-[11px]"
                  onClick={visibility.onShowAll}
                  disabled={!hasHiddenOrSolo}
                  title="Show all parts"
                  data-testid="cad-part-tree-show-all"
                >
                  <Eye className="h-3 w-3" />
                  Show all
                </Button>
              </div>
            </div>
          </div>

          {selectedNode && (
            <div
              className="flex shrink-0 items-center gap-1 border-b border-slate-200 px-2 py-1.5 text-[11px] dark:border-slate-700"
              data-testid="cad-part-tree-selected-actions"
            >
              <span
                className="min-w-0 flex-1 truncate text-slate-500 dark:text-slate-400"
                title={selectedNode.name}
              >
                {selectedNode.name}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 gap-1 px-1.5 text-[11px]"
                onClick={() => visibility.onShowOnly(selectedNode.nodeKey)}
                title="Show only this part"
                data-testid="cad-part-tree-selected-show-only"
              >
                <Eye className="h-3 w-3" />
                Only
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 gap-1 px-1.5 text-[11px]"
                onClick={() => visibility.onHide(selectedNode.nodeKey)}
                title="Hide this part"
                data-testid="cad-part-tree-selected-hide"
              >
                <EyeOff className="h-3 w-3" />
                Hide
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 gap-1 px-1.5 text-[11px]"
                onClick={visibility.onShowAll}
                disabled={!hasHiddenOrSolo}
                title="Show all parts"
                data-testid="cad-part-tree-selected-show-all"
              >
                <Eye className="h-3 w-3" />
                All
              </Button>
            </div>
          )}

          {!selectedNode && selectedGroup && (
            <div
              className="flex shrink-0 items-center gap-1 border-b border-slate-200 px-2 py-1.5 text-[11px] dark:border-slate-700"
              data-testid="cad-part-tree-group-actions"
            >
              <span
                className="min-w-0 flex-1 truncate text-slate-500 dark:text-slate-400"
                title={selectedGroup.label}
              >
                {selectedGroup.label}{' '}
                <span className="tabular-nums">
                  ({selection.selectedNodeKeys.length})
                </span>
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 gap-1 px-1.5 text-[11px]"
                onClick={visibility.onShowAll}
                disabled={!hasHiddenOrSolo}
                title="Show all parts"
                data-testid="cad-part-tree-group-show-all"
              >
                <Eye className="h-3 w-3" />
                All
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 gap-1 px-1.5 text-[11px]"
                onClick={() => {
                  if (visibility.onHideMany) {
                    visibility.onHideMany(selection.selectedNodeKeys)
                  } else {
                    for (const key of selection.selectedNodeKeys) {
                      visibility.onHide(key)
                    }
                  }
                }}
                title="Hide all parts in this group"
                data-testid="cad-part-tree-group-hide"
              >
                <EyeOff className="h-3 w-3" />
                Hide
              </Button>
              {/* Showing only a group means isolating several subtrees at
                  once, which the viewer's single-solo state cannot express;
                  a single part still gets it from its own action bar. */}
              <Button
                variant="ghost"
                size="sm"
                className="h-6 gap-1 px-1.5 text-[11px]"
                disabled
                title="Show only is available for a single part"
                data-testid="cad-part-tree-group-show-only"
              >
                <Eye className="h-3 w-3" />
                Only
              </Button>
            </div>
          )}

          <div
            className="min-h-0 flex-1 overflow-auto py-1"
            role="tree"
            aria-label="Part structure tree"
            data-testid="cad-part-tree-rows"
          >
            {rows.length === 0 ? (
              <p className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
                No parts match “{query.trim()}”.
              </p>
            ) : (
              rows.map((item) => {
                const node = item.node
                const isSelected =
                  node !== null && node.nodeKey === selectedNodeKey
                const isGroupSelected =
                  node === null && selectedGroup?.id === item.id
                const rowSelected = isSelected || isGroupSelected
                const hiddenRow =
                  node !== null &&
                  (hiddenKeys.has(node.nodeKey) ||
                    (visibility.soloNodeKey !== null &&
                      visibility.soloNodeKey !== node.nodeKey))
                return (
                  <div
                    key={item.id}
                    ref={(element) => {
                      if (element) rowRefs.current.set(item.id, element)
                      else rowRefs.current.delete(item.id)
                    }}
                    onContextMenu={
                      // Let the shared context menu open (it owns Link / Open /
                      // Copy); it reads the selection, so set that first.
                      node
                        ? () => selection.select(node.nodeKey)
                        : () => selectGroup(item)
                    }
                    className={`group flex h-7 items-center pr-1 text-xs ${
                      rowSelected
                        ? 'bg-cyan-600/20 text-slate-900 dark:bg-cyan-500/25 dark:text-white'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800/70'
                    }${hiddenRow ? ' opacity-40' : ''}`}
                    style={{ paddingLeft: `${4 + item.depth * 12}px` }}
                  >
                    {node === null ? (
                      <div className="flex min-w-0 flex-1 items-center gap-1 pr-1">
                        <button
                          type="button"
                          onClick={() => toggleExpanded(item.id)}
                          aria-label={
                            expanded.has(item.id)
                              ? 'Collapse group'
                              : 'Expand group'
                          }
                          aria-expanded={expanded.has(item.id)}
                          title={
                            expanded.has(item.id)
                              ? 'Collapse group'
                              : 'Expand group'
                          }
                          data-testid="cad-part-tree-group-toggle"
                          className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                        >
                          {expanded.has(item.id) ? (
                            <ChevronDown className="h-3 w-3 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3 w-3 shrink-0" />
                          )}
                        </button>
                        <button
                          type="button"
                          role="treeitem"
                          aria-level={item.depth + 1}
                          aria-expanded={expanded.has(item.id)}
                          aria-selected={isGroupSelected}
                          onClick={() => selectGroup(item)}
                          className="flex min-w-0 flex-1 items-center gap-1 text-left text-[12px] font-medium text-slate-600 dark:text-slate-300"
                          title={
                            item.technicalPath !== undefined
                              ? `${item.technicalPath} — merged to ${item.label}`
                              : item.label
                          }
                          aria-description={
                            item.technicalPath !== undefined
                              ? `CAD path ${item.technicalPath}`
                              : undefined
                          }
                          data-testid="cad-part-tree-assembly"
                        >
                          <span className="truncate">{item.label}</span>
                          {!item.synthetic && (
                            <span className="ml-auto shrink-0 text-[10px] font-normal text-slate-400 dark:text-slate-500">
                              {item.partCount}
                            </span>
                          )}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        role="treeitem"
                        aria-level={item.depth + 1}
                        aria-selected={isSelected}
                        onClick={() => selection.select(node.nodeKey)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        title={[
                          ...(node.path.length ? node.path : []),
                          node.name,
                        ].join(' / ')}
                        data-testid="cad-part-tree-row"
                        data-node-key={node.nodeKey}
                      >
                        <span className="w-3 shrink-0" />
                        {isBomRowPart(node.part) ? (
                          <>
                            <span
                              className="truncate font-medium"
                              title={
                                node.bomRow?.name !== undefined &&
                                node.bomRow.name !== bomRowLabel(node.part)
                                  ? `${bomRowLabel(node.part)} — BOM line ${node.part.number}: ${node.bomRow.name}`
                                  : bomRowLabel(node.part)
                              }
                            >
                              {bomRowLabel(node.part)}
                            </span>
                            {node.part.quantity !== undefined &&
                              node.part.quantity !== '' && (
                                <span className="shrink-0 text-[10px] tabular-nums text-slate-500 dark:text-slate-400">
                                  {'\u00D7'}
                                  {node.part.quantity}
                                </span>
                              )}
                          </>
                        ) : node.part ? (
                          <>
                            <span className="shrink-0 font-medium">
                              {node.part.itemNumber}
                            </span>
                            <span className="truncate text-slate-500 dark:text-slate-400">
                              {node.part.name ?? node.name}
                            </span>
                          </>
                        ) : (
                          <span className="truncate">{node.name}</span>
                        )}
                        <ResolutionBadge node={node} />
                        {hiddenRow && (
                          <EyeOff
                            className="h-3 w-3 shrink-0 text-slate-400"
                            aria-label="Hidden part"
                          />
                        )}
                        {node.polygonCount !== undefined &&
                          node.polygonCount > 0 && (
                            <span className="ml-auto shrink-0 text-[10px] tabular-nums text-slate-400 dark:text-slate-500">
                              {formatPolygons(node.polygonCount)}
                            </span>
                          )}
                      </button>
                    )}
                    {node && (
                      <div className="ml-1 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <button
                          type="button"
                          aria-label="Show only this part"
                          title="Show only this part"
                          data-testid="cad-part-tree-row-show-only"
                          onClick={(event) => {
                            event.stopPropagation()
                            visibility.onShowOnly(node.nodeKey)
                          }}
                          className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                        >
                          <Eye className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label="Hide this part"
                          title="Hide this part"
                          data-testid="cad-part-tree-row-hide"
                          onClick={(event) => {
                            event.stopPropagation()
                            visibility.onHide(node.nodeKey)
                          }}
                          className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                        >
                          <EyeOff className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </>
      )}
    </aside>
  )
}

/** Small badge describing how a node's PLM part was resolved. */
function ResolutionBadge({ node }: { node: CadModelNode }) {
  if (node.resolution === 'bom') {
    return (
      <span
        className="inline-flex shrink-0 items-center rounded bg-cyan-500/15 px-1 text-[10px] font-medium text-cyan-700 dark:text-cyan-300"
        title="Part from the drawing's BOM snapshot row; no PDM item"
        data-testid="cad-part-tree-bom-row"
      >
        BOM
      </span>
    )
  }
  if (node.resolution === 'manual') {
    return (
      <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-500/15 px-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-300">
        <Link2 className="h-2.5 w-2.5" />
        linked
      </span>
    )
  }
  if (node.resolution === 'unmatched') {
    // A native model's nodes carry handle chains: a solid the drawing's own
    // BOM snapshot has no row for is local geometry, not a failed match, so it
    // is listed without an amber flag. Name-matched (STEP/legacy) models keep
    // the marker: there it is the only signal there is.
    if (node.handles && node.handles.length > 0) return null
    return (
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
        title="No matching part"
        aria-label="No matching part"
        data-testid="cad-part-tree-unmatched"
      />
    )
  }
  if (node.resolution === 'excluded') {
    return (
      <span
        className="shrink-0 text-[10px] text-slate-400 dark:text-slate-500"
        title="Not a BOM part"
      >
        not a BOM part
      </span>
    )
  }
  return null
}

/** Polygon counts are only useful at a glance, so they are abbreviated. */
function formatPolygons(count: number): string {
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`
  return `${count}`
}
