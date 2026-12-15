// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * Storing a regenerated CAD derivative: provenance and automatic supersede
 *
 * Data-integrity gate, found live: every conversion of a file the item already
 * had a derivative of inserted a new `vault_files` row and merely demoted the
 * previous one. The derivative rows therefore accumulated — production item
 * PN-010331 carried ten `PN-010331.dwg.glb` rows (one latest, nine stale) —
 * and nothing recorded which source file/version a mesh came from. Re-converting
 * a STEP was also the path that used to fail outright with
 * `duplicate key value violates unique constraint "uq_vault_files_one_latest_main_head"`
 * before migration 0017; the demote existed to keep that index satisfied.
 *
 * Invariants now:
 * - a first-time output is one latest row, carrying source id/version and the
 *   converter identity/release;
 * - a re-convert of the same derivative chain REMOVES the previous
 *   converter-output rows in the same transaction as the insert, so exactly one
 *   row of that name remains and a failure cannot leave the item with none;
 * - removal is limited to rows this path owns (`cad-output/` storage) — a
 *   person's upload that happens to share the output name is demoted, never
 *   deleted;
 * - unrelated derivatives (an STL of the same source, a GLB of another source)
 *   are untouched;
 * - a pre-migration row with no provenance is still superseded, reported with
 *   `source=unknown`;
 * - a retried attempt still converges on the row its earlier attempt wrote and
 *   refreshes its provenance.
 *
 * These are real-database tests: the rule is a DELETE + partial unique index in
 * one transaction, which a mocked repository cannot reproduce honestly. They
 * need `TEST_DATABASE_URL` (see `cascadia-api/src/__tests__/README.md`).
 *
 * Run: npx vitest run cascadia-workers-job/src/handlers/conversion.store.test.ts
 */

import { createHash } from 'node:crypto'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'
import { and, eq, isNull } from 'drizzle-orm'
import { vaultFiles } from '@cascadia/api/db/schema/vault'
import { derivativeSourceLabel, storeGeneratedFile } from './conversion'
import type { DerivativeSource } from './conversion'
import type { VaultStorage } from '@cascadia/api/vault/storage/types'
import type { TestUser } from '@/__tests__/fixtures/users'
import { TestDatabase } from '@/__tests__/helpers/db'
import { insertTestUser } from '@/__tests__/fixtures/users'
import { insertTestDocument } from '@/__tests__/fixtures/items'

/** The generated file a re-convert has to store over the previous one. */
const FILE_NAME = '10209.step.glb'
const STL_NAME = '10209.step.stl'
const JOB_OUTPUT_PREFIX = 'cad-output'

/** The source row the conversion read, as the worker reports it. */
const SOURCE: DerivativeSource = {
  sourceFileId: '11111111-1111-4111-8111-111111111111',
  sourceFileVersion: 3,
  converter: 'occt-wasm',
  converterVersion: 'test',
}

/** The vault is not what is under test: return a storage adapter that keeps nothing. */
function memoryStorage(): VaultStorage {
  return {
    type: 'local',
    store: () => Promise.resolve(),
    retrieve: () => Promise.resolve(Buffer.alloc(0)),
    createReadStream: () => Promise.resolve(new ReadableStream()),
    delete: () => Promise.resolve(),
    exists: () => Promise.resolve(true),
    getSize: () => Promise.resolve(0),
  }
}

