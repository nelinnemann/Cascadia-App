// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it } from 'vitest'
import {
  bomRowPart,
  createNodeResolutionContext,
  handleJoinRow,
  normalizeHandle,
  parseBomSnapshot,
  resolveNodePart,
  toMatchCandidate,
} from './cad-nodes'
import type {
  BomSnapshot,
  BomSnapshotRow,
  CadModelNodeSource,
  MatchCandidate,
} from './cad-nodes'

const row = (
  name: string,
  paths: Array<Array<string>>,
  number = '',
): BomSnapshotRow => ({ name, number, paths })

describe('normalizeHandle', () => {
  it('accepts uppercase hex and the BricsCAD forms', () => {
    expect(normalizeHandle('4B0')).toBe('4B0')
    expect(normalizeHandle('Handle(4B0)')).toBe('4B0')
    expect(normalizeHandle('0x4b0')).toBe('4B0')
  })

  it('rejects anything that is not a handle', () => {
    expect(normalizeHandle('')).toBeNull()
    expect(normalizeHandle('xyz')).toBeNull()
    expect(normalizeHandle(1200)).toBeNull()
    expect(normalizeHandle(undefined)).toBeNull()
  })
})

describe('parseBomSnapshot', () => {
  it('parses schemaVersion 1 and normalises paths', () => {
    const snapshot = parseBomSnapshot(
      JSON.stringify({
        schemaVersion: 1,
        sourceFileSha256: 'AB',
        dwgFileName: '10272.dwg',
        rows: [
          { number: '2', name: '10271', quantity: '1', paths: [['499']] },
          { number: '5', name: '10292', quantity: '5', paths: [['0x1EC17']] },
        ],
      }),
    )
    expect(snapshot?.rows).toHaveLength(2)
    expect(snapshot?.rows[1]?.paths).toEqual([['1EC17']])
    expect(snapshot?.dwgFileName).toBe('10272.dwg')
  })

  it('tolerates malformed, absent or wrong-version snapshots', () => {
    expect(parseBomSnapshot('not json')).toBeNull()
    expect(parseBomSnapshot(JSON.stringify({ schemaVersion: 2, rows: [] }))).toBeNull()
    expect(parseBomSnapshot(JSON.stringify({ schemaVersion: 1, rows: [] }))).toBeNull()
    expect(
      parseBomSnapshot(
        JSON.stringify({
          schemaVersion: 1,
          rows: [{ name: 'x', paths: [['not-a-handle']] }],
        }),
      ),
    ).toBeNull()
  })
})

describe('handleJoinRow', () => {
  const rows = [row('10271', [['499']]), row('sub', [['1EC17', '8A5']])]

  it('joins a depth-1 row by prefix', () => {
    expect(handleJoinRow(['499', '4B0', '2519'], rows)?.name).toBe('10271')
    expect(handleJoinRow(['499'], rows)?.name).toBe('10271')
  })

  it('does not join a chain that only shares a suffix', () => {
    expect(handleJoinRow(['999', '499'], rows)).toBeNull()
  })

  it('prefers the longest matching prefix', () => {
    const nested = [row('parent', [['499']]), row('child', [['499', '4B0']])]
    expect(handleJoinRow(['499', '4B0', '2519'], nested)?.name).toBe('child')
  })

  it('returns null for ambiguous rows at the same depth', () => {
    const ambiguous = [row('a', [['499']]), row('b', [['499']])]
    expect(handleJoinRow(['499', '4B0'], ambiguous)).toBeNull()
  })

  it('returns null for nodes without handles', () => {
    expect(handleJoinRow([], rows)).toBeNull()
    expect(handleJoinRow(undefined, rows)).toBeNull()
  })
})

const nodeOf = (
  name: string,
  options: {
    nodeKey?: string
    handles?: Array<string>
    path?: Array<string>
  } = {},
): CadModelNodeSource => ({
  nodeKey: options.nodeKey ?? `${name}#1`,
  name,
  path: options.path ?? [],
  ...(options.handles ? { handles: options.handles } : {}),
})

const candidateOf = (
  itemNumber: string,
  name: string | null = null,
): MatchCandidate =>
  toMatchCandidate({
    id: `item-${itemNumber}`,
    masterId: `master-${itemNumber}`,
    itemNumber,
    name,
    itemType: 'Part',
    revision: 'A',
    state: 'Released',
  })

const snapshotOf = (rows: Array<BomSnapshotRow>): BomSnapshot => ({
  schemaVersion: 1,
  rows,
})

const rowOf = (
  partial: Partial<BomSnapshotRow> & { name: string },
): BomSnapshotRow => ({
  number: '',
  paths: [['499']],
  ...partial,
})

const contextOf = (input: {
  candidates?: Array<MatchCandidate>
  overrides?: Array<[string, string | null]>
  snapshot?: BomSnapshot | null
}) =>
  createNodeResolutionContext({
    candidates: input.candidates ?? [],
    overrides: new Map(input.overrides ?? []),
    snapshot: input.snapshot ?? null,
  })

