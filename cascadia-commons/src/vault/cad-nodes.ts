// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { z } from 'zod'
import type { CadFileStructure } from './file-structure'

/**
 * Naming an assembly model's parts: the shapes and the matcher, with no
 * database behind them.
 *
 * Split from `CadModelNodeService` so the viewer can import these types
 * without the service's `db` import following them into the client bundle â€”
 * the failure mode CLAUDE.md records, where `postgres` ends up in a browser
 * build. It has a second payoff: the matching rules below are the part of
 * this feature most worth testing, and here they are testable as arithmetic
 * rather than against a seeded assembly.
 */

/**
 * A PLM part a model node could be bound to: anything in the assembly's BOM,
 * at any depth.
 *
 * The same set the matcher works from, which is deliberate â€” a person
 * correcting a match should be choosing from what the assembly actually
 * contains, not from every part in the instance. At any depth because a
 * structured GLB flattens to leaf parts, which sit at the bottom of the BOM
 * and not at its first level.
 */
export interface CadModelNodeCandidate {
  itemId: string
  masterId: string
  itemNumber: string
  name: string | null
  itemType: string
  revision: string
  state: string
}

/**
 * A virtual part: a BOM snapshot row of the drawing itself, with no PLM item
 * behind it.
 *
 * Native DWG structure carries rows the PDM does not know - a local solid the
 * assembly's own BOM lists, a subassembly whose item was never linked. The
 * geometry is real and selectable, so it is shown as a part; but no item id,
 * master id or revision is invented for it, and the `kind` tag is what lets a
 * reader tell it from a `CadModelNodeCandidate` without guessing.
 */
/**
 * How the drawing's own BOM classifies a row, as connector 1.3.30 writes it:
 * `local` is a CAD-only part (a `CAD_BOM` line with no PDM item), `library` is
 * a STD-LIB insert whose block record carries the PDM item identity, and `xref`
 * is an external reference. Absent on snapshots older than 1.3.30, where the
 * row's own `name` was all there was to show.
 */
export type CadModelNodeBomRowClass = 'local' | 'library' | 'xref'

export interface CadModelNodeBomRowPart {
  kind: 'bomRow'
  /**
   * The label a client renders for this row. For a `class:"local"` row it is
   * the designation derived from the CAD line's `Size`/`Length` properties
   * (`SHS80x80x4-L3500`); for a `class:"library"` row the PDM item name or
   * number; for `xref` and for snapshots without a class, the row's own name.
   * The derivation is `bomRowDisplayName` and the service sets both this and
   * `name` to it, so a client that only knows `name` still shows the label.
   */
  name: string
  /** The same derived label as `name`, carried explicitly. */
  displayName: string
  number: string
  quantity?: string
  rowKey?: string
  class?: CadModelNodeBomRowClass
  /** `CAD_BOM` line number the row was mapped to, when it was. */
  cadLine?: string
  /** `CAD_BOM` `Source` value (`local`), when the row was mapped to a line. */
  source?: string
  /**
   * The CAD line's properties as strings: `Size`, `Length`, `LengthUnit`,
   * `Type`, `Material`, … Empty when the row mapped to no line.
   */
  properties?: Record<string, string>
  /**
   * The PDM item number the connector resolved the row to (library and
   * resolved xref rows). Displayed as the row's label, not a link: a row only
   * becomes a `handle` part when this number normalises to exactly one BOM
   * candidate (see `matchSnapshotRow`). Without the match the row stays a
   * virtual part, so the label never implies a link the identity did not prove.
   */
  itemNumber?: string
  /** PDM item name the row resolved to, when the connector could look it up. */
  itemName?: string
}

/**
 * The snapshot row a virtual part was derived from, echoed for the viewer.
 *
 * `name` stays the row's own name (what older clients rendered); `displayName`
 * is the derived label the part now carries. The additive class/properties
 * fields are included because a client cannot recompute the label without the
 * snapshot, and on a 224-node model only the ten joined nodes carry an echo.
 */
export interface CadModelNodeBomRowEcho {
  rowKey?: string
  number: string
  name: string
  displayName: string
  quantity?: string
  class?: CadModelNodeBomRowClass
  cadLine?: string
  source?: string
  properties?: Record<string, string>
  itemNumber?: string
  itemName?: string
}

