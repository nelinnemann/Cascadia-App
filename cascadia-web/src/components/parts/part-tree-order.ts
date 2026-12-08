// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import type { CadModelNode } from '@cascadia/commons/vault/cad-nodes'
import { isBomRowPart, isPlmPart } from './cad-node-part'

/**
 * The part tree the viewer's structure panel renders, built from the nodes'
 * instance paths and ordered so the parts a reader can act on come first.
 *
 * Two things happen after the hierarchy is derived from `CadModelNode.path`:
 *
 * 1. **Local solids are bucketed.** A native DWG's model is mostly anonymous
 *    leaf geometry (`Solid3D#4B0`): real, selectable, and not a part of
 *    anything. Left in place they bury the five XREF groups that *are* the
 *    structure under dozens of rows, so they are collected into one synthetic
 *    root ("Local solids (85)") that can be collapsed as one bucket.
 * 2. **Rows are ranked.** A row whose subtree resolved to a component is a
 *    component row; everything else is local. Components sort before local
 *    rows at every level, stably, so the converter's own order is the tiebreak
 *    and the tree does not reshuffle between renders.
 *
 * Pure functions and data only: no React, so the rules above are unit-testable
 * without a DOM.
 */

/**
 * A row of the rendered tree: an assembly row (`node === null`) or a leaf part.
 *
 * A leaf's id is its path plus its node key; a grouping row's id is its path.
 * `path`-derived ancestry is what groups siblings, while a leaf identity is the
 * node key: four bolts under one bracket share a path but are four occurrences.
 */
export interface PartTreeItem {
  /** Path-derived identity: strings joined by a separator no CAD name holds. */
  id: string
  depth: number
  label: string
  parentId: string | null
  node: CadModelNode | null
  children: Array<PartTreeItem>
  /** Selectable leaves in this subtree. */
  partCount: number
  /** Resolved components in this subtree; zero means the local bucket. */
  resolvedCount: number
  /** Lowercased text a search compares against. */
  matchText: string
  /** The synthetic "Local solids" bucket, not a path-derived grouping row. */
  synthetic?: boolean
}

export interface PartTree {
  roots: Array<PartTreeItem>
  byId: Map<string, PartTreeItem>
  /** Selected-key → the leaf row it belongs to. */
  byKey: Map<string, PartTreeItem>
}

const ID_SEPARATOR = '\u0001'
/** Sets a leaf's id apart from an assembly row that happens to share its name. */
const LEAF_SEPARATOR = '\u0002'
/** Stable identity of the synthetic local-solids bucket. */
const LOCAL_SOLIDS_ID = `${ID_SEPARATOR}__local_solids__`
/** How the native converter names a leaf solid: `Solid3D#4B0`. */
const LOCAL_SOLID_PREFIX = 'Solid3D#'

/**
 * Whether a node is one of a native DWG's anonymous local solids: geometry the
 * drawing carries that no part resolved it to.
 */
export function isLocalSolid(node: CadModelNode): boolean {
  return (
    node.part === null &&
    (node.resolution === 'unmatched' || node.resolution === 'excluded') &&
    node.name.startsWith(LOCAL_SOLID_PREFIX)
  )
}

/**
 * Whether a node counts as a resolved component for ordering.
 *
 * A real match (`handle`, `manual`, `auto`) is one. A virtual BOM row part is
 * the best identity the drawing itself offers, and counts only when the
 * assembly has no PDM item candidates to resolve against at all - 10271's
 * local parts are that case; in a model with items, an unresolved row is not
 * one of them.
 */
export function isResolvedComponent(
  node: CadModelNode,
  hasItemCandidates: boolean,
): boolean {
  if (node.resolution === 'bom') {
    return isBomRowPart(node.part) && !hasItemCandidates
  }
  return isPlmPart(node.part)
}

/** Components first, local rows last. Stable: the incoming order is tiebreak. */
function rank(item: PartTreeItem): number {
  return item.resolvedCount > 0 ? 0 : 1
}

/**
 * Build the tree, bucket the local solids, then rank every level.
 *
 * `hasItemCandidates` is what tells a virtual BOM row part apart from a local
 * one for ordering; it is the read's candidate list length, not a node field.
 */
