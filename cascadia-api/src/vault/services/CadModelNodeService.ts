// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import {
  bomRowPart,
  createNodeResolutionContext,
  findXrefAncestorRow,
  fromDbStructure,
  isGeometryContainerName,
  matchNestedLocalRowPath,
  matchNestedSnapshotRow,
  matchSnapshotRowCandidate,
  parseBomSnapshot,
  resolveNodePart,
  toMatchCandidate,
  toNodePart,
} from '@cascadia/commons/vault/cad-nodes'
import type {
  BomSnapshot,
  BomSnapshotRow,
  CadModelNode,
  CadModelNodeCandidate,
  CadModelNodePartResolution,
  MatchCandidate,
} from '@cascadia/commons/vault/cad-nodes'
import { StorageFactory } from '@/vault/storage/storage-factory'
import { db } from '@/db'
import {
  cadFileStructures,
  cadModelNodeLinks,
  items,
  vaultFiles,
} from '@/db/schema'
import { NotFoundError, ValidationError } from '@/errors'
import { ItemRelationshipService } from '@/items/services/ItemRelationshipService'

/**
 * How deep into the BOM a match will look for the part a model node names.
 *
 * A BOM this deep is a cycle the relationship data should not permit or a
 * structure no assembly model would be navigable for; the walk keeps a visited
 * set as well, so this is the belt rather than the braces.
 */
const MAX_BOM_DEPTH = 24

/**
 * Ceiling on candidates considered for one model.
 *
 * Matching is a string compare per candidate per node, so it is quadratic in a
 * large assembly. Stopping the walk keeps a pathological BOM from making the
 * viewer's first read expensive; the nodes it can no longer resolve report as
 * unmatched, which is the same answer a person gets for a node whose part was
 * never in the BOM.
 */
const MAX_BOM_CANDIDATES = 5000

/**
 * Ceiling on nested BOM snapshots loaded for one model read.
 *
 * A depth-4 xref model can contain several nested drawings; each snapshot is a
 * storage read and a parse. Only xref rows that a node's chain actually reaches
 * are loaded, and this bound keeps a pathological model from turning one viewer
 * poll into hundreds of reads. Nodes beyond the bound stay unmatched (the
 * honest answer) rather than falling back to an ancestor's identity.
 */
const MAX_NESTED_SNAPSHOTS = 24

/**
 * How many nested xref hops one node chain may follow (e.g. the structure
 * 10272 -> 10290 -> 10287 is depth 2). Bounded so a cyclic/malformed chain
 * cannot recurse without end; a chain deeper than this stays unmatched.
 */
const MAX_NESTED_XREF_DEPTH = 4

/**
 * Parsed `*bom.json` snapshots, keyed by vault file identity and content hash.
 * A snapshot is immutable per version, so a process-level cache is safe and
 * avoids re-reading the blob on every viewer poll; nothing is persisted.
 */
const snapshotCache = new Map<string, BomSnapshot | null>()

/**
 * The parts of an assembly's 3D model, and which PLM item each one is.
 *
 * A structured assembly GLB carries a named glTF node per leaf part (see
 * `write_structured_glb` in the CAD converter). That name is whatever the CAD
 * called the part â€” `TDJ-25-1042.SLDPRT`, `Base Bracket`, `bracket_v2` â€” which
 * is a description, not an identity. Turning it into one is this service's
 * whole job, and the identity it may use depends on the model:
 *
 * - a **native DWG model** has a BOM structure snapshot beside the drawing, and
 *   its nodes carry DWG handle chains. There the only proofs are the chain
 *   (which joins the node to a BOM row) and that row's exact item number (which
 *   joins the row to at most one PDM item). A node with no joining row is
 *   unmatched; it is not name-matched, because the drawing has already said
 *   what the geometry is and a label cannot improve on that.
 * - a **handle-less model** (STEP/OCCT, or a GLB written without a snapshot)
 *   has no chain to join, so the name/path matcher is all the identity on offer
 *   and yields `auto`.
 *
 * Matching runs on every read rather than being saved. It costs a string
 * compare per BOM child, and recomputing keeps a model current with a BOM that
 * moves under it â€” a child added this morning is matched this morning. Saved
 * guesses would have gone stale silently instead, and left nothing to
 * distinguish a stale guess from a considered answer. What *is* saved is only
 * the answers people give; see `cadModelNodeLinks`.
 */
