// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CADSelectionMenu } from './CADSelectionOverlay'
import type {
  CADSelectionGroup,
  CADSelectionState,
} from './useCADSelectionState'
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

function groupSelection(
  nodes: Array<CadModelNode>,
  group: CADSelectionGroup,
): CADSelectionState {
  return {
    nodes,
    candidates: [],
    selectable: true,
    selectedNodeKey: null,
    selectedNode: null,
    selectedNodeKeys: nodes.map((node) => node.nodeKey),
    selectedGroup: group,
    select: vi.fn(),
    selectNodes: vi.fn(),
    linkSelected: vi.fn(),
    unlinkSelected: vi.fn(),
    isLinking: false,
  }
}

describe('CADSelectionMenu — group labels', () => {
  const xrefGroup = (): CADSelectionGroup => ({
    id: '10233',
    label: '10233',
    candidate: owner('10233'),
  })

  it('names the owning part once (no count) for a bucket of local solids', async () => {
    const nodes = ['Top og Bund', 'Body_4', 'Body_5', 'Body_6', 'Body_7'].map(
      (name) => {
        const node = leafNode(`10233/${name}`, name)
        node.owner = owner('10233')
        return node
      },
    )
    renderMenu(groupSelection(nodes, xrefGroup()))

    fireEvent.contextMenu(screen.getByText('target'))

    expect(await screen.findByText('10233')).toBeTruthy()
    expect(screen.getByText('5 solids selected')).toBeTruthy()
    expect(screen.queryByText('5 \u00D7 10233')).toBeNull()
    expect(screen.queryByText('5 parts selected')).toBeNull()
  })

  it('keeps the instance count for a uniform group of one PLM part', async () => {
    const nodes = Array.from({ length: 5 }, (_, index) => ({
      nodeKey: `10233/Solid3D#${index}`,
      name: `Solid3D#${index}`,
      path: ['10233'],
      part: owner('10233'),
      resolution: 'handle' as const,
    }))
    renderMenu(groupSelection(nodes, xrefGroup()))

    fireEvent.contextMenu(screen.getByText('target'))

    expect(await screen.findByText('5 \u00D7 10233')).toBeTruthy()
    expect(screen.getByText('5 parts selected')).toBeTruthy()
    expect(screen.queryByText('5 solids selected')).toBeNull()
  })
})
