// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it } from 'vitest'
import {
  buildPartTree,
  descendantNodeKeys,
  partIdentity,
  partLabel,
} from './part-tree-order'
import type {
  CadModelNode,
  CadModelNodeBomRowPart,
  CadModelNodeCandidate,
} from '@cascadia/commons/vault/cad-nodes'

const itemPart = (
  itemNumber: string,
  name: string = itemNumber,
): CadModelNodeCandidate => ({
  itemId: `item-${itemNumber}`,
  masterId: `master-${itemNumber}`,
  itemNumber,
  name,
  itemType: 'Part',
  revision: 'A',
  state: 'Released',
})

const virtualPart = (
  name: string,
  extra: {
    number?: string
    quantity?: string
    rowKey?: string
    displayName?: string
    class?: CadModelNodeBomRowPart['class']
  } = {},
): CadModelNodeBomRowPart => ({
  kind: 'bomRow',
  name,
  displayName: extra.displayName ?? name,
  number: extra.number ?? '10',
  ...(extra.quantity ? { quantity: extra.quantity } : {}),
  ...(extra.rowKey ? { rowKey: extra.rowKey } : {}),
  ...(extra.class ? { class: extra.class } : {}),
})

const nodeOf = (
  input: Partial<CadModelNode> & { nodeKey: string; name: string },
): CadModelNode => ({
  path: [],
  part: null,
  resolution: 'unmatched',
  ...input,
})

/**
 * A native-DWG node as the converter writes it: `name` is the full instance
 * path, so `path` is not popped and every path segment becomes a grouping row.
 */
const chainNode = (
  nodeKey: string,
  path: Array<string>,
  part: CadModelNode['part'],
  resolution: CadModelNode['resolution'] = 'bom',
): CadModelNode => nodeOf({ nodeKey, name: nodeKey, path, part, resolution })

/** Six occurrences of one drawing BOM row under `*U32 / Solid3D#2455`. */
const uniformPipeNodes = (): Array<CadModelNode> => {
  const part = virtualPart('ISO 657-SQ PIPE', {
    number: '6',
    quantity: '6',
    rowKey: 'r5',
  })
  return ['', '#2', '#3', '#4', '#5', '#6'].map((suffix) =>
    chainNode(`*U32/Solid3D#2455${suffix}`, ['*U32', 'Solid3D#2455'], part),
  )
}