/** One selectable part of an assembly model, resolved as far as it can be. */
export interface CadModelNode {
  /** glTF node name â€” how the viewer addresses this part. */
  nodeKey: string
  /** The part's name as its CAD authored it. */
  name: string
  /** Instance path from the assembly root down to this part. */
  path: Array<string>
  /**
   * DWG handle chain for native DWG node trees: the top-level entity handle
   * first, the leaf's own handle last (uppercase hex, no `0x`). This chain is
   * the node's geometric identity — with the snapshot row it joins, it is the
   * whole proof a native DWG node offers (name is a display label). Absent on
   * STEP/OCCT manifests and on GLBs written before Phase B2; those models keep
   * the name/path matcher.
   */
  handles?: Array<string>
  polygonCount?: number
  /** The PLM part this node is, or null when nothing resolved it. */
  part: CadModelNodeCandidate | CadModelNodeBomRowPart | null
  /**
   * The matched snapshot row when it produced a virtual part (resolution
   * `bom`): the row's identity is echoed so the UI can show number/quantity.
   */
  bomRow?: CadModelNodeBomRowEcho
  /**
   * How `part` was arrived at. `manual` and `excluded` are recorded decisions
   * the matcher cannot overrule. For a native DWG model — one with a BOM
   * snapshot — `handle` is the deterministic join of the node's DWG handle
   * chain to a BOM row whose exact item number resolves to one BOM candidate,
   * and `bom` is that same join finding no proven candidate, so the row itself
   * becomes the virtual part. A native node with no joining row, or with no
   * handle chain, is `unmatched`: there is deliberately no name fallback,
   * because a name is not unique identity. `auto` is the name/path guess, which
   * now exists only for handle-less models (STEP/OCCT and GLBs without a DWG
   * BOM snapshot), the one case with no unique identity to offer.
   */
  resolution: 'auto' | 'manual' | 'excluded' | 'unmatched' | 'handle' | 'bom'
  /**
   * Which BOM snapshot proved a handle/bom resolution: the assembly's own
   * (`assembly`) or a nested item's (`nested`). Absent on name-matched models
   * and on unmatched nodes. Additive: readers that ignore it keep working.
   */
  snapshotSource?: 'assembly' | 'nested'
  /**
   * The nested item whose snapshot produced a `nested` resolution. Absent for
   * `assembly` rows, so a client can tell "this row came from the drawing I
   * opened" apart from "this row came from a subassembly's snapshot".
   */
  snapshotItemId?: string
  /**
   * The PLM part that owns the drawing this node's row came from — the
   * containing xref item for a leaf that is itself a virtual row (`bom`) or an
   * unmatched node under a nested xref. It is a real item with a detail page,
   * so a client can offer "Open" to the containing part even when the leaf has
   * no item of its own. Absent when the node itself is a PLM part (`handle` /
   * `auto` / `manual`) or has no provable owner.
   */
  owner?: CadModelNodeCandidate
}

/**
 * The connector's BOM structure snapshot (`*bom.json`, schemaVersion 1) as far
 * as the node join needs it.
 */
export interface BomSnapshotRow {
  rowKey?: string
  number: string
  name: string
  quantity?: string
  /** Additive in connector 1.3.30; absent on older snapshots. */
  class?: CadModelNodeBomRowClass
  cadLine?: string
  source?: string
  /** CAD line properties (`Size`, `Length`, `LengthUnit`, …), strings only. */
  properties?: Record<string, string>
  /**
   * The PDM item number the connector resolved the row to. This is the row's
   * only identity cell: `matchSnapshotRow` compares it (normalised) to
   * candidate item numbers, and the row's `name`/`number` are display cells
   * that never link a native node to an item.
   */
  itemNumber?: string
  itemName?: string
  /** AcDbFullSubentPath handle chains (uppercase hex, no `0x`). */
  paths: Array<Array<string>>
}

export interface BomSnapshot {
  schemaVersion: number
  sourceFileSha256?: string
  dwgFileName?: string
  rows: Array<BomSnapshotRow>
}

const HANDLE_PATTERN = /^[0-9A-F]{1,16}$/

/** One handle as the snapshot and the GLB manifest write it: uppercase hex. */
export function normalizeHandle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  const bare =
    text.startsWith('Handle(') && text.endsWith(')')
      ? text.slice('Handle('.length, -1)
      : text
  const upper = bare.replace(/^0x/i, '').toUpperCase()
  return HANDLE_PATTERN.test(upper) ? upper : null
}

function normalizePath(path: unknown): Array<string> | null {
  if (!Array.isArray(path)) return null
  const handles = path.map(normalizeHandle)
  return handles.every((handle): handle is string => handle !== null)
    ? handles
    : null
}

/** A non-empty string cell, trimmed; anything else is absent. */
function optionalText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text === '' ? undefined : text
}

/** The row class, only when the snapshot declared one of the three known ones. */
function parseRowClass(value: unknown): CadModelNodeBomRowClass | undefined {
  return value === 'local' || value === 'library' || value === 'xref'
    ? value
    : undefined
}

/**
 * A CAD line's property map, strings only: a snapshot is untrusted input, so a
 * non-string value is dropped rather than coerced, keys are bounded, and the
 * entry count is capped. The connector writes a handful of short cells; a
 * document carrying more than this is malformed, not a bigger BOM line.
 */
const MAX_ROW_PROPERTIES = 64

function parseRowProperties(
  value: unknown,
): Record<string, string> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  const properties: Record<string, string> = {}
  let count = 0
  for (const [key, cell] of Object.entries(value as Record<string, unknown>)) {
    if (count >= MAX_ROW_PROPERTIES) break
    const text = optionalText(cell)
    if (text === undefined || key === '') continue
    properties[key] = text
    count++
  }
  return count > 0 ? properties : undefined
}

/**
 * Parse a `*bom.json` snapshot. Returns null for anything that is not a usable
 * schemaVersion 1 document; a null snapshot means the model has no native DWG
 * BOM identity, so callers keep the handle-less name-matching path exactly as
 * if the drawing had no snapshot.
 *
 * The additive row fields (class, the CAD line properties and the resolved PDM
 * item identity) are optional: older snapshots and partially mapped rows keep
 * working exactly as they did, and a row whose paths are unusable is skipped.
 */
