// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type {
  CadModelNode,
  CadModelNodeCandidate,
} from '@cascadia/commons/vault/cad-nodes'
import { NO_STRUCTURE, cadModelNodesQuery } from '@/query/options/cad-nodes'
import { useResourceMutation } from '@/query'
import { apiFetch } from '@/api/client'

/**
 * Which part of an assembly model is selected, and what that part is.
 *
 * Two things the viewer deliberately does not own. The node *key* is a glTF
 * name and means nothing outside the file; the part it stands for is a PLM
 * item with a number, a state and a detail page. Resolving one to the other is
 * a query, and the viewer is a renderer — so the resolution lives here and the
 * canvas is handed only the keys.
 *
 * Selection has two shapes. A single part is one node key: the canvas picks
 * exactly that way, and linking, navigation and the part caption are all
 * written against one part. A grouping row is every leaf below it: the tree
 * selects a whole subtree so the viewer can highlight and hide all of it at
 * once. `selectedNodeKeys` is the one list both shapes share, and
 * `selectedNodeKey` is only non-null for the single-part shape, which is what
 * keeps linking a one-part operation.
 *
 * `selectable` is false for every flat model, which is most of them: a single
 * part, a non-STEP source, or an assembly converted before the CAD converter
 * began writing a glTF node per part. Callers pass this state to the viewer
 * either way; the viewer skips raycasting entirely when there is nothing in
 * the file to pick.
 */
export interface CADSelectionState {
  /** Every selectable part of the current model; empty when it is flat. */
  nodes: Array<CadModelNode>
  /** What a node may be re-linked to: the assembly's own BOM children. */
  candidates: Array<CadModelNodeCandidate>
  /** Whether this model has parts that can be picked at all. */
  selectable: boolean
  /**
   * glTF node key of the single selected part, or null - null for no
   * selection and for a group selection, which has no single part.
   */
  selectedNodeKey: string | null
  /** The single selected part, resolved. Null for no/group selection. */
  selectedNode: CadModelNode | null
  /** Every selected part: one key for a part, all descendants for a group. */
  selectedNodeKeys: Array<string>
  /** The grouping row that selected its subtree, when one did. */
  selectedGroup: CADSelectionGroup | null
  /** Select a single part by node key; null clears the selection. */
  select: (nodeKey: string | null) => void
  /** Select every leaf of a grouping row, by the row's tree identity. */
  selectNodes: (nodeKeys: Array<string>, group: CADSelectionGroup) => void
  /**
   * Record what the selected node is: a part, or — with null — deliberately
   * not one. Recording it overrides the automatic match from then on.
   */
  linkSelected: (partItemId: string | null) => void
  /** Drop the recorded answer, handing the node back to the matcher. */
  unlinkSelected: () => void
  /** Whether a link write is in flight. */
  isLinking: boolean
}

/** The grouping row a subtree selection came from, for the caption's heading. */
export interface CADSelectionGroup {
  /** Render id of the tree row that was clicked. */
  id: string
  /** The row's label at the time it was clicked. */
  label: string
  /**
   * The PLM item the grouping row itself names (an XREF/assembly row whose
   * label is a BOM candidate). The menu may open this row's part; it is never
   * inherited by children, and a synthetic Local parts row has none.
   */
  candidate?: CadModelNodeCandidate
}

interface SelectionSnapshot {
  keys: Array<string>
  group: CADSelectionGroup | null
}

/** Shared empty selection: the same snapshot object on every render. */
const NO_SELECTION: SelectionSnapshot = { keys: [], group: null }

export function useCADSelectionState({
  fileId,
  branchId,
  enabled = true,
}: {
  /** The model being shown. Selection resets when it changes. */
  fileId: string | undefined
  /** Resolve the assembly's BOM as this branch sees it. */
  branchId?: string
  enabled?: boolean
}): CADSelectionState {
  const options = useMemo(
    () => cadModelNodesQuery(fileId, { branchId }, enabled),
    [fileId, branchId, enabled],
  )
  const { data: structure = NO_STRUCTURE } = useQuery(options)

  const [snapshot, setSnapshot] = useState<SelectionSnapshot>(NO_SELECTION)

  // A different model is a different set of parts, and a key from the old one
  // would either miss or — worse, since keys are CAD paths and two assemblies
  // can share one — land on an unrelated part with the same name.
  useEffect(() => {
    setSnapshot(NO_SELECTION)
  }, [fileId])

  const { nodes, candidates } = structure

  const selectedNodeKey =
    snapshot.group === null && snapshot.keys.length === 1
      ? (snapshot.keys[0] ?? null)
      : null

  const selectedNode = useMemo(
    () =>
      selectedNodeKey === null
        ? null
        : (nodes.find((node) => node.nodeKey === selectedNodeKey) ?? null),
    [nodes, selectedNodeKey],
  )

  const select = useCallback((nodeKey: string | null) => {
    setSnapshot(
      nodeKey === null ? NO_SELECTION : { keys: [nodeKey], group: null },
    )
  }, [])

  const selectNodes = useCallback(
    (nodeKeys: Array<string>, group: CADSelectionGroup) => {
      setSnapshot(
        nodeKeys.length === 0
          ? NO_SELECTION
          : // A copy: the caller may reuse its array, and this is state.
            { keys: [...nodeKeys], group },
      )
    },
    [],
  )

  // The node key rides in the body, not the path — it is a slash-separated
  // instance path, and `%2F` inside a URL segment is what a reverse proxy
  // normalizes back into a separator.
  const link = useResourceMutation({
    mutationFn: async (partItemId: string | null) => {
      if (!fileId || selectedNodeKey === null) return
      await apiFetch(`/api/v1/files/${fileId}/cad-nodes/link`, {
        method: 'PUT',
        body: JSON.stringify({ nodeKey: selectedNodeKey, partItemId }),
      })
    },
    // `files`, because the node list is keyed beneath the file it describes.
    invalidates: ['files'],
  })

  const unlink = useResourceMutation({
    mutationFn: async () => {
      if (!fileId || selectedNodeKey === null) return
      await apiFetch(`/api/v1/files/${fileId}/cad-nodes/reset`, {
        method: 'POST',
        body: JSON.stringify({ nodeKey: selectedNodeKey }),
      })
    },
    invalidates: ['files'],
  })

  return {
    nodes,
    candidates,
    selectable: nodes.length > 0,
    selectedNodeKey,
    selectedNode,
    selectedNodeKeys: snapshot.keys,
    selectedGroup: snapshot.group,
    select,
    selectNodes,
    linkSelected: link.mutate,
    unlinkSelected: unlink.mutate,
    isLinking: link.isPending || unlink.isPending,
  }
}