describe('buildPartTree', () => {
  it('ranks resolved components first and groups local leaves under the assembly', () => {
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

    // The resolved component is the structural row; the two local-only
    // assembly layers disappear and their solids become ASSY's Local parts leaf.
    expect(tree.roots.map((root) => root.label)).toEqual(['ASSY'])
    expect(tree.roots[0]!.children.map((child) => child.label)).toEqual([
      '10271',
      'Local parts (2)',
    ])
    expect(tree.roots[0]!.resolvedCount).toBe(1)

    const bucket = tree.roots[0]!.children[1]!
    expect(bucket.synthetic).toBe(true)
    expect(bucket.children.map((child) => child.label)).toEqual([
      'Solid3D#4B0',
      'Solid3D#4C0',
    ])
    expect(bucket.children.map((child) => child.depth)).toEqual([2, 2])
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

    // Resolved parts sort first and then by part number; V has no resolved
    // part number, so L (X-1) comes first. What changes is the count: without
    // candidates the virtual part is the component.
    const withoutCandidates = buildPartTree(nodes, {
      hasItemCandidates: false,
    })
    expect(withoutCandidates.roots.map((root) => root.label)).toEqual([
      'L',
      'V',
    ])
    expect(withoutCandidates.roots[1]!.resolvedCount).toBe(1)

    const withCandidates = buildPartTree(nodes, { hasItemCandidates: true })
    expect(withCandidates.roots.map((root) => root.label)).toEqual(['L', 'V'])
    expect(withCandidates.roots[1]!.resolvedCount).toBe(0)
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

  it('puts an unmatched non-solid leaf in the Local parts bucket too', () => {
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
      'Local parts (1)',
    ])
    const bucket = tree.roots[0]!.children[1]!
    expect(bucket.synthetic).toBe(true)
    expect(bucket.children[0]!.node?.nodeKey).toBe('THING')
  })

  it('keeps each local leaf identity under the structural row candidate', () => {
    const localA = virtualPart('Local A', {
      number: '1',
      rowKey: 'row-a',
      class: 'local',
    })
    const localB = virtualPart('Local B', {
      number: '2',
      rowKey: 'row-b',
      class: 'local',
    })
    const nodes = [
      chainNode('300/Solid3D#A', ['300', 'Solid3D#A'], localA),
      chainNode('300/Solid3D#B', ['300', 'Solid3D#B'], localB),
      chainNode('300/Solid3D#U', ['300', 'Solid3D#U'], null, 'unmatched'),
    ]
    const xref = itemPart('300', 'XREF 300')
    const tree = buildPartTree(nodes, {
      hasItemCandidates: true,
      candidates: [xref],
    })

    const structural = tree.roots[0]!
    expect(structural.label).toBe('300')
    // The row carries its OWN candidate for the group menu; it is not inherited
    // from a parent and it is not put on the synthetic Local parts row.
    expect(structural.candidate).toEqual(xref)
    const bucket = structural.children.find((child) => child.synthetic)!
    expect(bucket.synthetic).toBe(true)
    expect(bucket.candidate).toBeUndefined()

    const localNodeKeys = ['300/Solid3D#A', '300/Solid3D#B', '300/Solid3D#U']
    expect(bucket.children.map((leaf) => leaf.node?.nodeKey)).toEqual(
      localNodeKeys,
    )
    // Grouping moves the rows but never their own resolved part identity.
    expect(partIdentity(tree.byKey.get('300/Solid3D#A')!.node!)).toBe(
      partIdentity(nodes[0]!),
    )
    expect(partIdentity(tree.byKey.get('300/Solid3D#B')!.node!)).toBe(
      partIdentity(nodes[1]!),
    )
    expect(tree.byKey.get('300/Solid3D#A')!.node!.part).toBe(localA)
    expect(tree.byKey.get('300/Solid3D#B')!.node!.part).toBe(localB)
    for (const leaf of bucket.children) {
      const part = leaf.node?.part ?? null
      if (part === null) continue
      expect(partIdentity(leaf.node!)).not.toBeNull()
    }
  })

  it('gives each xref its own leaf, and none to a pure-xref child', () => {
    const nodes = [
      chainNode('300/Solid3D#1', ['300', 'Solid3D#1'], null, 'unmatched'),
      chainNode(
        '300/200/Item',
        ['300', '200'],
        itemPart('200', 'Pure xref child'),
      ),
      chainNode('300/Solid3D#2', ['300', 'Solid3D#2'], null, 'unmatched'),
    ]
    const tree = buildPartTree(nodes, {
      hasItemCandidates: true,
      candidateItemNumbers: ['300', '200'],
    })
    expect(tree.roots.map((root) => root.label)).toEqual(['300'])
    const xref300 = tree.roots[0]!
    // Nested xref 200 first; 300's two local rows last.
    expect(xref300.children.map((child) => child.label)).toEqual([
      '200',
      'Local parts (2)',
    ])
    const xref200 = xref300.children[0]!
    // 200 has no local descendants: no leaf.
    expect(xref200.children.some((child) => child.synthetic)).toBe(false)
    expect(xref200.children[0]!.node?.part?.itemNumber).toBe('200')
  })

  it('orders xref groups by part number and Local parts by line/quantity/node key', () => {
    const line1b = virtualPart('Line one', {
      number: '1',
      quantity: '1',
      class: 'local',
    })
    const line1a = virtualPart('Line one', {
      number: '1',
      quantity: '2',
      class: 'local',
    })
    const line2 = virtualPart('Line two', {
      number: '2',
      quantity: '1',
      class: 'local',
    })
    const nodes = [
      // Deliberately scrambled: the tree must not depend on manifest order.
      chainNode('300/Solid3D#A', ['300', 'Solid3D#A'], null, 'unmatched'),
      chainNode(
        '300/200/Solid3D#N2',
        ['300', '200', 'Solid3D#N2'],
        null,
        'unmatched',
      ),
      chainNode('300/Solid3D#LINE2', ['300', 'Solid3D#LINE2'], line2),
      chainNode('100/Solid3D#L', ['100', 'Solid3D#L'], null, 'unmatched'),
      chainNode('300/Solid3D#LINE1B', ['300', 'Solid3D#LINE1B'], line1b),
      nodeOf({ nodeKey: 'Solid3D#ROOT', name: 'Solid3D#ROOT', path: [] }),
      chainNode(
        '300/200/Solid3D#N1',
        ['300', '200', 'Solid3D#N1'],
        null,
        'unmatched',
      ),
      chainNode('300/Solid3D#LINE1', ['300', 'Solid3D#LINE1'], line1a),
    ]

    const tree = buildPartTree(nodes, {
      hasItemCandidates: true,
      candidateItemNumbers: ['300', '200', '100'],
    })

    // Every structural node keeps its nested xrefs above its own Local parts
    // leaf; the root gets a leaf only for its own (not-under-xref) locals.
    expect(tree.roots.map((root) => root.label)).toEqual([
      '100',
      '300',
      'Local parts (1)',
    ])
    const xref300 = tree.roots[1]!
    expect(xref300.children.map((child) => child.label)).toEqual([
      '200',
      'Local parts (4)',
    ])
    const xref200 = xref300.children[0]!
    expect(xref200.children.map((child) => child.label)).toEqual([
      'Local parts (2)',
    ])
    expect(tree.roots[0]!.children.map((child) => child.label)).toEqual([
      'Local parts (1)',
    ])

    // (c) local parts: BOM line, quantity, then node key as the final tiebreak.
    const bucket300 = xref300.children[1]!
    expect(bucket300.children.map((child) => child.node?.nodeKey)).toEqual([
      '300/Solid3D#LINE1B',
      '300/Solid3D#LINE1',
      '300/Solid3D#LINE2',
      '300/Solid3D#A',
    ])
    expect(
      xref200.children[0]!.children.map((child) => child.node?.nodeKey),
    ).toEqual(['300/200/Solid3D#N1', '300/200/Solid3D#N2'])
    // Root own local part only.
    expect(tree.roots[2]!.children.map((child) => child.node?.nodeKey)).toEqual(
      ['Solid3D#ROOT'],
    )
  })
})