export function parseBomSnapshot(raw: string): BomSnapshot | null {
  let document: unknown
  try {
    document = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof document !== 'object' || document === null) return null
  const record = document as Record<string, unknown>
  if (record.schemaVersion !== 1) return null
  const rawRows = Array.isArray(record.rows) ? record.rows : []
  const rows: Array<BomSnapshotRow> = []
  for (const value of rawRows) {
    if (typeof value !== 'object' || value === null) continue
    const row = value as Record<string, unknown>
    const paths = (Array.isArray(row.paths) ? row.paths : [])
      .map(normalizePath)
      .filter((path): path is Array<string> => path !== null && path.length > 0)
    if (paths.length === 0) continue
    rows.push({
      rowKey: optionalText(row.rowKey),
      number: typeof row.number === 'string' ? row.number : '',
      name: typeof row.name === 'string' ? row.name : '',
      quantity: optionalText(row.quantity),
      class: parseRowClass(row.class),
      cadLine: optionalText(row.cadLine),
      source: optionalText(row.source),
      properties: parseRowProperties(row.properties),
      itemNumber: optionalText(row.itemNumber),
      itemName: optionalText(row.itemName),
      paths,
    })
  }
  if (rows.length === 0) return null
  return {
    schemaVersion: 1,
    sourceFileSha256:
      typeof record.sourceFileSha256 === 'string'
        ? record.sourceFileSha256
        : undefined,
    dwgFileName:
      typeof record.dwgFileName === 'string' ? record.dwgFileName : undefined,
    rows,
  }
}

/**
 * Adapt a DB CAD structure snapshot (schemaVersion 2) to the matcher's
 * schemaVersion-1 row shape, so the handle-join and row→item rules below run
 * on the database snapshot exactly as they ran on the retired `*.bom.json`
 * sidecar. The mapping is mechanical, never a re-derivation:
 *
 * - `occurrencePaths` is the v2 spelling of `paths`;
 * - `class: "external"` is the v2 spelling of `xref` (`library`/`local` keep);
 * - `quantity` is numeric in v2, so it is stringified for the v1 cells;
 * - v2 has no row `number` cell (order is `rowKey` + `parentRowKey`), so the
 *   display-number cell stays empty and the row's own `name`/`label` remain the
 *   identity (a v2 `name` is always non-blank, so the empty `number` never
 *   renders).
 *
 * Returns null when the snapshot carries no joinable rows, so a caller keeps
 * the handle-less name-matching path exactly as if there were no snapshot.
 */
export function fromDbStructure(
  snapshot: CadFileStructure,
): BomSnapshot | null {
  const rows: Array<BomSnapshotRow> = []
  for (const row of snapshot.rows) {
    const paths = row.occurrencePaths
      .map(normalizePath)
      .filter((path): path is Array<string> => path !== null && path.length > 0)
    if (paths.length === 0) continue
    rows.push({
      rowKey: row.rowKey,
      number: '',
      name: row.name,
      quantity: String(row.quantity),
      class: row.class === 'external' ? 'xref' : row.class,
      cadLine: row.cadLine,
      properties: row.properties,
      itemNumber: row.itemNumber,
      itemName: row.itemName,
      paths,
    })
  }
  if (rows.length === 0) return null
  return { schemaVersion: 1, rows }
}

/**
 * The snapshot row a node belongs to: a row path must match the node's handle
 * chain **exactly** (`["499"]` joins `["499"]`, never `["499","4B0"]`).
 *
 * Exactness is load-bearing. A structured xref model contains descendants whose
 * chains begin with the insert's handle; a prefix join made every one of them
 * inherit the insert's part identity, which is why nested nodes all read as the
 * xref they sit under. A deeper chain belongs to the nested drawing: see
 * findXrefAncestorRow and matchNestedSnapshotRow.
 *
 * A null join is the whole answer for a native DWG node: `resolveNodePart`
 * reports it `unmatched` and does not fall back to a name match. The rule is
 * asymmetric with the row→item link on purpose — an ambiguous chain cannot say
 * which row the geometry is, so no row may claim it.
 */
export function handleJoinRow(
  nodeHandles: Array<string> | undefined,
  rows: Array<BomSnapshotRow>,
): BomSnapshotRow | null {
  if (!nodeHandles || nodeHandles.length === 0) return null
  let best: BomSnapshotRow | null = null
  let ambiguous = false
  for (const row of rows) {
    for (const path of row.paths) {
      // Exact only: a deeper chain belongs to a nested drawing, never to the
      // row at its prefix. See findXrefAncestorRow for the nested path.
      if (path.length !== nodeHandles.length) continue
      let matches = true
      for (let index = 0; index < path.length; index++) {
        if (path[index] !== nodeHandles[index]) {
          matches = false
          break
        }
      }
      if (!matches) continue
      if (best === null) {
        best = row
      } else if (row !== best) {
        ambiguous = true
      }
    }
  }
  return ambiguous ? null : best
}

/**
 * The nearest ancestor row that is an xref, whose path is a strict prefix of
 * the node's handle chain. It only points at the nested drawing; it never gives
 * the node an identity. The returned suffix is matched against that item's own
 * snapshot by matchNestedSnapshotRow.
 */
export function findXrefAncestorRow(
  nodeHandles: Array<string> | undefined,
  rows: Array<BomSnapshotRow>,
): { row: BomSnapshotRow; suffix: Array<string> } | null {
  if (!nodeHandles || nodeHandles.length === 0) return null
  let best: BomSnapshotRow | null = null
  let bestLength = 0
  let ambiguous = false
  for (const row of rows) {
    if (row.class !== 'xref') continue
    for (const path of row.paths) {
      if (path.length === 0 || path.length >= nodeHandles.length) continue
      let matches = true
      for (let index = 0; index < path.length; index++) {
        if (path[index] !== nodeHandles[index]) {
          matches = false
          break
        }
      }
      if (!matches) continue
      if (path.length > bestLength) {
        best = row
        bestLength = path.length
        ambiguous = false
      } else if (path.length === bestLength && row !== best) {
        ambiguous = true
      }
    }
  }
  return best && !ambiguous
    ? { row: best, suffix: nodeHandles.slice(bestLength) }
    : null
}