export class CadModelNodeService {
  /**
   * The selectable parts of one model file, each resolved to a PLM part.
   *
   * Returns an empty list â€” not an error â€” for a model with no node structure.
   * Every flat GLB is one: a single part, a non-STEP source, or an assembly
   * converted before the structured writer existed. The viewer reads the empty
   * list as "this model cannot be taken apart" and behaves as it always did.
   */
  static async listNodes(
    fileId: string,
    context: { branchId?: string } = {},
  ): Promise<{
    assemblyItemId: string
    nodes: Array<CadModelNode>
    /** What a node may be re-linked to: the assembly's own BOM children. */
    candidates: Array<CadModelNodeCandidate>
  }> {
    const file = await this.requireFile(fileId)

    const manifest = file.cadMetadata?.nodes ?? []
    if (manifest.length === 0) {
      return { assemblyItemId: file.itemId, nodes: [], candidates: [] }
    }

    const assemblyMasterId = await this.requireMasterId(file.itemId)

    const [candidates, overrides, snapshot] = await Promise.all([
      this.bomCandidates(file.itemId, context.branchId),
      this.overridesFor(assemblyMasterId),
      // A snapshot is what makes this read a native DWG identity read. It is
      // only looked for when the manifest actually carries handle chains; a
      // handle-less GLB keeps the name matcher and never pays for the read.
      manifest.some((entry) => (entry.handles?.length ?? 0) > 0)
        ? this.bomSnapshotFor(file.itemId)
        : Promise.resolve(null),
    ])

    const resolution = createNodeResolutionContext({
      candidates,
      overrides,
      snapshot,
    })

    // Nested snapshots are loaded at most once per item for this read, and
    // bounded by MAX_NESTED_SNAPSHOTS. A failed/absent nested snapshot is a
    // null answer, never a reason to fall back to the ancestor's part.
    //
    // The snapshot lives with the OWNER definition, not the design-local usage
    // copy the BOM edge targets, so the owner chain is resolved before the
    // `<dwg>.bom.json` lookup - the same rule the connector follows for files.
    type LoadedNestedSnapshot = { snapshot: BomSnapshot; ownerItemId: string }
    const nestedSnapshots = new Map<
      string,
      Promise<LoadedNestedSnapshot | null>
    >()
    let nestedLookups = 0
    const loadNestedSnapshot = (
      itemId: string,
    ): Promise<LoadedNestedSnapshot | null> => {
      const cached = nestedSnapshots.get(itemId)
      if (cached !== undefined) return cached
      if (nestedLookups >= MAX_NESTED_SNAPSHOTS) return Promise.resolve(null)
      nestedLookups++
      const pending = (async (): Promise<LoadedNestedSnapshot | null> => {
        const ownerItemId = await this.ownerItemIdFor(itemId)
        const ownerSnapshot = await this.bomSnapshotFor(ownerItemId)
        return ownerSnapshot ? { snapshot: ownerSnapshot, ownerItemId } : null
      })().catch(() => null)
      nestedSnapshots.set(itemId, pending)
      return pending
    }

    const nodes = await Promise.all(
      manifest.map(async (entry): Promise<CadModelNode> => {
        const base: CadModelNode = {
          nodeKey: entry.nodeKey,
          name: entry.name,
          path: entry.path,
          ...(entry.handles && entry.handles.length > 0
            ? { handles: entry.handles }
            : {}),
          polygonCount: entry.polygonCount,
          ...resolveNodePart(entry, resolution),
        }

        // A root-snapshot join is the assembly's own proof. Mark the source so
        // the client can tell it from a nested item's snapshot.
        if (
          resolution.snapshot &&
          (base.resolution === 'handle' || base.resolution === 'bom')
        ) {
          base.snapshotSource = 'assembly'
        }

        // No exact root row: if the chain starts under an xref row, this node
        // belongs to that nested drawing. Resolve it against the nested item's
        // own snapshot; no match stays unmatched (never an ancestor's part).
        if (
          resolution.snapshot &&
          base.resolution === 'unmatched' &&
          !resolution.overrides.has(entry.nodeKey) &&
          entry.handles &&
          entry.handles.length > 0
        ) {
          const nested = await this.resolveNestedNode(
            entry.handles,
            entry.path,
            resolution.snapshot,
            candidates,
            loadNestedSnapshot,
          )
          if (nested) {
            base.part = nested.part
            if (nested.bomRow !== undefined) base.bomRow = nested.bomRow
            base.resolution = nested.resolution
            if (nested.snapshotSource !== undefined) {
              base.snapshotSource = nested.snapshotSource
            }
            if (nested.snapshotItemId !== undefined) {
              base.snapshotItemId = nested.snapshotItemId
            }
            if (nested.owner !== undefined) base.owner = nested.owner
          }
        }

        return base
      }),
    )

    return {
      assemblyItemId: file.itemId,
      nodes,
      candidates: candidates.map(toNodePart),
    }
  }

