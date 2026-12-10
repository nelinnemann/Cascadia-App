// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it } from 'vitest'
import { displayPrimaryFileId, type FileRecord } from './FileList'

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
      file({ id: 'glb-latest', originalFileName: 'PN.dwg.glb', fileCategory: 'cad_model', isPrimaryModel: true }),
      file({ id: 'glb-old', originalFileName: 'PN.dwg.glb', fileCategory: 'cad_model', isLatestVersion: false }),
      file({ id: 'dwg-v2', originalFileName: 'PN.dwg', fileVersion: 2, fileCategory: 'drawing' }),
      file({ id: 'dwg-v1', originalFileName: 'PN.dwg', fileVersion: 1, fileCategory: 'drawing', isLatestVersion: false }),
    ]

    expect(displayPrimaryFileId(files)).toBe('dwg-v2')
  })

  it('treats DXF as a native model too', () => {
    const files = [
      file({ id: 'step', originalFileName: 'part.step', fileCategory: 'cad_model', isPrimaryModel: true }),
      file({ id: 'dxf', originalFileName: 'part.dxf' }),
    ]

    expect(displayPrimaryFileId(files)).toBe('dxf')
  })

  it('picks the highest version when no native row is flagged latest', () => {
    const files = [
      file({ id: 'dwg-v1', originalFileName: 'PN.dwg', fileVersion: 1, isLatestVersion: false }),
      file({ id: 'dwg-v3', originalFileName: 'PN.dwg', fileVersion: 3, isLatestVersion: false }),
      file({ id: 'dwg-v2', originalFileName: 'PN.dwg', fileVersion: 2, isLatestVersion: false }),
    ]

    expect(displayPrimaryFileId(files)).toBe('dwg-v3')
  })

  it('falls back to the stored primary when the item has no native file', () => {
    const files = [
      file({ id: 'step', originalFileName: 'part.step', fileCategory: 'cad_model', isPrimaryModel: true }),
      file({ id: 'pdf', originalFileName: 'part.pdf', fileCategory: 'drawing' }),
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