describe('storeGeneratedFile — derivative provenance and supersede', () => {
  const testDb = new TestDatabase()
  let user: TestUser
  let itemId: string
  let storage: VaultStorage

  beforeAll(() => testDb.setup())
  afterAll(() => testDb.teardown())
  beforeEach(async () => {
    await testDb.beginTransaction()
    user = await insertTestUser(testDb.db)
    const { item } = await insertTestDocument(testDb.db, null, user.id)
    itemId = item.id
    storage = memoryStorage()
  })
  afterEach(() => testDb.rollback())

  /**
   * One storage job's output, named the way a conversion names it. A fresh
   * job id in the path is what makes it a *new* conversion rather than a
   * retried attempt.
   */
  const store = (
    overrides: {
      storagePath?: string
      data?: Buffer
      fileName?: string
      derivative?: DerivativeSource | undefined
    } = {},
  ) => {
    const fileName = overrides.fileName ?? FILE_NAME
    return storeGeneratedFile({
      itemId,
      branchId: null,
      storagePath:
        overrides.storagePath ??
        `${JOB_OUTPUT_PREFIX}/${crypto.randomUUID()}/${fileName}`,
      fileName,
      mimeType: 'model/gltf-binary',
      fileCategory: 'cad_model',
      data: overrides.data ?? Buffer.from('glb'),
      uploadedBy: user.id,
      applicability: null,
      metadata: { software: 'test-converter' },
      derivative: 'derivative' in overrides ? overrides.derivative : SOURCE,
      storage,
    })
  }

  /** Every row this file name has on main. */
  const rows = async (fileName = FILE_NAME) =>
    testDb.db
      .select()
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, itemId),
          eq(vaultFiles.originalFileName, fileName),
          isNull(vaultFiles.branchId),
        ),
      )

  it('records provenance on a first-time output and nothing to supersede', async () => {
    const stored = await store()

    expect(stored.reused).toBe(false)
    expect(stored.superseded).toEqual([])
    const all = await rows()
    expect(all).toHaveLength(1)
    expect(all[0]?.id).toBe(stored.fileId)
    expect(all[0]?.isLatestVersion).toBe(true)
    expect(all[0]?.derivativeSourceFileId).toBe(SOURCE.sourceFileId)
    expect(all[0]?.derivativeSourceFileVersion).toBe(SOURCE.sourceFileVersion)
    expect(all[0]?.derivativeConverter).toBe('occt-wasm')
    expect(all[0]?.derivativeConverterVersion).toBe('test')
  })

  it('removes the previous derivative row when the same derivative is converted again', async () => {
    const first = await store()
    // The conversion flow marks its output the item's primary model.
    await testDb.db
      .update(vaultFiles)
      .set({ isPrimaryModel: true })
      .where(eq(vaultFiles.id, first.fileId))

    const second = await store()

    expect(second.fileId).not.toBe(first.fileId)
    // Exactly one row remains: the accumulation is gone, not just demoted.
    const all = await rows()
    expect(all).toHaveLength(1)
    expect(all[0]?.id).toBe(second.fileId)
    expect(all[0]?.isLatestVersion).toBe(true)
    // The removed row is reported so the handler logs one line per removal.
    expect(second.superseded).toEqual([
      {
        id: first.fileId,
        derivativeSourceFileId: SOURCE.sourceFileId,
        derivativeSourceFileVersion: SOURCE.sourceFileVersion,
      },
    ])
  })

  it('supersedes only its own chain: other formats and other sources survive', async () => {
    const glb = await store()
    const stl = await store({ fileName: STL_NAME, derivative: SOURCE })
    // A second output of a different source drawing lives in its own chain.
    const otherSource = {
      ...SOURCE,
      sourceFileId: '22222222-2222-4222-8222-222222222222',
    }
    const otherGlb = await store({
      fileName: '10209-other.step.glb',
      derivative: otherSource,
    })

    const secondGlb = await store()

    expect(secondGlb.superseded.map((row) => row.id)).toEqual([glb.fileId])
    expect(await rows()).toHaveLength(1)
    expect(await rows(STL_NAME)).toHaveLength(1)
    expect((await rows(STL_NAME))[0]?.id).toBe(stl.fileId)
    expect(await rows('10209-other.step.glb')).toHaveLength(1)
    expect((await rows('10209-other.step.glb'))[0]?.id).toBe(otherGlb.fileId)
  })

  it('demotes, never deletes, a foreign row that shares the output name', async () => {
    // A person uploaded a GLB named exactly like the converter output. It is
    // not this path's row (storage path outside cad-output/), so it may be
    // retired as a head but must survive.
    const foreignId = crypto.randomUUID()
    await testDb.db.insert(vaultFiles).values({
      id: foreignId,
      itemId,
      fileName: FILE_NAME,
      originalFileName: FILE_NAME,
      fileSize: 3,
      mimeType: 'model/gltf-binary',
      fileHash: createHash('sha256').update('glb').digest('hex'),
      storagePath: `files/${itemId}/manual/${FILE_NAME}`,
      fileVersion: 1,
      isLatestVersion: true,
      uploadedBy: user.id,
      fileCategory: 'cad_model',
    })

    const stored = await store()

    // It is not reported as superseded, and it is still there, demoted.
    expect(stored.superseded).toEqual([])
    const all = await rows()
    expect(all.map((row) => row.id).sort()).toEqual(
      [foreignId, stored.fileId].sort(),
    )
    const foreign = all.find((row) => row.id === foreignId)
    expect(foreign?.isLatestVersion).toBe(false)
    expect(foreign?.storagePath).toBe(`files/${itemId}/manual/${FILE_NAME}`)
  })

  it('supersedes a pre-provenance row and reports its source as unknown', async () => {
    // A row written before migration 0020 has no provenance columns set. It
    // is still this path's output (cad-output/ storage) and is superseded.
    const legacyId = crypto.randomUUID()
    await testDb.db.insert(vaultFiles).values({
      id: legacyId,
      itemId,
      fileName: FILE_NAME,
      originalFileName: FILE_NAME,
      fileSize: 3,
      mimeType: 'model/gltf-binary',
      fileHash: createHash('sha256').update('old').digest('hex'),
      storagePath: `${JOB_OUTPUT_PREFIX}/legacy-job/${FILE_NAME}`,
      fileVersion: 1,
      isLatestVersion: true,
      uploadedBy: user.id,
      fileCategory: 'cad_model',
    })

    const stored = await store()

    expect(stored.superseded).toEqual([
      {
        id: legacyId,
        derivativeSourceFileId: null,
        derivativeSourceFileVersion: null,
      },
    ])
    expect(
      derivativeSourceLabel(
        stored.superseded[0]!.derivativeSourceFileId,
        stored.superseded[0]!.derivativeSourceFileVersion,
      ),
    ).toBe('unknown')
    expect(await rows()).toHaveLength(1)
  })

  it('refreshes a retried attempt on its own row instead of adding a copy', async () => {
    const storagePath = `${JOB_OUTPUT_PREFIX}/retried-attempt/${FILE_NAME}`
    const first = await store({ storagePath })
    const retriedData = Buffer.from('glb after retry')
    const retried = await store({ storagePath, data: retriedData })

    expect(retried.reused).toBe(true)
    expect(retried.fileId).toBe(first.fileId)
    expect(retried.superseded).toEqual([])
    const all = await rows()
    expect(all).toHaveLength(1)
    expect(all[0]?.isLatestVersion).toBe(true)
    // The retry rewrites hash and size to describe the bytes it just stored,
    // and converges on the same provenance.
    expect(all[0]?.fileHash).toBe(
      createHash('sha256').update(retriedData).digest('hex'),
    )
    expect(all[0]?.fileSize).toBe(retriedData.length)
    expect(all[0]?.derivativeSourceFileId).toBe(SOURCE.sourceFileId)
  })

  it('writes no provenance for a generated file with no source', async () => {
    // A generated thumbnail is stored through the same path but is not a
    // conversion output; it must record no source rather than invent one.
    await storeGeneratedFile({
      itemId,
      branchId: null,
      storagePath: 'cad-output/job-1/thumbnail.png',
      fileName: 'thumbnail.png',
      mimeType: 'image/png',
      fileCategory: 'thumbnail',
      data: Buffer.from('png bytes'),
      uploadedBy: user.id,
      applicability: null,
      metadata: {},
      storage,
    })

    const all = await rows('thumbnail.png')
    expect(all).toHaveLength(1)
    expect(all[0]?.derivativeSourceFileId).toBeNull()
    expect(all[0]?.derivativeConverter).toBeNull()
  })
})

describe('derivativeSourceLabel', () => {
  it('names the source row and version a superseded derivative came from', () => {
    expect(derivativeSourceLabel(SOURCE.sourceFileId, 7)).toBe(
      `${SOURCE.sourceFileId}@7`,
    )
  })

  it('says unknown for a row with no provenance', () => {
    expect(derivativeSourceLabel(null, null)).toBe('unknown')
  })

  it('keeps the id when the version is missing', () => {
    expect(derivativeSourceLabel('abc', null)).toBe('abc@unknown')
  })
})