/**
 * The row of a nested item's own snapshot that a nested handle suffix names.
 * Exact, for the same reason handleJoinRow is exact: a longer suffix is deeper
 * geometry inside that row, not the row's own identity. Ambiguity -> null.
 */
export function matchNestedSnapshotRow(
  suffix: Array<string> | undefined,
  rows: Array<BomSnapshotRow>,
): BomSnapshotRow | null {
  if (!suffix || suffix.length === 0) return null
  let best: BomSnapshotRow | null = null
  let ambiguous = false
  for (const row of rows) {
    for (const path of row.paths) {
      if (path.length !== suffix.length) continue
      let matches = true
      for (let index = 0; index < path.length; index++) {
        if (path[index] !== suffix[index]) {
          matches = false
          break
        }
      }
      if (!matches) continue
      if (best === null) {
        best = row
      } else if (row !== best) {
        ambiguous = true
      }
    }
  }
  return ambiguous ? null : best
}

export interface NestedLocalRowMatch {
  row: BomSnapshotRow
  path: Array<string>
}

/**
 * A converter path segment that is only a geometry container below a BOM row:
 * `Solid3D#B55`, or the duplicate-marked `Solid3D#B55#2`. The row path is the
 * insert/component; this trailing container is the solid inside that row.
 */
export function isGeometryContainerName(segment: string): boolean {
  return /^Solid3D#[^/]*$/i.test(segment)
}

/**
 * The **local** row of a nested item's snapshot whose path is a prefix of the
 * nested handle suffix, plus the matched row path.
 *
 * The native converter writes a snapshot row's `paths` as the row's *insert*
 * handle (`["B4B"]`), while a GLB leaf carries the whole instance chain
 * (`["499","B4B","B55"]`: outer xref, insert, Solid3D leaf). After the outer
 * xref is stripped the suffix is `["B4B","B55"]`, one segment longer than the
 * row path. The extra trailing handle is the solid inside that BOM row, not a
 * different part, so local rows match by prefix. Xref rows do NOT use this:
 * their identity must be exact (see matchNestedSnapshotRow), which is what
 * keeps a deeper chain from inheriting an ancestor xref's part.
 *
 * Longest prefix wins; two different local rows tying at that length is
 * ambiguous and returns null, never a guess.
 */
export function matchNestedLocalRowPath(
  suffix: Array<string> | undefined,
  rows: Array<BomSnapshotRow>,
): NestedLocalRowMatch | null {
  if (!suffix || suffix.length === 0) return null
  let best: BomSnapshotRow | null = null
  let bestPath: Array<string> | null = null
  let bestLength = 0
  let ambiguous = false
  for (const row of rows) {
    if (row.class !== 'local') continue
    for (const path of row.paths) {
      if (path.length === 0 || path.length > suffix.length) continue
      let matches = true
      for (let index = 0; index < path.length; index++) {
        if (path[index] !== suffix[index]) {
          matches = false
          break
        }
      }
      if (!matches) continue
      if (path.length > bestLength) {
        best = row
        bestPath = path
        bestLength = path.length
        ambiguous = false
      } else if (path.length === bestLength && row !== best) {
        ambiguous = true
      }
    }
  }
  return best && bestPath && !ambiguous ? { row: best, path: bestPath } : null
}

/** Row-only form of {@link matchNestedLocalRowPath}. */
export function matchNestedLocalRow(
  suffix: Array<string> | undefined,
  rows: Array<BomSnapshotRow>,
): BomSnapshotRow | null {
  return matchNestedLocalRowPath(suffix, rows)?.row ?? null
}

/**
 * A CAD size string reduced to a designation token: `SHS80 X 80 X 4.0` becomes
 * `SHS80x80x4`.
 *
 * The CAD writes the section the way a drawing calls it — uppercase, spaced
 * around the `X`, with a trailing `.0` on whole-millimetre thicknesses. All
 * three add nothing to the identity, so they are removed; a real decimal
 * (`3.2`) is left alone. Uppercasing keeps `sHs` and `SHS` one token, and the
 * `×` multiplication sign is folded with `X` for the same reason. A string that
 * is blank after trimming is not a size.
 */
export function normalizeSizeDesignation(value: unknown): string {
  if (typeof value !== 'string') return ''
  const compact = value
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/[X×]/g, 'x')
  if (compact === '') return ''
  // Drop `.0` from a whole dimension token only: `80.0` -> `80`, `3.2` stays.
  return compact.replace(/(\d+)\.0(?=x|$)/g, '$1')
}

/**
 * Standard families whose row names are generic designations rather than a
 * part's own name: `ISO 657-SQ PIPE`, `EN 10217-7`, `ASTM A36`. A row named
 * that way is identified by its `Size` instead; `Isolator`, `SHS-CF-…` and
 * `Pipe-EN-…` are part names and must not match.
 */
const GENERIC_STANDARD_FAMILY = /^(?:ISO|EN|DIN|ANSI|ASTM|JIS|BS|NF|UNI)\b/i

/** Whether a row name is a bare standard-family designation (not a part name). */
export function isGenericStandardName(name: unknown): boolean {
  return typeof name === 'string' && GENERIC_STANDARD_FAMILY.test(name.trim())
}

/**
 * A CAD property value as a length: trimmed, with numeric values stripped of
 * trailing zero padding (`10.000000` → `10`, `1928.0` → `1928`, `1.50` → `1.5`).
 * A non-numeric value is not a length and yields null, so a descriptive cell is
 * never printed as a designation.
 */
export function normalizeLengthValue(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) return trimmed.replace(/^0+(?=\d)/, '')
  if (/^\d+\.\d+$/.test(trimmed)) {
    return trimmed.replace(/0+$/, '').replace(/\.$/, '')
  }
  return null
}

