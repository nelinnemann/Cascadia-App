// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { bomRowLabel, isBomRowPart, isPlmPart } from './cad-node-part'
import type {
  CadModelNode,
  CadModelNodeCandidate,
} from '@cascadia/commons/vault/cad-nodes'

/**
 * The part tree the viewer's structure panel renders, built from the nodes'
 * instance paths and ordered so the parts a reader can act on come first.
 *
 * Three things happen after the hierarchy is derived from `CadModelNode.path`:
 *
 * 1. **Local parts are bucketed.** A native DWG's model is mostly local: the
 *    anonymous leaf geometry (`Solid3D#4B0`) plus the connector's
 *    `class:"local"` BOM rows the nested resolver now names (`L Askeflange…`,
 *    `Body_1`). Left in place they bury the XREF groups that *are* the
 *    structure, so each structural node gets its own collapsible
 *    (`Local parts (n)`) leaf for the local parts in its own subtree; the root
 *    leaf holds only locals not under any xref. Nested xrefs stay structural
 *    children above that leaf. An xref with no locals gets no leaf, and a
 *    purely anonymous local-only grouping row disappears.
 * 2. **Rows are ordered deterministically.** Assemblies/XREFs sort before that
 *    node's local leaf, within a level by resolved part number (xrefs without a
 *    resolved number follow the numbered ones), with the row id as the final
 *    tiebreak. Local parts sort by BOM line, quantity, then node key. The GLB
 *    manifest order is never a tiebreak: a re-conversion cannot reshuffle the
 *    tree.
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
  /** Resolved components in this subtree; zero means local-only content. */
  resolvedCount: number
  /** Lowercased text a search compares against. */
  matchText: string
  /**
   * The PLM item a structural xref/assembly row names, when its label is one
   * of the assembly's BOM candidates. The row's own identity: a synthetic row
   * or an unresolved structural row has none, and children never inherit it.
   * The group menu uses this for Open / Open in new tab.
   */
  candidate?: CadModelNodeCandidate
  /** The synthetic "Local parts" bucket, not a path-derived grouping row. */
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
/** Stable identity of the synthetic local-parts bucket. */
const LOCAL_PARTS_ID = `${ID_SEPARATOR}__local_parts__`

/**
 * Whether a node is a **local part**: geometry or a drawing-BOM row that has no
 * PLM item of its own.
 *
 * - `part === null` — unmatched/excluded local geometry (the anonymous
 *   `Solid3D#…` leaves, or any other local solid).
 * - A virtual BOM row classified `local` by the connector snapshot — a part
 *   that exists in the drawing but not in the PDM (`L Askeflange…`,
 *   `Body_1`, the `ISO 657-*` pipes). These used to be scattered into their
 *   xref groups after the nested resolver started naming them.
 *
 * Library rows (a STD-LIB part with an item identity) are not local; a virtual
 * row with no class comes from an older snapshot and is left alone.
 */
