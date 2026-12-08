// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it } from 'vitest'
import type { CadModelNode } from '@cascadia/commons/vault/cad-nodes'
import { buildPartTree } from './part-tree-order'

const itemPart = (itemNumber: string): CadModelNode['part'] => ({
  itemId: `item-${itemNumber}`,
  masterId: `master-${itemNumber}`,
  itemNumber,
  name: itemNumber,
  itemType: 'Part',
  revision: 'A',
  state: 'Released',
})

const virtualPart = (
  name: string,
  extra: { number?: string; quantity?: string } = {},
): CadModelNode['part'] => ({
  kind: 'bomRow',
  name,
  number: extra.number ?? '10',
  ...(extra.quantity ? { quantity: extra.quantity } : {}),
})

const nodeOf = (
  input: Partial<CadModelNode> & { nodeKey: string; name: string },
): CadModelNode => ({
  path: [],
  part: null,
  resolution: 'unmatched',
  ...input,
})

describe('buildPartTree', () => {
  it('ranks resolved components first and buckets the Solid3D leaves', () => {
    const tree = buildPartTree(
      [
        nodeOf({
          nodeKey: 'ASSY/LOCAL-1/Solid3D#4B0',
          name: 'Solid3D#4B0',
          path: ['ASSY', 'LOCAL-1'],
          handles: ['4B0'],
        }),
        nodeOf({
          nodeKey: 'ASSY/10271',
          name: '10271',
          path: ['ASSY'],
          handles: ['499'],
          part: itemPart('10271'),
          resolution: 'handle',
        }),
        nodeOf({
          nodeKey: 'ASSY/LOCAL-2/Solid3D#4C0',
          name: 'Solid3D#4C0',
          path: ['ASSY', 'LOCAL-2'],
        }),
      ],
      { hasItemCandidates: true },
    )

    // The two local-only assemblies are gone: their solids are one bucket now.
    expect(tree.roots.map((root) => root.label)).toEqual([
      'ASSY',
      'Local solids (2)',
    ])
    expect(tree.roots[0]!.children.map((child) => child.label)).toEqual([
      '10271',
    ])
    expect(tree.roots[0]!.resolvedCount).toBe(1)

    const bucket = tree.roots[1]!
    expect(bucket.synthetic).toBe(true)
    expect(bucket.children.map((child) => child.label)).toEqual([
      'Solid3D#4B0',
      'Solid3D#4C0',
    ])
    expect(bucket.children.map((child) => child.depth)).toEqual([1, 1])
    expect(bucket.children.map((child) => child.parentId)).toEqual([
      bucket.id,
      bucket.id,
    ])
    expect(bucket.partCount).toBe(2)

    // Canvas picking addresses a leaf by its key, wherever the row now sits.
    expect(tree.byKey.get('ASSY/LOCAL-1/Solid3D#4B0')?.label).toBe(
      'Solid3D#4B0',
    )
    // A pruned assembly row is not left behind in the id index.
    expect(tree.byId.has(['ASSY', 'LOCAL-1'].join('\u0001'))).toBe(false)
  })

  it('counts a virtual BOM part as a component only without item candidates', () => {
    const nodes = [
      nodeOf({
        nodeKey: 'V/LOCAL-1',
        name: 'LOCAL-1',
        path: ['V'],
        handles: ['4B0'],
        part: virtualPart('LOCAL-1'),
        resolution: 'bom',
      }),
      nodeOf({
        nodeKey: 'L/X-1',
        name: 'X-1',
        path: ['L'],
        handles: ['499'],
        part: itemPart('X-1'),
        resolution: 'handle',
      }),
    ]

    // 10271: no item candidates, so the virtual parts are the components.
    expect(buildPartTree(nodes, { hasItemCandidates: false }).roots.map(
      (root) => root.label,
    )).toEqual(['V', 'L'])

    // With items to resolve against, only the real match ranks as a component.
    expect(buildPartTree(nodes, { hasItemCandidates: true }).roots.map(
      (root) => root.label,
    )).toEqual(['L', 'V'])
  })

  it('keeps a Solid3D leaf that resolved to a virtual part out of the bucket', () => {
    const tree = buildPartTree(
      [
        nodeOf({
          nodeKey: 'A/Solid3D#9',
          name: 'Solid3D#9',
          path: ['A'],
          handles: ['9'],
          part: virtualPart('LOCAL-9'),
          resolution: 'bom',
        }),
      ],
      { hasItemCandidates: false },
    )
    expect(tree.roots.map((root) => root.label)).toEqual(['A'])
    expect(tree.roots[0]!.children.map((child) => child.label)).toEqual([
      'Solid3D#9',
    ])
  })

  it('adds no bucket to a model without Solid3D leaves', () => {
    const tree = buildPartTree(
      [
        nodeOf({
          nodeKey: 'THING',
          name: 'THING',
          path: ['ROOT'],
        }),
        nodeOf({
          nodeKey: 'ROOT/10271',
          name: '10271',
          path: ['ROOT'],
          part: itemPart('10271'),
          resolution: 'auto',
        }),
      ],
      { hasItemCandidates: true },
    )
    expect(tree.roots.map((root) => root.label)).toEqual(['ROOT'])
    expect(tree.roots[0]!.children.map((child) => child.label)).toEqual([
      '10271',
      'THING',
    ])
    expect(tree.roots.some((root) => root.synthetic)).toBe(false)
  })

  it('is stable: equal ranks keep the order the converter wrote', () => {
    const tree = buildPartTree(
      [
        nodeOf({ nodeKey: 'B', name: 'B' }),
        nodeOf({ nodeKey: 'A', name: 'A' }),
        nodeOf({ nodeKey: 'C', name: 'C' }),
      ],
      { hasItemCandidates: true },
    )
    expect(tree.roots.map((root) => root.label)).toEqual(['B', 'A', 'C'])
  })
})