/**
 * Every cut length a row carries, as label suffixes.
 *
 * Connector 1.3.30+ puts a part's length where the part itself keeps it: a
 * CAD-only line has `Length`, a STD-LIB profile exposes its per-instance
 * `ProfileLength`; the item-level profiles can carry both. So the rule is
 * generic — every numeric property whose key contains `Length`, except the
 * `*Unit` companions, becomes `-L<value>`. A unit comes from the matching
 * `<key>Unit` property and is appended only when it is not the implicit
 * millimetre; values are never converted. One suffix per distinct value, in
 * stable property order, so a row that repeats a length cannot show `-L10-L10`.
 */
export function bomRowLengthSuffixes(
  properties: Record<string, string> | undefined,
): Array<string> {
  if (properties === undefined) return []
  const units = new Map<string, string>()
  for (const [key, value] of Object.entries(properties)) {
    if (!/unit$/i.test(key)) continue
    const unit = value.trim()
    if (unit !== '') {
      units.set(key.slice(0, -'Unit'.length).toLowerCase(), unit)
    }
  }
  const suffixes: Array<string> = []
  const seen = new Set<string>()
  for (const [key, value] of Object.entries(properties)) {
    if (!/length/i.test(key) || /unit$/i.test(key)) continue
    const normalized = normalizeLengthValue(value)
    if (normalized === null || seen.has(normalized)) continue
    seen.add(normalized)
    const unit = units.get(key.toLowerCase()) ?? ''
    const unitSuffix = unit !== '' && unit.toLowerCase() !== 'mm' ? unit : ''
    suffixes.push(`-L${normalized}${unitSuffix}`)
  }
  return suffixes
}

/** Case-insensitive property read; CAD property keys are written PascalCase. */
function propertyValue(
  properties: Record<string, string> | undefined,
  name: string,
): string {
  if (properties === undefined) return ''
  for (const [key, value] of Object.entries(properties)) {
    if (key.toLowerCase() === name.toLowerCase()) return value.trim()
  }
  return ''
}

/**
 * Whether a row is a profile or pipe — the only rows whose label carries the
 * cut length. A fastener, nut, washer or flange already encodes its length in
 * its item number (`M5x10`, `DN80x2`); appending the same number again would
 * print it twice. The three signs, in order:
 *
 * 1. a `ProfileLength*` property: exactly what the STD-LIB profiles/pipes
 *    expose as their per-instance length;
 * 2. `Category: "Profiles"`: the CAD_BOM line of a profile whose length key is
 *    the plain `Length`;
 * 3. the local-row base fell back from a generic standard designation to the
 *    normalised `Size` (10271's `ISO 657-…` rows): those are profile/pipe rows
 *    in the older CAD_BOM shape, carrying only `Size`/`Length`/`LengthUnit`.
 */
export function isProfileOrPipeRow(
  properties: Record<string, string> | undefined,
): boolean {
  if (properties === undefined) return false
  for (const key of Object.keys(properties)) {
    if (/profilelength/i.test(key)) return true
  }
  return propertyValue(properties, 'Category').toLowerCase() === 'profiles'
}

/**
 * The label a joined BOM snapshot row shows.
 *
 * - `class:"local"` — a CAD-only part. A row named with a bare standard-family
 *   designation (`ISO 657-SQ PIPE`) is identified by its normalised `Size`
 *   (`SHS80x80x4`); any other row keeps its CAD component name
 *   (`SHS-CF-80x80x4`, `Pipe-EN-10217-7-88.9x2`, `L-EN-10056-1-80x80x8`,
 *   `Elbow-EN-10253-4-90-DN80x2`). A profile/pipe row then appends its cut
 *   lengths (`-L3500`, `-L500`, `-L1250`); other rows do not.
 * - `class:"library"` — a STD-LIB part with an explicit PDM identity: the PDM
 *   item number (then item name, then row name). A library profile/pipe appends
 *   its lengths too; a bolt/washer/nut keeps its plain item number, which
 *   already carries the length. Displaying the identity does not create a link:
 *   the row still resolves to `bom` unless its exact `itemNumber` normalises to
 *   exactly one candidate (see `matchSnapshotRow`).
 * - `xref`, or a snapshot that predates the class field: the row's own name, as
 *   before. An unknown class is not guessed at either.
 *
 * Length values are the raw cells (normalised only for zero padding), never a
 * converted or fabricated number — a label has to say what the drawing says.
 */
export function bomRowDisplayName(row: BomSnapshotRow): string {
  const name = row.name.trim()
  const number = row.number.trim()
  const fallback = name !== '' ? name : number
  const properties = row.properties

  if (row.class === 'local') {
    const genericName = isGenericStandardName(name)
    const sizeBase = genericName
      ? normalizeSizeDesignation(properties?.Size)
      : ''
    const base = sizeBase !== '' ? sizeBase : name !== '' ? name : number
    // Qualification 3: the generic designation was resolved to a Size, so the
    // row is a profile/pipe even though it has no ProfileLength/Category.
    const qualifies = isProfileOrPipeRow(properties) || sizeBase !== ''
    return qualifies
      ? `${base}${bomRowLengthSuffixes(properties).join('')}`
      : base
  }

  if (row.class === 'library') {
    const itemNumber = row.itemNumber?.trim() ?? ''
    const itemName = row.itemName?.trim() ?? ''
    const base =
      itemNumber !== '' ? itemNumber : itemName !== '' ? itemName : fallback
    return isProfileOrPipeRow(properties)
      ? `${base}${bomRowLengthSuffixes(properties).join('')}`
      : base
  }

  return fallback
}

