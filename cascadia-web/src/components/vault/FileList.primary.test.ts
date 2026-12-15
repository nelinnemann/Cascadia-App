// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it } from 'vitest'
import { displayPrimaryFileId, fileListPresentation } from './FileList'
import type { FileRecord } from './FileList'

/**
 * Which row the file list marks `Primary`.
 *
 * The case that made this necessary is PN-010331: its rows carry `isPrimaryModel` on the exported
 * GLB, and the DWG rows carry it nowhere, so a rule keyed on that flag labelled the DWG "Drawing"
 * and the GLB "CAD Model" and marked neither primary — while the workshop opens the DWG.
 */
const file = (overrides: Partial<FileRecord>): FileRecord => ({
  id: 'id',
  itemId: 'item',
  fileName: 'file.dwg',
  originalFileName: 'file.dwg',
  fileSize: 1,
  mimeType: 'application/octet-stream',
  fileVersion: 1,
  isLatestVersion: true,
  isCheckedOut: false,
  checkedOutBy: null,
  uploadedBy: 'user',
  uploadedAt: '2026-12-07T10:00:00.000Z',
  fileCategory: 'drawing',
  isPrimaryModel: false,
  ...overrides,
})

describe('displayPrimaryFileId', () => {
  it('prefers the native DWG over a stored primary on the exported GLB', () => {
    // The exact PN-010331 shape: newest DWG is v2, an older v1 exists, and every GLB row is
    // category cad_model with the primary flag on the latest one.
    const files = [
      file({
        id: 'glb-latest',
        originalFileName: 'PN.dwg.glb',
        fileCategory: 'cad_model',
        isPrimaryModel: true,
      }),
      file({
        id: 'glb-old',
        originalFileName: 'PN.dwg.glb',
        fileCategory: 'cad_model',
        isLatestVersion: false,
      }),
      file({
        id: 'dwg-v2',
        originalFileName: 'PN.dwg',
        fileVersion: 2,
        fileCategory: 'drawing',
      }),
      file({
        id: 'dwg-v1',
        originalFileName: 'PN.dwg',
        fileVersion: 1,
        fileCategory: 'drawing',
        isLatestVersion: false,
      }),
    ]

    expect(displayPrimaryFileId(files)).toBe('dwg-v2')
  })

  it('treats DXF as a native model too', () => {
    const files = [
      file({
        id: 'step',
        originalFileName: 'part.step',
        fileCategory: 'cad_model',
        isPrimaryModel: true,
      }),
      file({ id: 'dxf', originalFileName: 'part.dxf' }),
    ]

    expect(displayPrimaryFileId(files)).toBe('dxf')
  })

  it('picks the highest version when no native row is flagged latest', () => {
    const files = [
      file({
        id: 'dwg-v1',
        originalFileName: 'PN.dwg',
        fileVersion: 1,
        isLatestVersion: false,
      }),
      file({
        id: 'dwg-v3',
        originalFileName: 'PN.dwg',
        fileVersion: 3,
        isLatestVersion: false,
      }),
      file({
        id: 'dwg-v2',
        originalFileName: 'PN.dwg',
        fileVersion: 2,
        isLatestVersion: false,
      }),
    ]

    expect(displayPrimaryFileId(files)).toBe('dwg-v3')
  })

  it('falls back to the stored primary when the item has no native file', () => {
    const files = [
      file({
        id: 'step',
        originalFileName: 'part.step',
        fileCategory: 'cad_model',
        isPrimaryModel: true,
      }),
      file({
        id: 'pdf',
        originalFileName: 'part.pdf',
        fileCategory: 'drawing',
      }),
    ]

    expect(displayPrimaryFileId(files)).toBe('step')
  })

  it('returns null when nothing claims to be the model', () => {
    const files = [file({ id: 'pdf', originalFileName: 'part.pdf' })]

    expect(displayPrimaryFileId(files)).toBeNull()
  })

  it('returns null for an empty list', () => {
    expect(displayPrimaryFileId([])).toBeNull()
  })
})

/**
 * The approved adoption rule: provenance anywhere in the listed set makes the
 * derivative chain authoritative (order and Primary, several Primaries allowed
 * for variants); the fork's native-first rule is only the fallback for a set
 * with no provenance at all. Testing a resolved primary for a link would be
 * wrong — a chain's root carries none by definition.
 */