  /**
   * Resolve a chain that sits below an xref row against the nested item's own
   * BOM snapshot.
   *
   * At each level the rule is the same: an **exact** row match is the only
   * identity, and an xref row is only a pointer to the next drawing. The suffix
   * after the xref row is matched exactly against that item's rows; a suffix
   * that is deeper than the row is geometry inside the row, not the row's
   * part. Returns null when nothing proves the node, so the caller keeps it
   * unmatched.
   */
  private static async resolveNestedNode(
    handles: Array<string>,
    nodePath: Array<string> | undefined,
    rootSnapshot: BomSnapshot,
    candidates: Array<MatchCandidate>,
    loadSnapshot: (
      itemId: string,
    ) => Promise<{ snapshot: BomSnapshot; ownerItemId: string } | null>,
  ): Promise<
    | (CadModelNodePartResolution & {
        snapshotItemId?: string
        snapshotSource?: 'assembly' | 'nested'
        owner?: CadModelNodeCandidate
      })
    | null
  > {
    let remaining = handles
    let remainingPath = nodePath?.slice()
    let snapshot: BomSnapshot = rootSnapshot
    let nestedItemId: string | undefined
    let owner: CadModelNodeCandidate | undefined

    const resolved = (
      row: BomSnapshotRow,
    ): CadModelNodePartResolution & {
      snapshotItemId?: string
      snapshotSource: 'assembly' | 'nested'
      owner?: CadModelNodeCandidate
    } => ({
      ...this.partForSnapshotRow(row, candidates),
      snapshotItemId: nestedItemId,
      snapshotSource: nestedItemId === undefined ? 'assembly' : 'nested',
      ...(owner !== undefined ? { owner } : {}),
    })

    for (let depth = 0; depth < MAX_NESTED_XREF_DEPTH; depth++) {
      // Exact row first: a full-chain match is the strongest evidence.
      const exact = matchNestedSnapshotRow(remaining, snapshot.rows)
      if (exact) return resolved(exact)

      const ancestor = findXrefAncestorRow(remaining, snapshot.rows)
      const local = matchNestedLocalRowPath(remaining, snapshot.rows)
      if (local) {
        // A local row's snapshot path is the insert handle; the trailing node
        // handles are geometry containers inside that same BOM row
        // (["B4B"] vs ["B4B","B55"]). The extra node PATH segments must be
        // geometry containers only, so this never crosses into a nested xref.
        const extraPath = remainingPath?.slice(local.path.length)
        const geometrySuffix =
          extraPath === undefined ||
          extraPath.every((segment) => isGeometryContainerName(segment))
        const ancestorLength = ancestor
          ? remaining.length - ancestor.suffix.length
          : 0
        // A deeper xref ancestor wins over a shallower local prefix: the row
        // must belong to the same item level, never to an ancestor xref.
        if (geometrySuffix && local.path.length >= ancestorLength) {
          return resolved(local.row)
        }
      }

      if (!ancestor) return null

      // The xref row's exact item number is the only way to find the drawing
      // to open. No candidate = do not guess a filename or a part.
      const nestedCandidate = matchSnapshotRowCandidate(
        ancestor.row,
        candidates,
      )
      if (!nestedCandidate) return null

      // The xref names a real PDM part: it is the owner of every leaf under it.
      owner = toNodePart(nestedCandidate)

      const nested = await loadSnapshot(nestedCandidate.itemId)
      if (!nested) {
        // That part has no snapshot yet, so the leaf itself cannot be proven —
        // but its owning part is known, and the client may navigate to it.
        return { part: null, resolution: 'unmatched', owner }
      }

      nestedItemId = nested.ownerItemId
      const ancestorPathLength = remaining.length - ancestor.suffix.length
      remainingPath = remainingPath?.slice(ancestorPathLength)
      remaining = ancestor.suffix
      snapshot = nested.snapshot
    }

    return null
  }

