// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { z } from 'zod'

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
export interface CadModelNodeBomRowPart {
  kind: 'bomRow'
  name: string
  number: string
  quantity?: string
  rowKey?: string
}

/** The snapshot row a virtual part was derived from, echoed for the viewer. */
export interface CadModelNodeBomRowEcho {
  rowKey?: string
  number: string
  name: string
  quantity?: string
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
   * first, the leaf's own handle last (uppercase hex, no `0x`). Absent on
   * STEP/OCCT manifests and on GLBs written before Phase B2.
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
   * the matcher cannot overrule; `handle` is a deterministic join through the
   * drawing's BOM handle snapshot; `bom` is that same join finding a row with
   * no PLM candidate, so the row itself becomes the virtual part; `auto` is
   * this read's own name guess.
   */
  resolution: 'auto' | 'manual' | 'excluded' | 'unmatched' | 'handle' | 'bom'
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
  const bare = text.startsWith('Handle(') && text.endsWith(')')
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

/**
 * Parse a `*bom.json` snapshot. Returns null for anything that is not a usable
 * schemaVersion 1 document; callers then fall back to name matching, exactly as
 * if the snapshot were absent.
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
      rowKey: typeof row.rowKey === 'string' ? row.rowKey : undefined,
      number: typeof row.number === 'string' ? row.number : '',
      name: typeof row.name === 'string' ? row.name : '',
      quantity: typeof row.quantity === 'string' ? row.quantity : undefined,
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
 * The snapshot row a node belongs to: a row path must be a **prefix** of the
 * node's handle chain (`["499"]` joins `["499","4B0","2519"]`). The longest
 * matching prefix wins; two different rows tying at that length is ambiguous
 * and resolves to null, never to a guess.
 */
export function handleJoinRow(
  nodeHandles: Array<string> | undefined,
  rows: Array<BomSnapshotRow>,
): BomSnapshotRow | null {
  if (!nodeHandles || nodeHandles.length === 0) return null
  let best: BomSnapshotRow | null = null
  let bestLength = 0
  let ambiguous = false
  for (const row of rows) {
    for (const path of row.paths) {
      if (path.length > nodeHandles.length) continue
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
  return ambiguous ? null : best
}

/**
 * The virtual part a joined snapshot row becomes when no BOM candidate answers
 * to it.
 *
 * The row's own cells are the whole identity: it has no item id, master id or
 * revision because it is not a PLM item, and inventing one would put geometry
 * behind a link that leads nowhere. `bomRow` repeats the same cells under the
 * names the viewer renders, so a client can show a virtual part without
 * re-reading the snapshot.
 */
export function bomRowPart(row: BomSnapshotRow): {
  part: CadModelNodeBomRowPart
  bomRow: CadModelNodeBomRowEcho
} {
  return {
    part: {
      kind: 'bomRow',
      name: row.name,
      number: row.number,
      ...(row.quantity !== undefined ? { quantity: row.quantity } : {}),
      ...(row.rowKey !== undefined ? { rowKey: row.rowKey } : {}),
    },
    bomRow: {
      rowKey: row.rowKey,
      number: row.number,
      name: row.name,
      quantity: row.quantity,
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
  /** The item's BOM structure snapshot, or null when it has none. */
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
 * manual/excluded > handle join > name match > unmatched.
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
  if (context.snapshot && handles && handles.length > 0) {
    const row = handleJoinRow(handles, context.snapshot.rows)
    if (row) {
      const matched = matchSnapshotRow(row, context.candidates)
      if (matched) return { part: toNodePart(matched), resolution: 'handle' }
      // The drawing's BOM names a row the PDM does not; the row is the part.
      return { ...bomRowPart(row), resolution: 'bom' }
    }
  }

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
 * The BOM candidate a snapshot row stands for: the row's component name first
 * (the BOM calculator's `Name`/`Component` cell, e.g. `10271`), then its row
 * number cell as the same matcher's fallback. Ambiguity resolves to null, so a
 * handle row never becomes a confident wrong part.
 */
function matchSnapshotRow(
  row: BomSnapshotRow,
  candidates: Array<MatchCandidate>,
): MatchCandidate | null {
  const byName = row.name ? matchNode(row.name, candidates) : null
  if (byName) return byName
  return row.number ? matchNode(row.number, candidates) : null
}
