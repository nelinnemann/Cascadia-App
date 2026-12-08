// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import type { CadModelNode } from '@cascadia/commons/vault/cad-nodes'
import { bomRowLabel, isBomRowPart, isPlmPart } from './cad-node-part'

/**
 * The part tree the viewer's structure panel renders, built from the nodes'
 * instance paths and ordered so the parts a reader can act on come first.
 *
 * Three things happen after the hierarchy is derived from `CadModelNode.path`:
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
 * 3. **Uniform anonymous chains are merged.** A native DWG's pointer tree
 *    carries converter names (`*U32`, `Solid3D#2455`, block names) above the
 *    parts the drawing's own BOM names. When every leaf below such a run of
 *    single-child grouping rows is the same part, the run is one row labelled
 *    with that part (`ISO 657-SQ PIPE`) instead of two or more anonymous
 *    layers the reader cannot act on. The occurrences stay as its children,
 *    and a mixed subtree keeps its hierarchy: only a subtree whose leaves all
 *    resolve to one identity is touched.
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
  /**
   * Converter path this row replaced, when it is a merged chain
   * (`*U32 / Solid3D#2455`). Shown as the row's title, so the technical
   * address the drawing used is still one hover away.
   */
  technicalPath?: string
  /** True when this grouping row stands in for a uniform anonymous chain. */
  merged?: boolean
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

/**
 * The single identity a group of leaves must share to be merged into one row.
 *
 * A virtual part is the snapshot row it came from - the row key where the
 * connector wrote one, its number and name otherwise. A PLM part is the item
 * behind it: the item id (or master id) keeps two revisions of a part apart,
 * and number plus name is only the fallback for a candidate that carries
 * neither.
 */
export function partIdentity(node: CadModelNode): string | null {
  const part = node.part
  if (part === null) return null
  if (isBomRowPart(part)) {
    // A row key is the row's own identity. Snapshots old enough to lack one are
    // keyed by their number and the derived label, so two rows that display
    // differently are never folded together.
    return `bom:${part.rowKey ?? `${part.number}\u0000${bomRowLabel(part)}`}`
  }
  if (part.itemId.length > 0) return `plm:${part.itemId}`
  if (part.masterId.length > 0) return `plm:${part.masterId}`
  return `plm:${part.itemNumber}\u0000${part.name ?? ''}`
}

/**
 * The label a merged row takes: the part's name, as the drawing names it.
 *
 * A virtual part's is its derived designation (`SHS80x80x4-L3500`, or the PDM
 * item name of a library row); a PLM part keeps number + name.
 */
export function partLabel(part: NonNullable<CadModelNode['part']>): string {
  if (isBomRowPart(part)) return bomRowLabel(part)
  const name = part.name ?? ''
  return name.length > 0 ? `${part.itemNumber} ${name}` : part.itemNumber
}

/**
 * Every selectable leaf key in a row's subtree, in render order.
 *
 * This is what a grouping row selects: clicking "ISO 657-SQ PIPE" highlights
 * all six occurrences, and clicking "Local solids (85)" highlights the local
 * solids it wraps.
 */
export function descendantNodeKeys(item: PartTreeItem): Array<string> {
  const keys: Array<string> = []
  const visit = (row: PartTreeItem): void => {
    if (row.node !== null) keys.push(row.node.nodeKey)
    for (const child of row.children) visit(child)
  }
  visit(item)
  return keys
}

/** Components first, local rows last. Stable: the incoming order is tiebreak. */
function rank(item: PartTreeItem): number {
  return item.resolvedCount > 0 ? 0 : 1
}

/** The part every leaf in a row's subtree resolved to, or null when mixed. */
function uniformPartOf(item: PartTreeItem): {
  identity: string
  part: NonNullable<CadModelNode['part']>
} | null {
  let identity: string | null = null
  let part: NonNullable<CadModelNode['part']> | null = null
  let leaves = 0
  let uniform = true
  const visit = (row: PartTreeItem): void => {
    if (!uniform) return
    if (row.node !== null) {
      const leafIdentity = partIdentity(row.node)
      const leafPart = row.node.part
      if (leafIdentity === null || leafPart === null) {
        uniform = false
        return
      }
      if (identity === null) {
        identity = leafIdentity
        part = leafPart
      } else if (identity !== leafIdentity) {
        uniform = false
        return
      }
      leaves += 1
      return
    }
    for (const child of row.children) visit(child)
  }
  visit(item)
  if (!uniform || leaves === 0 || identity === null || part === null)
    return null
  return { identity, part }
}