describe('buildPartTree uniform-chain merge', () => {
  it('merges a uniform two-level anonymous chain into one part row', () => {
    const nodes = uniformPipeNodes()
    const tree = buildPartTree(nodes, { hasItemCandidates: false })

    // One row, named with the part the drawing's BOM row carries.
    expect(tree.roots).toHaveLength(1)
    const row = tree.roots[0]!
    expect(row.label).toBe('ISO 657-SQ PIPE')
    expect(row.node).toBeNull()
    expect(row.merged).toBe(true)
    expect(row.technicalPath).toBe('*U32 / Solid3D#2455')
    // Counts describe the occurrences the row now represents.
    expect(row.partCount).toBe(6)
    expect(row.resolvedCount).toBe(6)

    // The occurrences stay as its children, so expanding still shows the six.
    const keys = nodes.map((node) => node.nodeKey)
    expect(row.children.map((child) => child.node?.nodeKey)).toEqual(keys)
    expect(row.children.map((child) => child.depth)).toEqual([1, 1, 1, 1, 1, 1])
    expect(row.children.every((child) => child.parentId === row.id)).toBe(true)

    // The outermost row keeps its id; the anonymous row between it and the
    // leaves is gone from the index.
    expect(row.id).toBe('*U32')
    const innerId = ['*U32', 'Solid3D#2455'].join('\u0001')
    expect(tree.byId.has(innerId)).toBe(false)

    // Leaf ids and node keys are untouched: picking still addresses them.
    for (const key of keys) {
      const leaf = tree.byKey.get(key)
      expect(leaf?.id).toBe(`${innerId}\u0002${key}`)
      expect(leaf?.parentId).toBe('*U32')
      expect(leaf?.depth).toBe(1)
    }

    // The part name, the original path and the occurrences are all searchable.
    expect(row.matchText).toContain('iso 657')
    expect(row.matchText).toContain('solid3d#2455')
    expect(row.matchText).toContain('*u32')
  })

  it('keeps a mixed chain exactly as the converter wrote it', () => {
    const nodes = [
      chainNode(
        '*U32/Solid3D#2455',
        ['*U32', 'Solid3D#2455'],
        virtualPart('ISO 657-SQ PIPE', { number: '6', rowKey: 'r5' }),
      ),
      chainNode(
        '*U32/Solid3D#2455#2',
        ['*U32', 'Solid3D#2455'],
        virtualPart('ISO 657-RECT PIPE', { number: '1', rowKey: 'r1' }),
      ),
      // A leaf with no part is a mixed subtree too: there is no one name to use.
      chainNode(
        '*U32/Solid3D#2455#3',
        ['*U32', 'Solid3D#2455'],
        null,
        'unmatched',
      ),
    ]
    const tree = buildPartTree(nodes, { hasItemCandidates: false })

    // The unmatched leaf is a local part and becomes a Local parts leaf under
    // the mixed chain's own node; the two named rows keep the converter's
    // grouping under *U32.
    expect(tree.roots.map((root) => root.label)).toEqual(['*U32'])
    const root = tree.roots[0]!
    expect(root.merged).toBeUndefined()
    expect(root.technicalPath).toBeUndefined()
    expect(root.partCount).toBe(3)

    const inner = root.children[0]!
    expect(inner.label).toBe('Solid3D#2455')
    expect(inner.children.map((child) => child.label)).toEqual([
      '*U32/Solid3D#2455',
      '*U32/Solid3D#2455#2',
      'Local parts (1)',
    ])
    expect(tree.byId.get(['*U32', 'Solid3D#2455'].join('\u0001'))).toBe(inner)
    expect(tree.byKey.get('*U32/Solid3D#2455')?.node).not.toBeNull()
    expect(tree.byKey.get('*U32/Solid3D#2455#3')?.parentId).toBe(
      inner.children[2]!.id,
    )
  })

  it('does not rename a single-level grouping row (XREF groups stay as they are)', () => {
    // The leaves sit directly under one grouping row, which is already a
    // single layer - the XREF/root row that carries the assembly identity.
    const part = itemPart('10292', 'Cyklon 1D2D Dc400')
    const nodes = [
      nodeOf({
        nodeKey: '10292/1D2D_Cyklon',
        name: '1D2D_Cyklon',
        path: ['10292', '1D2D_Cyklon'],
        part,
        resolution: 'handle',
      }),
      nodeOf({
        nodeKey: '10292/1D2D_Cyklon#2',
        name: '1D2D_Cyklon',
        path: ['10292', '1D2D_Cyklon'],
        part,
        resolution: 'handle',
      }),
    ]
    const tree = buildPartTree(nodes, { hasItemCandidates: true })

    // The leaves sit directly under the `10292` row, so there is exactly one
    // grouping layer above them and nothing is merged or renamed.
    expect(tree.roots).toHaveLength(1)
    const root = tree.roots[0]!
    expect(root.label).toBe('10292')
    expect(root.merged).toBeUndefined()
    expect(root.children.map((child) => child.label)).toEqual([
      '1D2D_Cyklon',
      '1D2D_Cyklon',
    ])
    expect(root.children.every((child) => child.node !== null)).toBe(true)
  })

  it('merges a chain nested under a mixed parent, not the parent', () => {
    // The 10272 shape: an XREF group stays, because its subtree holds two
    // chains for two different parts; each chain below it is uniform.
    const partA = itemPart('10271', 'Stativ f. 3MW rev2 Cyklon')
    const partB = itemPart('10284', 'L Askeflange')
    const nodes = [
      chainNode(
        '10271/*U35/Solid3D#2519',
        ['10271', '*U35', 'Solid3D#2519'],
        partA,
        'handle',
      ),
      chainNode(
        '10271/*U35/Solid3D#2519#2',
        ['10271', '*U35', 'Solid3D#2519'],
        partA,
        'handle',
      ),
      // A second, different chain under the same XREF makes the XREF row's
      // subtree mixed, so the XREF row itself keeps its name.
      chainNode(
        '10271/*U99/Solid3D#999',
        ['10271', '*U99', 'Solid3D#999'],
        partB,
        'handle',
      ),
      nodeOf({
        nodeKey: '10284/Solid3D#5CAD',
        name: 'Solid3D#5CAD',
        path: ['10284', 'Solid3D#5CAD'],
        part: partB,
        resolution: 'handle',
      }),
    ]
    const tree = buildPartTree(nodes, { hasItemCandidates: true })

    // The XREF rows are not renamed; each uniform two-row chain below is.
    const labels = tree.roots.map((root) => root.label)
    expect(labels).toEqual(['10271', '10284'])
    const xref = tree.roots[0]!
    expect(xref.merged).toBeUndefined()
    expect(xref.children.map((child) => child.label)).toEqual([
      '10271 Stativ f. 3MW rev2 Cyklon',
      '10284 L Askeflange',
    ])
    expect(xref.children.every((child) => child.merged === true)).toBe(true)
    expect(
      xref.children[0]!.children.map((child) => child.node?.nodeKey),
    ).toEqual(['10271/*U35/Solid3D#2519', '10271/*U35/Solid3D#2519#2'])
    // 10284's leaf sits under one grouping row only: left as it is.
    expect(tree.roots[1]!.children[0]!.label).toBe('Solid3D#5CAD')
  })

  it('leaves the synthetic Local parts bucket alone', () => {
    const nodes = [
      ...uniformPipeNodes(),
      nodeOf({
        nodeKey: 'LOCAL-1/Solid3D#4B0',
        name: 'Solid3D#4B0',
        path: ['LOCAL-1'],
        handles: ['4B0'],
      }),
      nodeOf({
        nodeKey: 'LOCAL-2/Solid3D#4C0',
        name: 'Solid3D#4C0',
        path: ['LOCAL-2'],
        handles: ['4C0'],
      }),
    ]
    const tree = buildPartTree(nodes, { hasItemCandidates: false })

    expect(tree.roots.map((root) => root.label)).toEqual([
      'ISO 657-SQ PIPE',
      'Local parts (2)',
    ])
    const bucket = tree.roots[1]!
    expect(bucket.synthetic).toBe(true)
    expect(bucket.merged).toBeUndefined()
    expect(bucket.children).toHaveLength(2)
    expect(bucket.children.map((child) => child.depth)).toEqual([1, 1])
    expect(tree.byKey.get('LOCAL-1/Solid3D#4B0')?.parentId).toBe(bucket.id)
  })

  it('never merges across a leaf that carries its own part', () => {
    // A grouping row with a single leaf that has its own part is a chain of
    // one grouping row, and is not a run of anonymous rows above the leaves.
    const part = itemPart('10271')
    const nodes = [
      nodeOf({
        nodeKey: '10271',
        name: '10271',
        path: ['10271', '10271'],
        part,
        resolution: 'handle',
      }),
    ]
    const tree = buildPartTree(nodes, { hasItemCandidates: true })
    expect(tree.roots).toHaveLength(1)
    expect(tree.roots[0]!.label).toBe('10271')
    expect(tree.roots[0]!.merged).toBeUndefined()
  })

  it('does not merge differing BOM rows that share a name', () => {
    const nodes = [
      chainNode(
        '*U32/Solid3D#2455',
        ['*U32', 'Solid3D#2455'],
        virtualPart('ISO 657-SQ PIPE', { number: '6', rowKey: 'r5' }),
      ),
      chainNode(
        '*U32/Solid3D#2455#2',
        ['*U32', 'Solid3D#2455'],
        virtualPart('ISO 657-SQ PIPE', { number: '6', rowKey: 'r4' }),
      ),
    ]
    const tree = buildPartTree(nodes, { hasItemCandidates: false })
    expect(tree.roots[0]!.label).toBe('*U32')
    expect(tree.roots[0]!.merged).toBeUndefined()
  })

  it('labels a merged PLM part with its number and name', () => {
    const part = itemPart('10271', 'Stativ f. 3MW rev2 Cyklon')
    const nodes = [
      chainNode(
        '10271/*U35/Solid3D#2519',
        ['10271', '*U35', 'Solid3D#2519'],
        part,
        'handle',
      ),
      chainNode(
        '10271/*U35/Solid3D#2519#2',
        ['10271', '*U35', 'Solid3D#2519'],
        part,
        'handle',
      ),
    ]
    const tree = buildPartTree(nodes, { hasItemCandidates: true })
    const row = tree.roots[0]!
    expect(row.label).toBe('10271 Stativ f. 3MW rev2 Cyklon')
    expect(row.merged).toBe(true)
    expect(row.children).toHaveLength(2)
    expect(row.resolvedCount).toBe(2)
  })

  it('keeps two uniform chains with different parts as two rows', () => {
    const pipe = uniformPipeNodes()
    const other = virtualPart('ISO 657-RECT PIPE', { rowKey: 'r0' })
    const nodes = [
      ...pipe,
      chainNode('*U12/Solid3D#B55', ['*U12', 'Solid3D#B55'], other),
    ]
    const tree = buildPartTree(nodes, { hasItemCandidates: false })
    expect(tree.roots.map((root) => root.label)).toEqual([
      'ISO 657-RECT PIPE',
      'ISO 657-SQ PIPE',
    ])
    expect(tree.roots.every((root) => root.merged === true)).toBe(true)
  })
})

