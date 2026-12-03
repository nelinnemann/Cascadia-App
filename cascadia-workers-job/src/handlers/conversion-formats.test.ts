// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { wantsStlOutput } from './conversion-formats'

describe('wantsStlOutput', () => {
  it('reads a payload without outputFormats as GLB only', () => {
    expect(wantsStlOutput(undefined)).toBe(false)
  })

  it('does not request STL when only GLB is named', () => {
    expect(wantsStlOutput(['glb'])).toBe(false)
  })

  it('requests STL when the job names it with GLB', () => {
    expect(wantsStlOutput(['glb', 'stl'])).toBe(true)
  })

  it('requests STL when only STL is named', () => {
    expect(wantsStlOutput(['stl'])).toBe(true)
  })
})
