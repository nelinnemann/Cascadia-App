// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import type {
  CadModelNode,
  CadModelNodeBomRowPart,
  CadModelNodeCandidate,
} from '@cascadia/commons/vault/cad-nodes'

/**
 * Which of a node's two possible `part` shapes it carries.
 *
 * A real part is a PLM item with a number, a revision and a detail page; a
 * virtual part is a row of the drawing's own BOM snapshot, with geometry but no
 * item behind it. Only the virtual shape declares `kind`, so the check is
 * structural (`in`) rather than a discriminant on both shapes.
 *
 * These live here instead of next to the types in `@cascadia/commons` because
 * that module also carries the link-request zod schemas — an API-side
 * dependency the viewer has no use for — and because the two shapes are a wire
 * format this client reads, not a rule the server and the client must share.
 */

export function isBomRowPart(
  part: CadModelNode['part'] | undefined,
): part is CadModelNodeBomRowPart {
  return part !== null && part !== undefined && 'kind' in part
    ? part.kind === 'bomRow'
    : false
}

export function isPlmPart(
  part: CadModelNode['part'] | undefined,
): part is CadModelNodeCandidate {
  return part !== null && part !== undefined && !isBomRowPart(part)
}

/**
 * The text a virtual part shows.
 *
 * `displayName` is the API's derived label (`SHS80x80x4-L3500` for a CAD-only
 * row, the PDM item name for a library row); `name` carries the same value for
 * sockets written before the field existed, and `number` is the last resort so a
 * row can never render blank.
 */
export function bomRowLabel(part: CadModelNodeBomRowPart): string {
  const displayName = part.displayName.trim()
  if (displayName !== '') return displayName
  const name = part.name.trim()
  return name !== '' ? name : part.number
}
