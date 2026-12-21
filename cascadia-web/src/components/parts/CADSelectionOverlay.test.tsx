// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CADSelectionMenu } from './CADSelectionOverlay'
import type { CADSelectionState } from './useCADSelectionState'
import type {
  CadModelNode,
  CadModelNodeCandidate,
} from '@cascadia/commons/vault/cad-nodes'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/ContextMenu'

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}))

const owner = (itemNumber: string): CadModelNodeCandidate => ({
  itemId: `item-${itemNumber}`,
  masterId: `master-${itemNumber}`,
  itemNumber,
  name: `Part ${itemNumber}`,
  itemType: 'Part',
  revision: 'A',
  state: 'Released',
})

const leafNode = (nodeKey: string, name: string): CadModelNode => ({
  nodeKey,
  name,
  path: ['10233', name],
  part: {
    kind: 'bomRow',
    name,
    displayName: name,
    number: '10',
    rowKey: name,
    class: 'local',
  },
  bomRow: {
    name,
    displayName: name,
    number: '10',
    rowKey: name,
    class: 'local',
  },
  resolution: 'bom',
  snapshotSource: 'nested',
  snapshotItemId: 'item-10233',
})

function selection(node: CadModelNode): CADSelectionState {
  return {
    nodes: [node],
    candidates: [],
    selectable: true,
    selectedNodeKey: node.nodeKey,
    selectedNode: node,
    selectedNodeKeys: [node.nodeKey],
    selectedGroup: null,
    select: vi.fn(),
    selectNodes: vi.fn(),
    linkSelected: vi.fn(),
    unlinkSelected: vi.fn(),
    isLinking: false,
  }
}

function renderMenu(selectionState: CADSelectionState) {
  return render(
    <ContextMenu>
      <ContextMenuTrigger>target</ContextMenuTrigger>
      <CADSelectionMenu selection={selectionState} onRelink={vi.fn()} />
    </ContextMenu>,
  )
}

describe('CADSelectionMenu — owning-part navigation', () => {
  it('offers Open to the owning xref part for a nested BOM-row leaf', async () => {
    const node = leafNode('10233/Top og Bund', 'Top og Bund')
    node.owner = owner('10233')
    renderMenu(selection(node))

    fireEvent.contextMenu(screen.getByText('target'))

    expect(await screen.findByText('Open 10233')).toBeTruthy()
    expect(screen.getByText('Open 10233 in new tab')).toBeTruthy()
  })

  it('keeps the no-PDM-item message when the leaf has no owner', async () => {
    const node = leafNode('10233/Top og Bund', 'Top og Bund')
    renderMenu(selection(node))

    fireEvent.contextMenu(screen.getByText('target'))

    expect(
      await screen.findByText('BOM row from the drawing - no PDM item'),
    ).toBeTruthy()
    expect(screen.queryByText(/^Open/)).toBeNull()
  })
})
