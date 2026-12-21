// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { partIdentity } from './part-tree-order'
import type {
  CadModelNode,
  CadModelNodeCandidate,
} from '@cascadia/commons/vault/cad-nodes'

/**
 * What a grouping-row selection in the part tree amounts to.
 *
 * A grouping row (an XREF component, a merged uniform chain, the Local solids
 * bucket) selects every leaf below it, so the row itself has no single part.
 * Two rows still can have one: when every selected leaf resolved to the SAME
 * part, the group is that part's occurrences (an XREF group is exactly this —
 * all the solids inside the xref resolve to the xref's item). That answer drives
 * both the caption and the right-click menu, so it is derived here once.
 *
 * Pure: no React, no router. A fixture test covers it without a browser.
 */
export interface SelectionGroupSummary {
  /** Selected leaves. */
  total: number
  /** Leaves that resolved to any part. */
  resolved: number
  /**
   * The one part every selected leaf resolved to — a PLM candidate or a drawing
   * BOM row — or null when the group is mixed, empty or has unresolved leaves.
   */
  uniformPart: CadModelNode['part']
}

/**
 * Summarize a group selection from the selected leaves.
 *
 * Uniformity uses the same identity the tree uses to merge a row
 * ({@link partIdentity}): an item id for a PLM part, the snapshot row key (or
 * number+label for old snapshots) for a virtual part. A group with any
 * unresolved leaf is not uniform: the menu must not offer to open a part the
 * group does not entirely belong to.
 */
export function summarizeSelectionGroup(
  nodes: ReadonlyArray<CadModelNode>,
): SelectionGroupSummary {
  const total = nodes.length
  const resolvedNodes = nodes.filter((node) => node.part !== null)
  const first = resolvedNodes[0] ?? null
  const identity = first === null ? null : partIdentity(first)
  const uniform =
    total > 0 &&
    resolvedNodes.length === total &&
    identity !== null &&
    resolvedNodes.every((node) => partIdentity(node) === identity)
  return {
    total,
    resolved: resolvedNodes.length,
    uniformPart: uniform ? (first?.part ?? null) : null,
  }
}

/**
 * The one owner every selected leaf shares, or null.
 *
 * A leaf under a nested xref carries `owner` — the containing xref's item —
 * even when the leaf itself is a virtual BOM row. A bucket of such leaves all
 * point at that one item, so the group menu can offer to open it. Mixed,
 * empty, or unowned groups have no owner.
 */
export function uniformOwnerOf(
  nodes: ReadonlyArray<CadModelNode>,
): CadModelNodeCandidate | null {
  const first = nodes[0]?.owner ?? null
  if (first === null || nodes.length === 0) return null
  return nodes.every((node) => node.owner?.itemId === first.itemId)
    ? first
    : null
}