  /**
   * A snapshot row as a node part, using the same split as the root resolver:
   * a row whose exact item number proves one candidate is that PLM part; a
   * local row (or a row with no provable candidate) is the virtual BOM row.
   */
  private static partForSnapshotRow(
    row: BomSnapshotRow,
    candidates: Array<MatchCandidate>,
  ): CadModelNodePartResolution {
    // A local line is CAD-only by definition: its name/properties are the
    // identity, even if a stray itemNumber cell is present.
    const matched =
      row.class === 'local' ? null : matchSnapshotRowCandidate(row, candidates)
    if (matched) {
      return { part: toNodePart(matched), resolution: 'handle' }
    }
    return { ...bomRowPart(row), resolution: 'bom' }
  }

  /**
   * Record which part a node is, or that it is none.
   *
   * Keyed by the assembly's masterId, so the decision outlives both the file
   * it was made against and the revision it was made on.
   */
  static async setLink(
    fileId: string,
    nodeKey: string,
    partItemId: string | null,
    userId: string,
  ): Promise<CadModelNode> {
    const file = await this.requireFile(fileId)

    const known = file.cadMetadata?.nodes ?? []
    if (!known.some((node) => node.nodeKey === nodeKey)) {
      throw new ValidationError(
        `This model has no part named '${nodeKey}'. Node names come from the ` +
          'CAD converter; if the model has changed, re-run the conversion.',
      )
    }

    const assemblyMasterId = await this.requireMasterId(file.itemId)

    let partMasterId: string | null = null
    if (partItemId !== null) {
      partMasterId = await this.requireMasterId(partItemId)
    }

    await db
      .insert(cadModelNodeLinks)
      .values({ assemblyMasterId, nodeKey, partMasterId, createdBy: userId })
      .onConflictDoUpdate({
        target: [cadModelNodeLinks.assemblyMasterId, cadModelNodeLinks.nodeKey],
        set: { partMasterId, updatedAt: new Date() },
      })

    return this.readBack(fileId, nodeKey)
  }

  /**
   * Drop a recorded decision, handing the node back to the matcher.
   *
   * Not the same as linking it to nothing, which records that it is not a part.
   */
  static async clearLink(
    fileId: string,
    nodeKey: string,
  ): Promise<CadModelNode> {
    const file = await this.requireFile(fileId)
    const assemblyMasterId = await this.requireMasterId(file.itemId)

    await db
      .delete(cadModelNodeLinks)
      .where(
        and(
          eq(cadModelNodeLinks.assemblyMasterId, assemblyMasterId),
          eq(cadModelNodeLinks.nodeKey, nodeKey),
        ),
      )

    return this.readBack(fileId, nodeKey)
  }

