// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it } from 'vitest'

import fixtureJson from './fixtures/mechanical-truth.json'
import { isGeometryContainerName } from './cad-nodes'

/**
 * Golden oracle captured from BricsCAD via tools/dump-mechanical-truth.py
 * (PDMIPC bomprops, Mode=3) against the local workspace DWGs on 2026-12-11.
 *
 * The fixture keeps three layers side by side:
 *   nativeRows  — names + source entity handles from the drawing (truth)
 *   snapshotRows— the serialized `<dwg>_bom.json` (work product)
 *   nodes       — the GLB node key, its handle/path chain, the join rule that
 *                 resolves it, and the truth name that must appear in the tree.
 *
 * This is the regression guard for the class of silent unmatched local rows:
 * a local component/body row is serialized under its insert handle, while the
 * GLB leaf key appends the Solid3D geometry container. The rule is
 * geometry-container-suffix, and it must never be satisfied by an ancestor xref.
 */

interface NativeEntity {
  handles: Array<string>
  block: string | null
  external: boolean
}

interface NativeRow {
  number: string | null
  name: string | null
  xref: boolean
  entities: Array<NativeEntity>
}

interface SnapshotRow {
  number: string | null
  name: string | null
  class: string | null
  paths: Array<Array<string>>
}

interface GoldenNode {
  nodeKey: string
  handles: Array<string>
  path: Array<string>
  rule: string
  unmatchedReason?: string
  rowNumber?: string | null
  rowPath?: Array<string>
  snapshotName?: string | null
  snapshotClass?: string | null
  truthOwner?: string
  truthNumber?: string | null
  truthName?: string | null
}

interface GoldenDrawing {
  path: string
  sha256: string
  configuration: string | null
  snapshotRows: Array<SnapshotRow>
  nativeRows: Array<NativeRow>
  instances: Array<{
    component: string
    handle: string
    parameters: Array<unknown>
  }>
  nodes: Array<GoldenNode>
  counts: {
    nodes: number
    matched: number
    unmatched: number
    rules: Record<string, number>
  }
}

interface GoldenTruthDrawing {
  path: string
  sha256: string
  configuration: string | null
  nativeRows: Array<NativeRow>
  instances: Array<{
    component: string
    handle: string
    parameters: Array<unknown>
  }>
}

interface GoldenFixture {
  schema: number
  truthRows: Record<string, GoldenTruthDrawing>
  drawings: Record<string, GoldenDrawing>
}

const fixture = fixtureJson as unknown as GoldenFixture

const rowForPath = (
  rows: Array<NativeRow>,
  path: Array<string>,
): NativeRow | undefined =>
  rows.find((row) =>
    row.entities.some((entity) =>
      entity.handles.some((handle) => path.includes(handle)),
    ),
  )

const classOf = (row: NativeRow): 'local' | 'xref' =>
  row.xref ? 'xref' : 'local'