/**
 * The virtual part a joined snapshot row becomes when no BOM candidate answers
 * to it.
 *
 * The row's own cells are the whole identity: it has no item id, master id or
 * revision because it is not a PLM item, and inventing one would put geometry
 * behind a link that leads nowhere. `name` and `displayName` are the derived
 * label (`bomRowDisplayName`); the raw row name stays in `bomRow` for clients
 * that showed it before, and the additive class/properties cells travel with
 * it so the viewer can explain the label without re-reading the snapshot.
 */
export function bomRowPart(row: BomSnapshotRow): {
  part: CadModelNodeBomRowPart
  bomRow: CadModelNodeBomRowEcho
} {
  const displayName = bomRowDisplayName(row)
  const properties =
    row.properties !== undefined && Object.keys(row.properties).length > 0
      ? row.properties
      : undefined
  return {
    part: {
      kind: 'bomRow',
      name: displayName,
      displayName,
      number: row.number,
      ...(row.quantity !== undefined ? { quantity: row.quantity } : {}),
      ...(row.rowKey !== undefined ? { rowKey: row.rowKey } : {}),
      ...(row.class !== undefined ? { class: row.class } : {}),
      ...(row.cadLine !== undefined ? { cadLine: row.cadLine } : {}),
      ...(row.source !== undefined ? { source: row.source } : {}),
      ...(properties !== undefined ? { properties } : {}),
      ...(row.itemNumber !== undefined ? { itemNumber: row.itemNumber } : {}),
      ...(row.itemName !== undefined ? { itemName: row.itemName } : {}),
    },
    bomRow: {
      rowKey: row.rowKey,
      number: row.number,
      name: row.name,
      displayName,
      quantity: row.quantity,
      ...(row.class !== undefined ? { class: row.class } : {}),
      ...(row.cadLine !== undefined ? { cadLine: row.cadLine } : {}),
      ...(row.source !== undefined ? { source: row.source } : {}),
      ...(properties !== undefined ? { properties } : {}),
      ...(row.itemNumber !== undefined ? { itemNumber: row.itemNumber } : {}),
      ...(row.itemName !== undefined ? { itemName: row.itemName } : {}),
    },
  }
}

/**
 * Which node a write is about.
 *
 * In the body rather than the path, though `â€¦/cad-nodes/:nodeKey` reads
 * better. A node key is an instance path â€” `TDJ-25/ARM-ASSY/BRACKET` â€” so as a
 * path segment it has to arrive percent-encoded, and `%2F` inside a segment is
 * exactly what a reverse proxy is liable to normalize back into a separator on
 * the way through. That failure is a 404 on some deployments and not others,
 * which is the worst kind to own.
 */
const nodeKeySchema = z.object({
  nodeKey: z.string().min(1),
})

export const setNodeLinkSchema = nodeKeySchema.extend({
  /**
   * The part to bind the node to. `null` records "this is deliberately not a
   * BOM part" â€” a fixture, a weld bead â€” which is a different statement from
   * clearing the link, and suppresses the automatic match.
   */
  partItemId: z.string().uuid().nullable(),
})

export const resetNodeLinkSchema = nodeKeySchema

/** A BOM child, plus the two strings a node name could name it by. */
export interface MatchCandidate extends CadModelNodeCandidate {
  normalizedNumber: string
  normalizedName: string
}

/** File extensions CAD tools append to a part name, stripped before matching. */
const CAD_NAME_SUFFIXES = [
  '.sldprt',
  '.sldasm',
  '.prt',
  '.asm',
  '.ipt',
  '.iam',
  '.catpart',
  '.catproduct',
  '.f3d',
  '.step',
  '.stp',
  '.x_t',
  '.fcstd',
]

/**
 * A CAD name reduced to what is worth comparing: lowercased, stripped of the
 * tool's file extension, with spaces, underscores and slashes folded to
 * hyphens.
 *
 * Slashes are in that list because a filename cannot hold one, so a CAD tool
 * substitutes: SolidWorks writes `HSHCS ASME B18.3 - 10-24 UNC x 1_2 â€¦` for a
 * part the BOM calls `â€¦ x 1/2 â€¦`, and the fraction in a fastener description
 * is exactly where this bites. Measured on the robot arm's top-level model:
 * 40 of its 225 parts were unmatched on this alone, all of them hardware whose
 * item number carries a fraction. Folding both to the same token is safe in a
 * way a looser rule would not be â€” the substitution is forced, so a name
 * derived from a filename never legitimately contains the character it
 * replaced.
 *
 * Otherwise deliberately not aggressive. Stripping a trailing `-1` would fold
 * occurrence suffixes together, which is tempting until you notice that
 * `TDJ-25-1042` ends in digits too â€” and in a PLM a confidently wrong link is
 * worse than an absent one, because nothing about it looks wrong on the way to
 * the wrong part's detail page.
 */