  private static async requireFile(fileId: string) {
    const [file] = await db
      .select({
        itemId: vaultFiles.itemId,
        cadMetadata: vaultFiles.cadMetadata,
      })
      .from(vaultFiles)
      .where(eq(vaultFiles.id, fileId))
      .limit(1)

    if (!file) throw new NotFoundError('File', fileId)
    return file
  }

  private static async requireMasterId(itemId: string): Promise<string> {
    const [item] = await db
      .select({ masterId: items.masterId })
      .from(items)
      .where(eq(items.id, itemId))
      .limit(1)

    if (!item) throw new NotFoundError('Item', itemId)
    return item.masterId
  }

  /**
   * The root definition of an item's `usage_of` chain.
   *
   * A design-local usage copy has no snapshot of its own: the connector uploads
   * `<dwg>.bom.json` beside the definition. Following the chain here is the
   * server-side counterpart of the connector's owner resolution. A missing
   * row or a cycle returns the last id seen, so the caller still has a bounded,
   * deterministic fallback (probably no snapshot -> unresolved).
   */
  private static async ownerItemIdFor(itemId: string): Promise<string> {
    const seen = new Set<string>([itemId])
    let current = itemId
    for (let depth = 0; depth < 16; depth++) {
      const [row] = await db
        .select({ usageOf: items.usageOf })
        .from(items)
        .where(eq(items.id, current))
        .limit(1)
      if (!row || !row.usageOf || seen.has(row.usageOf)) return current
      seen.add(row.usageOf)
      current = row.usageOf
    }
    return current
  }

  /** The node as it now reads, so a write answers with what a read would. */
  private static async readBack(
    fileId: string,
    nodeKey: string,
  ): Promise<CadModelNode> {
    const { nodes } = await this.listNodes(fileId)
    const node = nodes.find((n) => n.nodeKey === nodeKey)
    if (!node) throw new NotFoundError('CAD model node', nodeKey)
    return node
  }

  /**
   * The assembly's BOM children, as things a node name could name.
   *
   * Direct children only: a node in this assembly's model is a part this
   * assembly places, and reaching further down the tree would offer a
   * sub-assembly's internals as candidates for the parent's own nodes.
   */
  /**
   * Everything the assembly contains, at any depth â€” not just its direct
   * children.
   *
   * Direct children are the wrong set, and measurably so. The converter
   * flattens an assembly to its **leaf** parts: the robot arm's top-level
   * model is 225 of them, while its BOM names 5 subassemblies at the first
   * level. Matching leaves against one level resolved 4 of those 225 nodes.
   * The leaves of the CAD and the leaves of the BOM are the same parts, so
   * the walk has to reach them.
   *
   * Deduplicated by `masterId`, which is load-bearing rather than tidiness: a
   * spacer used in three subassemblies would otherwise arrive as three
   * candidates with one item number, and `matchNode` refuses a tie â€” so the
   * parts appearing most often in an assembly would be exactly the ones that
   * never resolved.
   */
  private static async bomCandidates(
    assemblyItemId: string,
    branchId?: string,
  ): Promise<Array<MatchCandidate>> {
    const byMaster = new Map<string, MatchCandidate>()
    const visited = new Set<string>([assemblyItemId])
    let frontier = [assemblyItemId]

    for (let depth = 0; depth < MAX_BOM_DEPTH && frontier.length > 0; depth++) {
      const next: Array<string> = []

      // One query per node rather than a recursive CTE: the branch-aware
      // version resolution lives in ItemRelationshipService, and a CTE here
      // would be a second implementation of it. A BOM deep and wide enough
      // for the round trips to matter would be past MAX_BOM_CANDIDATES first.
      for (const itemId of frontier) {
        const relationships = branchId
          ? await ItemRelationshipService.getRelationshipsWithDetailsForBranch(
              itemId,
              branchId,
              'BOM',
            )
          : await ItemRelationshipService.getRelationshipsWithDetails(
              itemId,
              'BOM',
            )

        for (const rel of relationships) {
          const target = rel.targetItem
          if (!target) continue
          if (!byMaster.has(target.masterId)) {
            byMaster.set(target.masterId, toMatchCandidate(target))
          }
          if (!visited.has(target.id)) {
            visited.add(target.id)
            next.push(target.id)
          }
        }
      }

      if (byMaster.size >= MAX_BOM_CANDIDATES) break
      frontier = next
    }

    return [...byMaster.values()]
  }

