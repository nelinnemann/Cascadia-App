// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it } from 'vitest'
import {
  handleJoinRow,
  normalizeHandle,
  parseBomSnapshot,
} from './cad-nodes'
import type { BomSnapshotRow } from './cad-nodes'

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
    expect(snapshot?.rows[1].paths).toEqual([['1EC17']])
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