export function isLocalPart(node: CadModelNode): boolean {
  if (node.part === null) {
    return node.resolution === 'unmatched' || node.resolution === 'excluded'
  }
  return isBomRowPart(node.part) && node.part.class === 'local'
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
 * all six occurrences, and clicking "Local parts (85)" highlights the local
 * parts it wraps.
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

/** The part every leaf in a row's subtree resolved to, or null when mixed. */
function uniformPartOf(item: PartTreeItem): {
  identity: string
  part: NonNullable<CadModelNode['part']>
} | null {
  const leaves: Array<{
    identity: string
    part: NonNullable<CadModelNode['part']>
  }> = []
  const state = { uniform: true }
  const visit = (row: PartTreeItem): void => {
    if (!state.uniform) return
    if (row.node !== null) {
      const leafIdentity = partIdentity(row.node)
      const leafPart = row.node.part
      if (leafIdentity === null || leafPart === null) {
        state.uniform = false
        return
      }
      leaves.push({ identity: leafIdentity, part: leafPart })
      return
    }
    for (const child of row.children) visit(child)
  }
  visit(item)
  if (!state.uniform || leaves.length === 0) return null
  const first = leaves[0]
  if (first === undefined) return null
  return leaves.every((leaf) => leaf.identity === first.identity) ? first : null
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
 * Build the tree, give each structural node its own Local parts leaf, order
 * deterministically, then merge the uniform anonymous chains.
 *
 * `hasItemCandidates` tells a virtual BOM row part apart from a local one for
 * counting; `candidateItemNumbers` is the assembly's BOM candidate numbers -
 * it lets an empty XREF group still be recognised as structural (the nested
 * xref row is a candidate even when all its geometry is local).
 */
export function buildPartTree(
  nodes: Array<CadModelNode>,
  options: {
    hasItemCandidates: boolean
    /** Item numbers from `selection.candidates`; case-insensitive. */
    candidateItemNumbers?: Array<string>
    /**
     * The BOM candidates themselves. Their item numbers classify xref rows;
     * the candidate is attached to the structural row so its own menu can open
     * the part without inheriting identity to its children.
     */
    candidates?: Array<CadModelNodeCandidate>
  },
): PartTree {
  const { hasItemCandidates } = options
  const candidateByNumber = new Map<string, CadModelNodeCandidate>()
  for (const candidate of options.candidates ?? []) {
    candidateByNumber.set(candidate.itemNumber.trim().toLowerCase(), candidate)
  }
  let roots: Array<PartTreeItem> = []
  const byId = new Map<string, PartTreeItem>()
  const byKey = new Map<string, PartTreeItem>()

  const ensure = (segments: Array<string>): PartTreeItem => {
    const id = segments.join(ID_SEPARATOR)
    const existing = byId.get(id)
    if (existing) return existing
    const parent = segments.length > 1 ? ensure(segments.slice(0, -1)) : null
    const label = segments[segments.length - 1] ?? ''
    const candidate = candidateByNumber.get(label.trim().toLowerCase())
    const item: PartTreeItem = {
      id,
      depth: segments.length - 1,
      label,
      parentId: parent?.id ?? null,
      node: null,
      children: [],
      partCount: 0,
      resolvedCount: 0,
      matchText: '',
      ...(candidate ? { candidate } : {}),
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

  // ---- Give every structural node its own Local parts leaf ----------------
  //
  // An xref/assembly keeps its nested xrefs as structural children, in part
  // order, and gets one collapsible "Local parts (n)" leaf as its last child
  // for the local rows/geometry that belong to its own subtree. The root gets
  // a leaf only for local parts that are not under any xref. An xref with no
  // locals therefore has no leaf. A purely anonymous local-only grouping row
  // disappears and its leaves bubble to the nearest structural parent.
  const candidateNumbers = new Set([
    ...(options.candidateItemNumbers ?? [])
      .map((number) => number.trim().toLowerCase())
      .filter((number) => number.length > 0),
    ...candidateByNumber.keys(),
  ])
  const isCandidateGroup = (item: PartTreeItem): boolean =>
    item.node === null &&
    item.synthetic !== true &&
    candidateNumbers.has(item.label.trim().toLowerCase())

  const lineOf = (item: PartTreeItem): number => {
    const part = item.node?.part
    if (part && isBomRowPart(part)) {
      const line = Number(part.number)
      if (Number.isFinite(line)) return line
    }
    return Number.POSITIVE_INFINITY
  }
  const quantityOf = (item: PartTreeItem): number => {
    const part = item.node?.part
    if (part && isBomRowPart(part)) {
      const quantity = Number(part.quantity)
      if (Number.isFinite(quantity)) return quantity
    }
    return Number.POSITIVE_INFINITY
  }
  const compareLocal = (a: PartTreeItem, b: PartTreeItem): number => {
    const lineA = lineOf(a)
    const lineB = lineOf(b)
    if (lineA !== lineB) return lineA < lineB ? -1 : 1
    const quantityA = quantityOf(a)
    const quantityB = quantityOf(b)
    if (quantityA !== quantityB) return quantityA < quantityB ? -1 : 1
    return (a.node?.nodeKey ?? a.id).localeCompare(b.node?.nodeKey ?? b.id)
  }
  const makeLocalBucket = (
    leaves: Array<PartTreeItem>,
    parent: PartTreeItem | null,
  ): PartTreeItem => {
    leaves.sort(compareLocal)
    const id =
      parent === null
        ? LOCAL_PARTS_ID
        : `${parent.id}${ID_SEPARATOR}__local_parts__`
    const depth = parent === null ? 0 : parent.depth + 1
    for (const leaf of leaves) {
      leaf.parentId = id
      leaf.depth = depth + 1
    }
    const bucket: PartTreeItem = {
      id,
      depth,
      label: `Local parts (${leaves.length})`,
      parentId: parent?.id ?? null,
      node: null,
      children: leaves,
      partCount: 0,
      resolvedCount: 0,
      matchText: '',
      synthetic: true,
    }
    byId.set(bucket.id, bucket)
    return bucket
  }

  const processLevel = (
    children: Array<PartTreeItem>,
  ): { structural: Array<PartTreeItem>; local: Array<PartTreeItem> } => {
    const structural: Array<PartTreeItem> = []
    const local: Array<PartTreeItem> = []
    for (const child of children) {
      if (child.node !== null) {
        if (isLocalPart(child.node)) local.push(child)
        else structural.push(child)
        continue
      }
      const nested = processLevel(child.children)
      if (isCandidateGroup(child) || nested.structural.length > 0) {
        child.children = nested.structural
        if (nested.local.length > 0) {
          child.children.push(makeLocalBucket(nested.local, child))
        }
        structural.push(child)
      } else {
        byId.delete(child.id)
        local.push(...nested.local)
      }
    }
    return { structural, local }
  }

  const processed = processLevel(roots)
  roots = processed.structural
  if (processed.local.length > 0) {
    roots.push(makeLocalBucket(processed.local, null))
  }

  // ---- Deterministic component order --------------------------------------
  //
  // (a) assemblies/xrefs before their own local leaf, (b) within a level by the
  // resolved part number (candidate label first: an xref group is named by its
  // own part number, not by one of its children), then id as the final
  // tiebreak. Never the GLB manifest order - a re-conversion must not reshuffle.
  const firstPartNumber = (item: PartTreeItem): string => {
    if (item.node !== null) {
      const part = item.node.part
      if (part) {
        return isBomRowPart(part)
          ? (part.itemNumber?.trim() ?? '')
          : part.itemNumber.trim()
      }
      return ''
    }
    for (const child of item.children) {
      const number = firstPartNumber(child)
      if (number.length > 0) return number
    }
    return ''
  }
  const structuralKey = (item: PartTreeItem): string => {
    const label = item.label.trim()
    if (candidateNumbers.has(label.toLowerCase())) return label
    const partNumber = firstPartNumber(item)
    return partNumber.length > 0 ? partNumber : label
  }
  /**
   * Whether an row carries a resolved part number (a candidate group, a PLM
   * leaf, or a virtual row with an exact item number). Rows without one - e.g.
   * an unresolved `class:"xref"` BOM row - are xrefs too, but sort after the
   * resolved xrefs because there is no part number to order them by.
   */
  const hasResolvedPartNumber = (item: PartTreeItem): boolean => {
    if (item.node !== null) {
      const part = item.node.part
      if (!part) return false
      return isBomRowPart(part)
        ? (part.itemNumber?.trim() ?? '').length > 0
        : part.itemNumber.trim().length > 0
    }
    if (candidateNumbers.has(item.label.trim().toLowerCase())) return true
    return firstPartNumber(item).length > 0
  }
  const comparePartNumbers = (a: string, b: string): number => {
    const aNumeric = /^\d+$/.test(a)
    const bNumeric = /^\d+$/.test(b)
    if (aNumeric && bNumeric) return Number(a) - Number(b)
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  }
  const compareStructural = (a: PartTreeItem, b: PartTreeItem): number => {
    const aResolved = hasResolvedPartNumber(a)
    const bResolved = hasResolvedPartNumber(b)
    if (aResolved !== bResolved) return aResolved ? -1 : 1
    const key = comparePartNumbers(structuralKey(a), structuralKey(b))
    return key !== 0 ? key : a.id.localeCompare(b.id)
  }
  const orderStructural = (items: Array<PartTreeItem>): void => {
    const synthetic = items.filter((item) => item.synthetic === true)
    const structural = items.filter(
      (item) => item.node !== null || item.synthetic !== true,
    )
    structural.sort(compareStructural)
    for (const item of structural) {
      if (item.node === null) {
        const buckets = item.children.filter(
          (child) => child.synthetic === true,
        )
        const rows = item.children.filter((child) => child.synthetic !== true)
        orderStructural(rows)
        // Assemblies/xrefs first; the local-parts leaf is always last.
        item.children = [...rows, ...buckets]
      }
    }
    items.splice(0, items.length, ...structural, ...synthetic)
  }
  orderStructural(roots)

  // ---- Counts -------------------------------------------------------------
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

  // ---- Collapse uniform anonymous chains ---------------------------------
  // Counts and ranks are final by now and a merge keeps both: it only moves
  // leaves up under the outermost row they already belonged to.
  mergeUniformChains(roots, byId)

  return { roots, byId, byKey }
}