describe('display names from the drawing BOM snapshot', () => {
  it('keeps the row-derived designation on local parts in the bucket', () => {
    // Two occurrences of one BOM line: the CAD's generic line name is the raw
    // row name, the part label is the designation derived from Size/Length.
    // A connector `class:"local"` row is a local part, so it lives in the
    // Local parts bucket; its displayed label still comes from the BOM row.
    const part = virtualPart('ISO 657-SQ PIPE', {
      number: '6',
      quantity: '2',
      rowKey: 'r5',
      displayName: 'SHS80x80x4-L3500',
      class: 'local',
    })
    const nodes = ['', '#2'].map((suffix) =>
      chainNode(`*U32/Solid3D#2455${suffix}`, ['*U32', 'Solid3D#2455'], part),
    )
    const tree = buildPartTree(nodes, { hasItemCandidates: false })
    expect(tree.roots.map((root) => root.label)).toEqual(['Local parts (2)'])
    const leaf = tree.byKey.get('*U32/Solid3D#2455')!
    expect(partLabel(leaf.node!.part!)).toBe('SHS80x80x4-L3500')
    // The raw BOM name and the derived label are both searchable.
    expect(leaf.matchText).toContain('shs80x80x4-l3500')
    expect(leaf.matchText).toContain('iso 657-sq pipe')
    expect(partLabel(part)).toBe('SHS80x80x4-L3500')
  })

  it('keeps the raw row name searchable on a leaf row', () => {
    const part = virtualPart('ISO 657-SQ PIPE', {
      number: '6',
      quantity: '1',
      rowKey: 'r5',
      displayName: 'SHS80x80x4-L3500',
      class: 'local',
    })
    const node = nodeOf({
      nodeKey: 'A/Solid3D#1',
      name: 'Solid3D#1',
      path: ['A'],
      handles: ['1'],
      part,
      resolution: 'bom',
      bomRow: {
        rowKey: 'r5',
        number: '6',
        name: 'ISO 657-SQ PIPE',
        displayName: 'SHS80x80x4-L3500',
        quantity: '1',
      },
    })
    const tree = buildPartTree([node], { hasItemCandidates: false })
    const leaf = tree.byKey.get('A/Solid3D#1')!
    expect(leaf.matchText).toContain('shs80x80x4-l3500')
    expect(leaf.matchText).toContain('iso 657-sq pipe')
  })

  it('does not merge two different rows that happen to display the same', () => {
    // Identity is the row key, not the label: two BOM lines cut to the same
    // designation are still two lines with their own numbers.
    const a = virtualPart('ISO 657-SQ PIPE', {
      number: '6',
      rowKey: 'r5',
      displayName: 'SHS80x80x4-L3500',
    })
    const b = virtualPart('ISO 657-SQ PIPE', {
      number: '7',
      rowKey: 'r6',
      displayName: 'SHS80x80x4-L3500',
    })
    const nodes = [
      chainNode('*U32/Solid3D#2455', ['*U32', 'Solid3D#2455'], a),
      chainNode('*U32/Solid3D#2455#2', ['*U32', 'Solid3D#2455'], b),
    ]
    const tree = buildPartTree(nodes, { hasItemCandidates: false })
    expect(tree.roots[0]!.label).toBe('*U32')
    expect(tree.roots[0]!.merged).toBeUndefined()
  })

  it('uses the item identity for a library row label', () => {
    const part = virtualPart('ISO 657-SQ PIPE', {
      number: '6',
      rowKey: 'r2',
      displayName: 'SHS80x80x4 - 3500',
      class: 'library',
    })
    expect(partLabel(part)).toBe('SHS80x80x4 - 3500')
    expect(partIdentity(chainNode('x', ['*U'], part))).toBe('bom:r2')
  })
})