export function buildPartTree(
  nodes: Array<CadModelNode>,
  options: { hasItemCandidates: boolean },
): PartTree {
  const { hasItemCandidates } = options
  let roots: Array<PartTreeItem> = []
  const byId = new Map<string, PartTreeItem>()
  const byKey = new Map<string, PartTreeItem>()

  const ensure = (segments: Array<string>): PartTreeItem => {
    const id = segments.join(ID_SEPARATOR)
    const existing = byId.get(id)
    if (existing) return existing
    const parent = segments.length > 1 ? ensure(segments.slice(0, -1)) : null
    const item: PartTreeItem = {
      id,
      depth: segments.length - 1,
      label: segments[segments.length - 1] ?? '',
      parentId: parent?.id ?? null,
      node: null,
      children: [],
      partCount: 0,
      resolvedCount: 0,
      matchText: '',
    }
    byId.set(id, item)
    if (parent) parent.children.push(item)
    else roots.push(item)
    return item
  }

  for (const node of nodes) {
    const leafName = node.name.length > 0 ? node.name : node.nodeKey
    const path = node.path.slice()
    const last = path[path.length - 1]
    if (last === leafName || last === node.nodeKey) path.pop()
    const parent = path.length > 0 ? ensure(path) : null
    const leaf: PartTreeItem = {
      id: `${parent?.id ?? ''}${LEAF_SEPARATOR}${node.nodeKey}`,
      depth: path.length,
      label: leafName,
      parentId: parent?.id ?? null,
      node,
      children: [],
      partCount: 0,
      resolvedCount: 0,
      matchText: [
        leafName,
        node.nodeKey,
        [...path, leafName].join(' '),
        isPlmPart(node.part) ? node.part.itemNumber : null,
        isBomRowPart(node.part) ? node.part.number : null,
        isBomRowPart(node.part) ? node.part.quantity : null,
        node.part?.name,
      ]
        .filter(
          (text): text is string => typeof text === 'string' && text.length > 0,
        )
        .join(' ')
        .toLowerCase(),
    }
    byId.set(leaf.id, leaf)
    byKey.set(node.nodeKey, leaf)
    if (parent) parent.children.push(leaf)
    else roots.push(leaf)
  }

  // ---- Bucket the local solids under one synthetic root -------------------
  const localSolids: Array<PartTreeItem> = []
  const collect = (items: Array<PartTreeItem>): void => {
    for (const item of items) {
      if (item.node !== null) {
        if (isLocalSolid(item.node)) localSolids.push(item)
        continue
      }
      collect(item.children)
    }
  }
  collect(roots)

  if (localSolids.length > 0) {
    const moving = new Set(localSolids)
    const detach = (items: Array<PartTreeItem>): Array<PartTreeItem> => {
      const kept: Array<PartTreeItem> = []
      for (const item of items) {
        if (moving.has(item)) continue
        if (item.node === null) {
          item.children = detach(item.children)
          // An assembly whose only children were local solids is now empty:
          // the solids are one bucket below, not still grouped by a drawing
          // block nobody can act on.
          if (item.children.length === 0) {
            byId.delete(item.id)
            continue
          }
        }
        kept.push(item)
      }
      return kept
    }
    roots = detach(roots)

    for (const leaf of localSolids) {
      leaf.parentId = LOCAL_SOLIDS_ID
      // One level under the bucket: the bucket flattens the old path on
      // purpose, which is why the rows are collected in the first place.
      leaf.depth = 1
    }
    const bucket: PartTreeItem = {
      id: LOCAL_SOLIDS_ID,
      depth: 0,
      label: `Local solids (${localSolids.length})`,
      parentId: null,
      node: null,
      children: localSolids,
      partCount: 0,
      resolvedCount: 0,
      matchText: '',
      synthetic: true,
    }
    byId.set(bucket.id, bucket)
    roots.push(bucket)
  }

  // ---- Counts, then rank every level -------------------------------------
  const finalize = (
    item: PartTreeItem,
  ): { parts: number; resolved: number } => {
    let parts = item.node !== null ? 1 : 0
    let resolved =
      item.node !== null && isResolvedComponent(item.node, hasItemCandidates)
        ? 1
        : 0
    for (const child of item.children) {
      const subtotal = finalize(child)
      parts += subtotal.parts
      resolved += subtotal.resolved
    }
    item.partCount = parts
    item.resolvedCount = resolved
    return { parts, resolved }
  }
  for (const root of roots) finalize(root)

  const order = (items: Array<PartTreeItem>): void => {
    // Stable sort (ES2019+), so equal ranks keep the converter's order.
    items.sort((a, b) => rank(a) - rank(b))
    for (const item of items) order(item.children)
  }
  order(roots)

  return { roots, byId, byKey }
}