describe('fileListPresentation', () => {
  it('marks the native root Primary for a native -> STEP -> GLB chain', () => {
    const native = file({
      id: 'native',
      originalFileName: 'PN.dwg',
      fileVersion: 2,
      fileCategory: 'drawing',
    })
    const step = file({
      id: 'step',
      originalFileName: 'PN.step',
      fileCategory: 'cad_model',
      derivativeSourceFileId: 'native',
    })
    const glb = file({
      id: 'glb',
      originalFileName: 'PN.dwg.glb',
      fileCategory: 'cad_model',
      isPrimaryModel: true,
      derivativeSourceFileId: 'step',
    })

    const { orderedFiles, primaryIds } = fileListPresentation([
      glb,
      step,
      native,
    ])

    expect([...primaryIds]).toEqual(['native'])
    expect(orderedFiles[0]?.id).toBe('native')
    expect(orderedFiles.map((row) => row.id).indexOf('native')).toBeLessThan(
      orderedFiles.map((row) => row.id).indexOf('glb'),
    )
  })

  it('does not let a flat-pattern DXF win over the part in a SolidWorks chain', () => {
    const part = file({
      id: 'part',
      originalFileName: 'PN.sldprt',
      fileCategory: 'cad_model',
    })
    const flatPattern = file({
      id: 'flat-dxf',
      originalFileName: 'PN-flat.dxf',
      fileCategory: 'drawing',
    })
    const viewable = file({
      id: 'part-glb',
      originalFileName: 'PN.sldprt.glb',
      fileCategory: 'cad_model',
      isPrimaryModel: true,
      derivativeSourceFileId: 'part',
    })

    const { orderedFiles, primaryIds } = fileListPresentation([
      flatPattern,
      viewable,
      part,
    ])

    expect([...primaryIds]).toEqual(['part'])
    expect(orderedFiles[0]?.id).toBe('part')
  })

  it('keeps several Primaries when several variant roots have provenance', () => {
    const variantA = file({
      id: 'variant-a',
      originalFileName: 'PN-A.dwg',
    })
    const glbA = file({
      id: 'glb-a',
      originalFileName: 'PN-A.dwg.glb',
      isPrimaryModel: true,
      derivativeSourceFileId: 'variant-a',
    })
    const variantB = file({
      id: 'variant-b',
      originalFileName: 'PN-B.dwg',
    })
    const glbB = file({
      id: 'glb-b',
      originalFileName: 'PN-B.dwg.glb',
      isPrimaryModel: true,
      derivativeSourceFileId: 'variant-b',
    })

    const { primaryIds } = fileListPresentation([
      glbA,
      variantB,
      glbB,
      variantA,
    ])

    expect(primaryIds.size).toBe(2)
    expect(primaryIds.has('variant-a')).toBe(true)
    expect(primaryIds.has('variant-b')).toBe(true)
  })

  it('falls back to the fork native-first rule when no row has provenance', () => {
    // The PN-010331 shape: the flag sits on the exported GLB and no row links
    // to its source; the workshop opens the newest DWG, so the list must too.
    const dwg = file({
      id: 'dwg-v2',
      originalFileName: 'PN.dwg',
      fileVersion: 2,
      fileCategory: 'drawing',
    })
    const glb = file({
      id: 'glb',
      originalFileName: 'PN.dwg.glb',
      fileCategory: 'cad_model',
      isPrimaryModel: true,
    })

    const { orderedFiles, primaryIds } = fileListPresentation([glb, dwg])

    expect([...primaryIds]).toEqual(['dwg-v2'])
    expect(orderedFiles[0]?.id).toBe('dwg-v2')
  })

  it('falls back to the stored flag when a legacy item has no native file', () => {
    const step = file({
      id: 'step',
      originalFileName: 'PN.step',
      fileCategory: 'cad_model',
      isPrimaryModel: true,
    })
    const pdf = file({
      id: 'pdf',
      originalFileName: 'PN.pdf',
      fileCategory: 'drawing',
    })

    const { primaryIds } = fileListPresentation([pdf, step])

    expect([...primaryIds]).toEqual(['step'])
  })
})