describe('descendantNodeKeys', () => {
  it('lists every selectable leaf of a grouping row, in render order', () => {
    const nodes = uniformPipeNodes()
    const tree = buildPartTree(nodes, { hasItemCandidates: false })
    const row = tree.roots[0]!
    expect(descendantNodeKeys(row)).toEqual(nodes.map((node) => node.nodeKey))
    // A leaf row lists only itself.
    expect(descendantNodeKeys(row.children[0]!)).toEqual([nodes[0]!.nodeKey])
  })

  it('includes the local parts a bucket wraps', () => {
    const tree = buildPartTree(
      [
        nodeOf({
          nodeKey: 'LOCAL/Solid3D#4B0',
          name: 'Solid3D#4B0',
          path: ['LOCAL'],
          handles: ['4B0'],
        }),
      ],
      { hasItemCandidates: false },
    )
    const bucket = tree.roots[0]!
    expect(bucket.synthetic).toBe(true)
    expect(descendantNodeKeys(bucket)).toEqual(['LOCAL/Solid3D#4B0'])
  })
})

describe('partIdentity / partLabel', () => {
  it('keeps distinct BOM rows and revisions apart', () => {
    const r5 = chainNode(
      'a',
      ['*U'],
      virtualPart('PIPE', { rowKey: 'r5' }),
      'bom',
    )
    const r4 = chainNode(
      'b',
      ['*U'],
      virtualPart('PIPE', { rowKey: 'r4' }),
      'bom',
    )
    const revA = chainNode('c', ['*U'], itemPart('X'), 'handle')
    const revBPart = { ...itemPart('X'), itemId: 'item-X-B' }
    const revB = chainNode('d', ['*U'], revBPart, 'handle')
    expect(partIdentity(r5)).toBe('bom:r5')
    expect(partIdentity(r4)).toBe('bom:r4')
    expect(partIdentity(r5)).not.toBe(partIdentity(r4))
    expect(partIdentity(revA)).toBe('plm:item-X')
    expect(partIdentity(revB)).toBe('plm:item-X-B')
    expect(partIdentity(nodeOf({ nodeKey: 'e', name: 'e' }))).toBeNull()
  })

  it('labels a virtual part by name and a PLM part by number and name', () => {
    const bom = virtualPart('ISO 657-SQ PIPE', { rowKey: 'r5' })
    const plm = itemPart('10271', 'Stativ f. 3MW rev2 Cyklon')
    expect(partLabel(bom)).toBe('ISO 657-SQ PIPE')
    expect(partLabel(plm)).toBe('10271 Stativ f. 3MW rev2 Cyklon')
  })
})
