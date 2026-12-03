// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import type { CadOutputFormat } from '@cascadia/api/jobs/definitions/conversion/types'

/**
 * What a payload queued before `outputFormats` existed is read as: GLB only,
 * the format the web viewer renders. STL became opt-in because it costs a
 * second full OCCT tessellation pass and its own vault row.
 */
const BUILTIN_OUTPUT_FORMATS: ReadonlyArray<CadOutputFormat> = ['glb']

/**
 * Whether one CAD conversion job stores an STL next to the GLB.
 *
 * The API resolves `outputFormats` for every request (from the body, or from
 * `CAD_DEFAULT_OUTPUT_FORMATS`) and writes them onto the queued payload, so
 * the handler honours them directly. A payload without the field — queued
 * before it existed, or submitted by a module that does not set it — is read
 * as GLB only.
 */
export function wantsStlOutput(
  formats: ReadonlyArray<CadOutputFormat> | undefined,
): boolean {
  return (formats ?? BUILTIN_OUTPUT_FORMATS).includes('stl')
}