describe('mechanical truth golden fixture', () => {
  it('contains all six captured drawings and an explicit BOM configuration', () => {
    expect(fixture.schema).toBe(1)
    expect(Object.keys(fixture.drawings).sort()).toEqual([
      '10271',
      '10272',
      '10284',
      '10292',
      '10293',
      'PN-010331',
    ])
    for (const drawing of Object.values(fixture.drawings)) {
      // The native read must be the Include-other (Mode=3) configuration; a
      // missing configuration line would make rows=0 ambiguous.
      expect(drawing.configuration).toMatch(/Mode=present/)
      expect(drawing.configuration).toMatch(/Type=/)
      expect(drawing.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(drawing.path).toMatch(/\.dwg$/i)
    }
    for (const truth of Object.values(fixture.truthRows)) {
      expect(truth.configuration).toMatch(/Mode=present/)
    }
  })

  it('maps every snapshot row name/handle/type to the native drawing row exactly', () => {
    for (const [drawingName, drawing] of Object.entries(fixture.drawings)) {
      const truth = fixture.truthRows[drawingName]!
      expect(truth, `${drawingName} truth rows`).toBeDefined()
      for (const snapshotRow of drawing.snapshotRows) {
        const nativeRow = rowForPath(truth.nativeRows, snapshotRow.paths[0]!)
        expect(
          nativeRow,
          `${drawingName} ${snapshotRow.name} ${snapshotRow.paths}`,
        ).toBeDefined()
        expect(nativeRow!.name, `${drawingName} ${snapshotRow.paths}`).toBe(
          snapshotRow.name,
        )
        expect(classOf(nativeRow!), `${drawingName} ${snapshotRow.paths}`).toBe(
          snapshotRow.class,
        )
      }
    }
  })

  it('keeps the local instance names and handles from the BricsCAD component truth', () => {
    const truth = fixture.truthRows['10271']!
    expect(truth.instances.length).toBeGreaterThan(0)
    for (const instance of truth.instances) {
      expect(
        truth.nativeRows.some((row) => row.name === instance.component),
        `instance 10271 ${instance.component}`,
      ).toBe(true)
      expect(
        truth.nativeRows.some((row) =>
          row.entities.some((entity) =>
            entity.handles.includes(instance.handle),
          ),
        ),
        `instance handle 10271 ${instance.handle}`,
      ).toBe(true)
    }
  })

  it('resolves only local geometry-container suffixes at the same item level', () => {
    for (const [drawingName, drawing] of Object.entries(fixture.drawings)) {
      for (const node of drawing.nodes) {
        if (node.rule !== 'geometry-container-suffix') continue
        expect(
          node.rowPath,
          `${drawingName} ${node.nodeKey} row path`,
        ).toBeDefined()
        expect(node.handles.slice(0, node.rowPath!.length)).toEqual(
          node.rowPath,
        )
        const extraPath = node.path.slice(node.rowPath!.length)
        expect(extraPath.length).toBeGreaterThan(0)
        expect(
          extraPath.every((segment) => isGeometryContainerName(segment)),
          `${drawingName} ${node.nodeKey} extra path ${extraPath.join('/')}`,
        ).toBe(true)
      }
    }
  })

  it('reports names per drawing exactly as the native rows name them', () => {
    for (const [drawingName, drawing] of Object.entries(fixture.drawings)) {
      for (const node of drawing.nodes) {
        if (node.rule === 'unmatched') {
          expect(
            node.truthName,
            `${drawingName} ${node.nodeKey}`,
          ).toBeUndefined()
          continue
        }
        expect(node.truthName, `${drawingName} ${node.nodeKey}`).toBeTruthy()
        expect(node.snapshotName, `${drawingName} ${node.nodeKey}`).toBe(
          node.truthName,
        )
        // The truth row's own handle must be in the row path the node matched.
        const truthRow = fixture.truthRows[
          node.truthOwner ?? drawingName
        ]?.nativeRows.find((row) => row.number === node.truthNumber)
        if (truthRow && node.truthOwner === drawingName) {
          expect(
            truthRow.entities.some((entity) =>
              entity.handles.some((handle) => node.rowPath!.includes(handle)),
            ),
            `${drawingName} ${node.nodeKey} truth handle`,
          ).toBe(true)
        }
      }
    }
  })

  it('covers 10271 exactly: 34 local names and 13 genuinely unnamed solids', () => {
    const drawing = fixture.drawings['10271']!
    expect(drawing.counts).toEqual({
      nodes: 47,
      matched: 34,
      unmatched: 13,
      rules: { 'geometry-container-suffix': 34, unmatched: 13 },
    })
    const matchedNames = new Set(
      drawing.nodes
        .filter((node) => node.rule !== 'unmatched')
        .map((node) => node.truthName),
    )
    expect([...matchedNames].sort()).toEqual(
      ['ISO 657-RECT PIPE', 'ISO 657-SQ PIPE'].sort(),
    )
    const unmatched = drawing.nodes.filter((node) => node.rule === 'unmatched')
    expect(unmatched.map((node) => node.nodeKey).sort()).toEqual(
      [
        'Solid3D#825',
        'Solid3D#826',
        'Solid3D#827',
        'Solid3D#82E',
        'Solid3D#82F',
        'Solid3D#830',
        'Solid3D#831',
        'Solid3D#835',
        'Solid3D#264B',
        'Solid3D#264C',
        'Solid3D#2658',
        'Solid3D#2659',
        'Solid3D#265A',
      ].sort(),
    )
  })
})