/**
 * The run of single-child anonymous grouping rows starting at `item`.
 *
 * The chain ends at the row whose children are leaves (or at a row with more
 * than one child); a merge uses only chains of at least two rows, because a
 * chain of one is already a single grouping layer and relabelling it would
 * rename the XREF/root rows that carry the reader's own assembly identity.
 */
function anonymousChainOf(item: PartTreeItem): Array<PartTreeItem> {
  const chain: Array<PartTreeItem> = [item]
  let current = item
  for (;;) {
    if (current.children.length !== 1) break
    const only = current.children[0]
    if (!only || only.node !== null || only.synthetic === true) break
    chain.push(only)
    current = only
  }
  return chain
}

/**
 * Merge every uniform run of anonymous grouping rows into one named row.
 *
 * Runs are found depth-first, so a chain nested under an XREF group collapses
 * the same way a top-level one does. The merged row keeps the outermost row's
 * id (expansion state survives), the leaves keep their ids and node keys
 * (picking survives), and the row's `technicalPath` records the converter
 * names it replaced.
 */
function mergeUniformChains(
  roots: Array<PartTreeItem>,
  byId: Map<string, PartTreeItem>,
): void {
  const visit = (item: PartTreeItem): void => {
    if (item.node === null && item.synthetic !== true) {
      const uniform = uniformPartOf(item)
      if (uniform !== null) {
        const chain = anonymousChainOf(item)
        const innermost = chain[chain.length - 1]
        const leaves = innermost?.children ?? []
        // Only a chain of two or more anonymous rows is worth collapsing, and
        // it must end on the occurrences themselves - the rows a reader still
        // needs to reach. Anything else keeps the converter's hierarchy.
        if (
          chain.length >= 2 &&
          leaves.length > 0 &&
          leaves.every((child) => child.node !== null)
        ) {
          const technicalPath = chain.map((row) => row.label).join(' / ')
          const label = partLabel(uniform.part)
          for (const inner of chain.slice(1)) byId.delete(inner.id)
          for (const leaf of leaves) {
            leaf.parentId = item.id
            leaf.depth = item.depth + 1
          }
          item.label = label
          item.technicalPath = technicalPath
          item.merged = true
          item.children = leaves
          // Search keeps finding the row by both identities: the part it now
          // shows and the converter path it used to show.
          item.matchText = [
            label,
            technicalPath,
            isBomRowPart(uniform.part)
              ? `${bomRowLabel(uniform.part)} ${uniform.part.number} ${
                  uniform.part.quantity ?? ''
                } ${uniform.part.class ?? ''}`
              : (uniform.part.name ?? ''),
            isBomRowPart(uniform.part)
              ? `${uniform.part.number} ${uniform.part.quantity ?? ''}`
              : uniform.part.itemNumber,
            ...leaves.map((leaf) => leaf.matchText),
          ]
            .join(' ')
            .toLowerCase()
          return
        }
      }
    }
    for (const child of item.children) visit(child)
  }
  for (const root of roots) visit(root)
}

/**
 * Build the tree, bucket the local solids, rank every level, then merge the
 * uniform anonymous chains.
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
        isBomRowPart(node.part) ? bomRowLabel(node.part) : null,
        isBomRowPart(node.part) ? node.part.number : null,
        isBomRowPart(node.part) ? node.part.quantity : null,
        isBomRowPart(node.part) ? node.part.class : null,
        isBomRowPart(node.part) ? node.part.itemNumber : null,
        isBomRowPart(node.part) ? node.part.itemName : null,
        // The raw row name stays searchable: a reader who knows the CAD's
        // generic line name (`ISO 657-SQ PIPE`) must still find the row whose
        // label is now its designation (`SHS80x80x4-L3500`).
        isBomRowPart(node.part) ? node.bomRow?.name : null,
        node.part?.name,
        isBomRowPart(node.part) && node.part.properties
          ? Object.values(node.part.properties).join(' ')
          : null,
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

  // ---- Collapse uniform anonymous chains ---------------------------------
  // Counts and ranks are final by now and a merge keeps both: it only moves
  // leaves up under the outermost row they already belonged to.
  mergeUniformChains(roots, byId)

  return { roots, byId, byKey }
}
