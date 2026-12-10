// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import {
  CAD_OUTPUT_FORMATS,
  cadJobOutputFormats,
  configuredCadOutputFormats,
  parseCadOutputFormats,
} from './types'

/** Runs `body` with `CAD_DEFAULT_OUTPUT_FORMATS` unset, restoring it after. */
function withUnsetDefault<T>(body: () => T): T {
  const previous = process.env.CAD_DEFAULT_OUTPUT_FORMATS
  delete process.env.CAD_DEFAULT_OUTPUT_FORMATS
  try {
    return body()
  } finally {
    if (previous === undefined) {
      delete process.env.CAD_DEFAULT_OUTPUT_FORMATS
    } else {
      process.env.CAD_DEFAULT_OUTPUT_FORMATS = previous
    }
  }
}

describe('CAD conversion output-format defaults', () => {
  it('parses an unset value as GLB only', () => {
    expect(parseCadOutputFormats(undefined)).toEqual(['glb'])
  })

  it('stores GLB only when the deployment states no default', () => {
    withUnsetDefault(() => {
      expect(configuredCadOutputFormats()).toEqual(['glb'])
      expect(cadJobOutputFormats(configuredCadOutputFormats(), false)).toEqual([
        'glb',
      ])
    })
  })

  it('keeps STL opt-in through an explicit glb,stl configuration', () => {
    withUnsetDefault(() => {
      process.env.CAD_DEFAULT_OUTPUT_FORMATS = 'glb,stl'
      expect(configuredCadOutputFormats()).toEqual(['glb', 'stl'])
      expect(cadJobOutputFormats(configuredCadOutputFormats(), false)).toEqual([
        'glb',
        'stl',
      ])
    })
  })

  it('still adds STL when the assembly is decomposed', () => {
    expect(cadJobOutputFormats(['glb'], true)).toEqual(['glb', 'stl'])
  })

  it('names the GLB-only default in its misconfiguration error', () => {
    expect(() => parseCadOutputFormats('gltf')).toThrow(/store GLB only/)
  })

  it('still accepts STL as a convertible format', () => {
    expect(CAD_OUTPUT_FORMATS).toEqual(['glb', 'stl'])
  })
})