describe('bomRowPart', () => {
  it('describes a snapshot row as a virtual part and echoes the row', () => {
    expect(
      bomRowPart({
        rowKey: 'r3',
        number: '10',
        name: 'BRACKET',
        quantity: '2',
        paths: [['499']],
      }),
    ).toEqual({
      part: {
        kind: 'bomRow',
        name: 'BRACKET',
        number: '10',
        quantity: '2',
        rowKey: 'r3',
      },
      bomRow: { rowKey: 'r3', number: '10', name: 'BRACKET', quantity: '2' },
    })
  })

  it('omits the cells the row does not carry', () => {
    const { part } = bomRowPart({ number: '10', name: 'SOLID', paths: [['499']] })
    expect(part).toEqual({ kind: 'bomRow', name: 'SOLID', number: '10' })
    expect('quantity' in part).toBe(false)
    expect('rowKey' in part).toBe(false)
  })
})

describe('resolveNodePart', () => {
  it('turns a joined row with no BOM candidate into a virtual part', () => {
    const result = resolveNodePart(
      nodeOf('Solid3D#4B0', { handles: ['499', '4B0'] }),
      contextOf({
        snapshot: snapshotOf([
          rowOf({
            rowKey: 'r0',
            name: 'LOCAL-1',
            number: '10',
            quantity: '3',
          }),
        ]),
      }),
    )
    expect(result.resolution).toBe('bom')
    expect(result.part).toEqual({
      kind: 'bomRow',
      name: 'LOCAL-1',
      number: '10',
      quantity: '3',
      rowKey: 'r0',
    })
    expect(result.bomRow).toEqual({
      rowKey: 'r0',
      number: '10',
      name: 'LOCAL-1',
      quantity: '3',
    })
  })

  it('keeps a row that names a BOM candidate as a real handle match', () => {
    const result = resolveNodePart(
      nodeOf('10271', { handles: ['499'] }),
      contextOf({
        candidates: [candidateOf('10271', '10271')],
        snapshot: snapshotOf([rowOf({ name: '10271', number: '10271' })]),
      }),
    )
    expect(result.resolution).toBe('handle')
    expect(result.part).toEqual({
      itemId: 'item-10271',
      masterId: 'master-10271',
      itemNumber: '10271',
      name: '10271',
      itemType: 'Part',
      revision: 'A',
      state: 'Released',
    })
    expect(result.bomRow).toBeUndefined()
  })

  it('lets a manual link outrank the row the node joins', () => {
    const linked = candidateOf('X-1', 'X-1')
    const node = nodeOf('Solid3D#4B0', {
      nodeKey: 'Solid3D#4B0#1',
      handles: ['499'],
    })
    const result = resolveNodePart(
      node,
      contextOf({
        candidates: [linked],
        overrides: [[node.nodeKey, linked.masterId]],
        snapshot: snapshotOf([rowOf({ name: 'LOCAL-1' })]),
      }),
    )
    expect(result.resolution).toBe('manual')
    expect(result.part).toMatchObject({ itemNumber: 'X-1' })
    expect(result.bomRow).toBeUndefined()
  })

  it('lets a recorded "not a part" outrank the row too', () => {
    const node = nodeOf('Solid3D#4B0', {
      nodeKey: 'Solid3D#4B0#1',
      handles: ['499'],
    })
    const result = resolveNodePart(
      node,
      contextOf({
        overrides: [[node.nodeKey, null]],
        snapshot: snapshotOf([rowOf({ name: 'LOCAL-1' })]),
      }),
    )
    expect(result.resolution).toBe('excluded')
    expect(result.part).toBeNull()
  })

  it('reports an override whose part has left the BOM as unmatched', () => {
    const node = nodeOf('THING', { nodeKey: 'THING#1' })
    const result = resolveNodePart(
      node,
      contextOf({ overrides: [[node.nodeKey, 'master-gone']] }),
    )
    expect(result.resolution).toBe('unmatched')
    expect(result.part).toBeNull()
  })

  it('keeps the name matcher when the item has no snapshot', () => {
    const candidate = candidateOf('10271', '10271')
    const auto = resolveNodePart(
      nodeOf('10271', { handles: ['499'], path: ['ASSY'] }),
      contextOf({ candidates: [candidate] }),
    )
    expect(auto.resolution).toBe('auto')
    expect(auto.part).toMatchObject({ itemNumber: '10271' })

    const unmatched = resolveNodePart(
      nodeOf('Solid3D#4B0'),
      contextOf({ candidates: [candidate] }),
    )
    expect(unmatched.resolution).toBe('unmatched')
    expect(unmatched.part).toBeNull()
  })

  it('ignores the snapshot for nodes without handle chains', () => {
    const result = resolveNodePart(
      nodeOf('SOLID'),
      contextOf({ snapshot: snapshotOf([rowOf({ name: 'LOCAL-1' })]) }),
    )
    expect(result.resolution).toBe('unmatched')
  })

  it('does not coerce an ambiguous row into a virtual part', () => {
    const result = resolveNodePart(
      nodeOf('Solid3D#4B0', { handles: ['499', '4B0'] }),
      contextOf({
        snapshot: snapshotOf([rowOf({ name: 'A' }), rowOf({ name: 'B' })]),
      }),
    )
    expect(result.resolution).toBe('unmatched')
    expect(result.part).toBeNull()
  })
})