  /**
   * The item's latest BOM structure snapshot, parsed, or null.
   *
   * The current source is the database CAD structure snapshot
   * (`cad_file_structures`, schemaVersion 2), bound to the item's latest native
   * DWG file version; the connector stores it through `PUT /files/:id/structure`.
   * It is adapted to the matcher's row shape by {@link fromDbStructure}. When no
   * DB snapshot has been sent yet, the retired `<dwg>_bom.json` sidecar remains
   * the legacy fallback (the server dot-sanitises its name, hence the loose
   * suffix test). A non-null snapshot switches the read to native DWG identity
   * (handle chain + row's exact item number); null means the model is treated as
   * handle-less and keeps the name matcher. Any failure answers null. Parsed
   * sidecar snapshots are cached by file identity + content hash; nothing is
   * written back.
   */
  private static async bomSnapshotFor(
    itemId: string,
  ): Promise<BomSnapshot | null> {
    // DB snapshot (schemaVersion 2): the item's latest native DWG row and its
    // structure row. One indexed query; no storage read, so no cache needed.
    const [dwg] = await db
      .select({ id: vaultFiles.id })
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, itemId),
          sql`${vaultFiles.originalFileName} ilike '%.dwg'`,
          isNull(vaultFiles.deletedAt),
        ),
      )
      .orderBy(desc(vaultFiles.uploadedAt))
      .limit(1)
    if (dwg) {
      const [structure] = await db
        .select({ snapshot: cadFileStructures.snapshot })
        .from(cadFileStructures)
        .where(eq(cadFileStructures.vaultFileId, dwg.id))
        .limit(1)
      if (structure?.snapshot) {
        return fromDbStructure(structure.snapshot)
      }
    }

    // Legacy `.bom.json` sidecar fallback (unchanged for drawings without a DB
    // snapshot).
    const [file] = await db
      .select({
        id: vaultFiles.id,
        fileName: vaultFiles.fileName,
        fileHash: vaultFiles.fileHash,
        storagePath: vaultFiles.storagePath,
        fileVersion: vaultFiles.fileVersion,
      })
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, itemId),
          sql`lower(${vaultFiles.fileName}) like '%bom.json'`,
          isNull(vaultFiles.deletedAt),
        ),
      )
      .orderBy(desc(vaultFiles.uploadedAt))
      .limit(1)

    if (!file) return null
    const cacheKey = `${file.id}:${file.fileVersion}:${file.fileHash}`
    const cached = snapshotCache.get(cacheKey)
    if (cached !== undefined) return cached

    let snapshot: BomSnapshot | null = null
    try {
      const storage = await StorageFactory.createFromSettings()
      const bytes = await storage.retrieve(file.storagePath)
      snapshot = parseBomSnapshot(bytes.toString('utf8'))
    } catch {
      snapshot = null
    }
    snapshotCache.set(cacheKey, snapshot)
    return snapshot
  }

  /**
   * Recorded decisions for one assembly, as nodeKey -> partMasterId.
   *
   * A `null` value is a node someone marked as not a part, which the map has
   * to represent distinctly from a node with no decision at all â€” hence the
   * `has` check at the call site rather than a truthiness test.
   */
  private static async overridesFor(
    assemblyMasterId: string,
  ): Promise<Map<string, string | null>> {
    const rows = await db
      .select({
        nodeKey: cadModelNodeLinks.nodeKey,
        partMasterId: cadModelNodeLinks.partMasterId,
      })
      .from(cadModelNodeLinks)
      .where(eq(cadModelNodeLinks.assemblyMasterId, assemblyMasterId))

    return new Map(rows.map((row) => [row.nodeKey, row.partMasterId]))
  }
}