export function normalizeCadName(raw: string): string {
  let name = raw.trim().toLowerCase()
  for (const suffix of CAD_NAME_SUFFIXES) {
    if (name.endsWith(suffix)) {
      name = name.slice(0, -suffix.length)
      break
    }
  }
  return name
    .replace(/[\s_/\\]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')
}

/**
 * Build a candidate from a BOM child's identity fields.
 *
 * `name` is accepted as null *or* undefined because the two shapes an item
 * arrives in disagree: `PersistedItem` leaves it optional while `BOMTreeNode`
 * nulls it. Normalized to null on the way in, so the matcher sees one thing.
 */
export function toMatchCandidate(target: {
  id: string
  masterId: string
  itemNumber: string
  name?: string | null
  itemType: string
  revision: string
  state: string
}): MatchCandidate {
  return {
    itemId: target.id,
    masterId: target.masterId,
    itemNumber: target.itemNumber,
    name: target.name ?? null,
    itemType: target.itemType,
    revision: target.revision,
    state: target.state,
    normalizedNumber: normalizeCadName(target.itemNumber),
    normalizedName: normalizeCadName(target.name ?? ''),
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The BOM child a node name refers to, or null when nothing does â€” or when
 * more than one thing does.
 *
 * Only a **handle-less** model reaches this matcher: STEP/OCCT and any GLB
 * written without a DWG BOM snapshot. Those models carry no chain and no row,
 * so a name is all the identity on offer. A native DWG node is resolved by its
 * handle chain plus the joined row's exact item number and never by name (see
 * `resolveNodePart`), because two parts can share a label and the geometry does
 * not say which one it is.
 *
 * Tried in descending order of how much a match proves: an item number is a
 * near-certain identity, a name a likely one, and an item number appearing as
 * a whole token inside a longer CAD name (`TDJ-25-1042_rev_b`) a plausible
 * one. Ambiguity at the winning tier resolves to null rather than to a coin
 * flip, because the two outcomes do not cost the same: an unmatched node reads
 * as unmatched and someone links it, while a wrongly matched one quietly sends
 * people to the wrong part.
 */
export function matchNode(
  nodeName: string,
  candidates: Array<MatchCandidate>,
): MatchCandidate | null {
  const normalized = normalizeCadName(nodeName)
  if (!normalized) return null

  const tiers: Array<(candidate: MatchCandidate) => boolean> = [
    (c) => c.normalizedNumber !== '' && c.normalizedNumber === normalized,
    (c) => c.normalizedName !== '' && c.normalizedName === normalized,
    (c) =>
      c.normalizedNumber !== '' &&
      // Whole-token containment only: `TDJ-25-104` must not match inside
      // `TDJ-25-1042`, which a bare `includes` would happily let it do.
      new RegExp(`(^|-)${escapeRegExp(c.normalizedNumber)}(-|$)`).test(
        normalized,
      ),
  ]

  for (const matches of tiers) {
    const hits = candidates.filter(matches)
    if (hits.length > 1) return null
    const hit = hits[0]
    if (hit) return hit
  }

  return null
}

/**
 * The BOM child a node stands for, considering the instance path it sits at.
 * Like `matchNode`, this is the handle-less path: a native DWG node with a BOM
 * snapshot is never resolved by the path either.
 *
 * `matchNode` alone is enough only when the exporter names the leaf after the
 * part, which SolidWorks does and FreeCAD does not: FreeCAD names the *solid*,
 * so the same assembly arrives as `Tube`, `Plate`, `Gusset`, `Lid` â€” and the
 * part number sits one level up, in `PUC-1411 Handle Loop, ...`. Measured on
 * the demo cart, matching the leaf alone resolved 0 of PUC-1400's 58 nodes
 * while every one of them had its number in the path.
 *
 * So: the leaf first, because it is the most specific thing on offer, then
 * outward through the enclosing segments. **Nearest first**, and stopping at
 * the first hit â€” an outer segment is an ancestor assembly, and matching one
 * of those would file the geometry under its container instead of itself,
 * which is a wrong answer rather than a missing one.
 */
export function matchNodeInPath(
  path: Array<string>,
  nodeName: string,
  candidates: Array<MatchCandidate>,
): MatchCandidate | null {
  const direct = matchNode(nodeName, candidates)
  if (direct) return direct

  for (let i = path.length - 1; i >= 0; i--) {
    const segment = path[i]
    // The last segment is normally the leaf name, already tried above.
    if (segment === undefined || segment === nodeName) continue
    const hit = matchNode(segment, candidates)
    if (hit) return hit
  }

  return null
}

/** How a node's part was arrived at. Mirrors `CadModelNode.resolution`. */
export type CadModelNodeResolution = CadModelNode['resolution']

/** The manifest fields that resolving one node needs. */
export interface CadModelNodeSource {
  nodeKey: string
  name: string
  path: Array<string>
  handles?: Array<string>
}

/** What resolving the nodes of one assembly consults, built once per read. */
export interface CadModelNodeResolutionContext {
  /** The assembly's BOM children, flattened to any depth. */
  candidates: Array<MatchCandidate>
  /** Recorded decisions for this assembly; `null` records "not a part". */
  overrides: Map<string, string | null>
  /**
   * The item's BOM structure snapshot, or null when it has none.
   *
   * This is the model's identity switch: non-null means a native DWG model,
   * where only the DWG handle chain and the joined row's exact item number may
   * resolve a node. Null (STEP/OCCT, or a GLB without a snapshot) keeps the
   * handle-less name/path matcher.
   */
  snapshot: BomSnapshot | null
  /** `candidates` by master id, so an override is one lookup and not a scan. */
  byMaster: Map<string, MatchCandidate>
}

/** What one node is, and the row identity when it is a virtual part. */
export interface CadModelNodePartResolution {
  part: CadModelNodeCandidate | CadModelNodeBomRowPart | null
  bomRow?: CadModelNodeBomRowEcho
  resolution: CadModelNodeResolution
}

/**
 * Build the context every node of one read resolves against.
 *
 * `byMaster` is derived here rather than per node so a manifest with hundreds
 * of parts stays linear; `candidates` is deduplicated by master id upstream, so
 * the map cannot drop a part the array carries.
 */
export function createNodeResolutionContext(input: {
  candidates: Array<MatchCandidate>
  overrides: Map<string, string | null>
  snapshot: BomSnapshot | null
}): CadModelNodeResolutionContext {
  return {
    ...input,
    byMaster: new Map(
      input.candidates.map((candidate) => [candidate.masterId, candidate]),
    ),
  }
}

/**
 * What a node is, in the order the reader trusts its answers:
 * manual/excluded > handle join > name match (handle-less only) > unmatched.
 *
 * Which identity the reader may use depends on the model. A **native DWG
 * model** is one whose BOM snapshot exists (`context.snapshot !== null`); for
 * it the only proofs are the DWG handle chain and the joined row's exact PDM
 * item number:
 *
 * - a node with a chain that joins a row whose `itemNumber` resolves to
 *   exactly one candidate is `handle`;
 * - the same join with no item number (or none that resolves to exactly one
 *   candidate) is `bom` — the row is the part, its own virtual identity;
 * - a chain that joins no row, an ambiguous join, or a node with no chain is
 *   `unmatched`. It never falls through to the name matcher: a name is a
 *   display label, not unique identity, and a name-matched node would be a
 *   confident answer to a question the drawing did not answer.
 *
 * A model with **no snapshot** (STEP/OCCT, a GLB written without a DWG BOM
 * snapshot) has no unique identity to offer, so the name/path matcher still
 * applies there and yields `auto`. `manual` and `excluded` outrank both paths.
 *
 * Extracted from `CadModelNodeService` so the rule - including the virtual
 * part a row becomes when no candidate answers to it - is testable as
 * arithmetic rather than against a seeded assembly. The service supplies the
 * database-backed inputs; nothing here reads or writes a database.
 */
export function resolveNodePart(
  node: CadModelNodeSource,
  context: CadModelNodeResolutionContext,
): CadModelNodePartResolution {
  if (context.overrides.has(node.nodeKey)) {
    const overriddenMaster = context.overrides.get(node.nodeKey) ?? null

    // A recorded "not a part" is a decision, and outranks any join.
    if (overriddenMaster === null) return { part: null, resolution: 'excluded' }

    const linked = context.byMaster.get(overriddenMaster)
    // An override naming a part this assembly's BOM no longer carries is
    // reported unmatched rather than resolved anyway, so the read cannot
    // claim a structure the BOM contradicts.
    return linked
      ? { part: toNodePart(linked), resolution: 'manual' }
      : { part: null, resolution: 'unmatched' }
  }

  const handles = node.handles
  if (context.snapshot) {
    // Native DWG model: only the handle chain joins a row, and only the row's
    // exact item number links that row to a PDM item. Names were deliberately
    // removed from this path; an unmatched node is the honest answer.
    if (!handles || handles.length === 0) {
      return { part: null, resolution: 'unmatched' }
    }
    const row = handleJoinRow(handles, context.snapshot.rows)
    if (!row) return { part: null, resolution: 'unmatched' }

    const matched = matchSnapshotRowCandidate(row, context.candidates)
    if (matched) return { part: toNodePart(matched), resolution: 'handle' }
    // The drawing's BOM has a row the PDM does not prove by exact item number;
    // the row is the part, never a name-guessed item behind it.
    return { ...bomRowPart(row), resolution: 'bom' }
  }

  // Handle-less model (STEP/OCCT, or a GLB without a DWG BOM snapshot): there
  // is no chain to join, so the name/path matcher is all the identity offered.
  const matched = matchNodeInPath(node.path, node.name, context.candidates)
  return matched
    ? { part: toNodePart(matched), resolution: 'auto' }
    : { part: null, resolution: 'unmatched' }
}

/**
 * A candidate as the wire carries it: its identity, without the normalized
 * strings the matcher compares on. Those are an implementation detail of
 * matching and would only invite a client to match on its own.
 */
export function toNodePart(candidate: MatchCandidate): CadModelNodeCandidate {
  return {
    itemId: candidate.itemId,
    masterId: candidate.masterId,
    itemNumber: candidate.itemNumber,
    name: candidate.name,
    itemType: candidate.itemType,
    revision: candidate.revision,
    state: candidate.state,
  }
}

/**
 * The BOM candidate a snapshot row proves, by **exact item number only**.
 *
 * The row's `itemNumber` is the connector's own resolution of the CAD
 * component to an item (a STD-LIB block record, or a resolved xref), so it is
 * the only row cell that carries item identity. It is normalised exactly as a
 * candidate's `normalizedNumber` is (`normalizeCadName`), and exactly one
 * candidate must match:
 *
 * - zero candidates: the PDM does not carry that item;
 * - more than one: the item number is duplicated in the BOM (the `10217`
 *   situation, where duplicate item rows would otherwise pick a coin-flip);
 * - an empty or normalisation-empty number: nothing to compare.
 *
 * The last three all resolve to null, and the caller then shows the row itself
 * (`resolution:"bom"`). The row's `name` and `number` are display cells and are
 * never compared here: name matching is what this rule removed from the native
 * DWG path, because one label can describe two different parts while the
 * drawing's row is one concrete entity.
 */
export function matchSnapshotRowCandidate(
  row: BomSnapshotRow,
  candidates: Array<MatchCandidate>,
): MatchCandidate | null {
  const itemNumber = row.itemNumber?.trim() ?? ''
  if (itemNumber === '') return null
  const normalized = normalizeCadName(itemNumber)
  if (normalized === '') return null
  const hits = candidates.filter(
    (candidate) => candidate.normalizedNumber === normalized,
  )
  return hits.length === 1 ? (hits[0] ?? null) : null
}
