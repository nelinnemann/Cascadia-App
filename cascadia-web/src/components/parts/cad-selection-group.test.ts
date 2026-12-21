// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it } from 'vitest'
import { summarizeSelectionGroup, uniformOwnerOf } from './cad-selection-group'
import type {
  CadModelNode,
  CadModelNodeBomRowPart,
  CadModelNodeCandidate,
} from '@cascadia/commons/vault/cad-nodes'

const itemPart = (itemNumber: string): CadModelNodeCandidate => ({
  itemId: `item-${itemNumber}`,
  masterId: `master-${itemNumber}`,
  itemNumber,
  name: `Part ${itemNumber}`,
  itemType: 'Part',
  revision: 'A',
  state: 'Released',
})

const virtualPart = (name: string, rowKey: string): CadModelNodeBomRowPart => ({
  kind: 'bomRow',
  name,
  displayName: name,
  number: '10',
  rowKey,
  class: 'local',
})

const nodeOf = (
  input: Partial<CadModelNode> & { nodeKey: string; name: string },
): CadModelNode => ({
  path: [],
  part: null,
  resolution: 'unmatched',
  ...input,
})

const groupNodes = (part: CadModelNode['part'], count: number) =>
  Array.from({ length: count }, (_, index) =>
    nodeOf({
      nodeKey: `part/Solid3D#${index}`,
      name: `Solid3D#${index}`,
      path: ['part'],
      part,
      resolution: part === null ? 'unmatched' : 'handle',
    }),
  )

describe('summarizeSelectionGroup', () => {
  it('names the PLM part every leaf of an XREF group resolves to', () => {
    const part = itemPart('10271')
    const summary = summarizeSelectionGroup(groupNodes(part, 47))
    expect(summary.total).toBe(47)
    expect(summary.resolved).toBe(47)
    expect(summary.uniformPart).not.toBeNull()
    expect(
      summary.uniformPart !== null && 'itemNumber' in summary.uniformPart
        ? summary.uniformPart.itemNumber
        : null,
    ).toBe('10271')
  })

  it('names the one drawing BOM row of a uniform anonymous chain', () => {
    const part = virtualPart('ISO 657-SQ PIPE', 'r5')
    const summary = summarizeSelectionGroup(groupNodes(part, 6))
    expect(summary.total).toBe(6)
    expect(summary.uniformPart).not.toBeNull()
    expect(
      summary.uniformPart !== null && 'kind' in summary.uniformPart
        ? summary.uniformPart.rowKey
        : null,
    ).toBe('r5')
  })

  it('reports no uniform part for two different PLM parts', () => {
    const nodes = [
      ...groupNodes(itemPart('10271'), 2),
      ...groupNodes(itemPart('10272'), 2),
    ]
    const summary = summarizeSelectionGroup(nodes)
    expect(summary.total).toBe(4)
    expect(summary.resolved).toBe(4)
    expect(summary.uniformPart).toBeNull()
  })

  it('reports no uniform part when a leaf did not resolve', () => {
    const nodes = [...groupNodes(itemPart('10271'), 2), ...groupNodes(null, 1)]
    const summary = summarizeSelectionGroup(nodes)
    expect(summary.total).toBe(3)
    expect(summary.resolved).toBe(2)
    expect(summary.uniformPart).toBeNull()
  })

  it('reports no uniform part for two different drawing BOM rows', () => {
    const nodes = [
      ...groupNodes(virtualPart('Body_1', 'r7'), 1),
      ...groupNodes(virtualPart('Body_2', 'r8'), 1),
    ]
    expect(summarizeSelectionGroup(nodes).uniformPart).toBeNull()
  })

  it('handles an empty selection', () => {
    const summary = summarizeSelectionGroup([])
    expect(summary.total).toBe(0)
    expect(summary.resolved).toBe(0)
    expect(summary.uniformPart).toBeNull()
  })
})

describe('uniformOwnerOf', () => {
  const owned = (name: string, owner: CadModelNodeCandidate): CadModelNode =>
    nodeOf({
      nodeKey: `10233/${name}`,
      name,
      path: ['10233', name],
      part: virtualPart(name, name),
      resolution: 'bom',
      owner,
    })

  it('names the owner every leaf under one xref shares', () => {
    const owner = itemPart('10233')
    const result = uniformOwnerOf([
      owned('Top og Bund', owner),
      owned('Body_4', owner),
    ])
    expect(result).not.toBeNull()
    expect(result?.itemNumber).toBe('10233')
  })

  it('returns null when a leaf has no owner', () => {
    const owner = itemPart('10233')
    const unowned = nodeOf({
      nodeKey: '10233/lone',
      name: 'lone',
      path: ['10233', 'lone'],
      part: virtualPart('lone', 'lone'),
      resolution: 'bom',
    })
    expect(uniformOwnerOf([owned('Top og Bund', owner), unowned])).toBeNull()
  })

  it('returns null for two different owners', () => {
    expect(
      uniformOwnerOf([
        owned('a', itemPart('10233')),
        owned('b', itemPart('10234')),
      ]),
    ).toBeNull()
  })

  it('returns null for an empty selection', () => {
    expect(uniformOwnerOf([])).toBeNull()
  })
})
