// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * FileService — one latest main head.
 *
 * Upstream #195 dropped `uq_vault_files_one_latest_main_head` and deferred the
 * one-latest writer rule. Upload and restore are this fork's writers of a
 * branchless head, so they enforce it here: a second current head for the same
 * (item, lowercased name, applicability) is answered with the same
 * `RESOURCE_ALREADY_EXISTS`/409 the dropped index used to produce. Variants
 * (different applicability), branch rows and check-in versions stay legal.
 *
 * Bytes go to a throwaway directory under the OS temp dir, never the dev vault.
 *
 * Run: npx vitest run cascadia-api/src/vault/services/FileService.oneLatest.test.ts
 */

import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq, isNull } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { FileService } from './FileService'
import type { FileRecord } from '@cascadia/commons/vault/types'
import type {
  OptionApplicability,
  OptionModel,
} from '@cascadia/commons/types/variants'
import type { TestUser } from '@/__tests__/fixtures/users'
import { TestDatabase } from '@/__tests__/helpers/db'
import { insertTestUser } from '@/__tests__/fixtures/users'
import { insertTestPart } from '@/__tests__/fixtures/items'
import { branches, parts, vaultFiles } from '@/db/schema'
import { takeFirst } from '@/db/take-first'
import { DesignService } from '@/services/DesignService'
import { ProgramService } from '@/services/ProgramService'
import { LocalFileStorage, StorageFactory } from '@/vault/storage'

const MIME = 'application/octet-stream'

const colourModel: OptionModel = {
  families: [
    {
      code: 'color',
      name: 'Colour',
      required: true,
      values: [
        { code: 'black', label: 'Black' },
        { code: 'white', label: 'White' },
      ],
    },
  ],
  constraints: [],
}

const black: OptionApplicability = {
  any: [{ all: [{ family: 'color', values: ['black'] }] }],
}
const white: OptionApplicability = {
  any: [{ all: [{ family: 'color', values: ['white'] }] }],
}

describe('FileService — one latest main head', () => {
  const testDb = new TestDatabase()

  let vaultRoot: string
  let storage: LocalFileStorage
  let user: TestUser
  let itemId: string
  let bytesWritten = 0

  beforeAll(async () => {
    await testDb.setup()
    vaultRoot = await mkdtemp(join(tmpdir(), 'cascadia-vault-one-latest-'))
    storage = new LocalFileStorage(vaultRoot)
  })

  afterAll(async () => {
    await testDb.teardown()
    await rm(vaultRoot, { recursive: true, force: true })
  })

  beforeEach(async () => {
    await testDb.beginTransaction()
    vi.spyOn(StorageFactory, 'createFromSettings').mockResolvedValue(storage)
    // Preserve names: this suite is about heads, not native-file naming.
    vi.stubEnv('VAULT_NATIVE_CAD_NAMING', 'preserve')

    user = await insertTestUser(testDb.db)
    const { item } = await insertTestPart(testDb.db, null, user.id, {
      itemNumber: `100.300.${randomUUID().slice(0, 8)}`,
    })
    itemId = item.id
  })

  afterEach(async () => {
    try {
      await expectNoDuplicateMainHeads()
    } finally {
      vi.unstubAllEnvs()
      await testDb.rollback()
    }
  })

  /** Distinct bytes per call, so no two uploads share a content hash. */
  const bytesFor = (name: string) => Buffer.from(`${name} #${++bytesWritten}`)

  async function upload(
    name: string,
    options: {
      branchId?: string
      applicability?: OptionApplicability
      targetItemId?: string
    } = {},
  ): Promise<FileRecord> {
    const file = bytesFor(name)
    return FileService.uploadFile({
      itemId: options.targetItemId ?? itemId,
      branchId: options.branchId,
      file,
      metadata: { originalFileName: name, mimeType: MIME, size: file.length },
      uploadedBy: user.id,
      applicability: options.applicability,
    })
  }

  async function currentHeads(name: string): Promise<Array<FileRecord>> {
    const rows = await testDb.db
      .select()
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, itemId),
          eq(vaultFiles.isLatestVersion, true),
          isNull(vaultFiles.deletedAt),
        ),
      )
    return (rows as Array<FileRecord>).filter(
      (row) => row.originalFileName.toLowerCase() === name.toLowerCase(),
    )
  }

  /** The partial index's rule, as a query the whole suite runs after each test. */
  async function expectNoDuplicateMainHeads(): Promise<void> {
    const rows = await testDb.db
      .select()
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.isLatestVersion, true),
          isNull(vaultFiles.deletedAt),
          isNull(vaultFiles.branchId),
        ),
      )
    const groups = new Map<string, number>()
    for (const row of rows) {
      const key = [
        row.itemId,
        row.originalFileName.toLowerCase(),
        JSON.stringify(row.applicability ?? null),
      ].join('|')
      groups.set(key, (groups.get(key) ?? 0) + 1)
    }
    expect([...groups.values()].filter((count) => count > 1)).toEqual([])
  }

  it('rejects a second upload of the same name and applicability with 409', async () => {
    const first = await upload('drawing.dwg')

    await expect(upload('drawing.dwg')).rejects.toMatchObject({
      code: 'RESOURCE_ALREADY_EXISTS',
    })

    const heads = await currentHeads('drawing.dwg')
    expect(heads.map((head) => head.id)).toEqual([first.id])
  })

  it('allows the same name in a different applicability (variants)', async () => {
    await testDb.db
      .update(parts)
      .set({ optionModel: colourModel })
      .where(eq(parts.itemId, itemId))

    const blackFile = await upload('variant.step', { applicability: black })
    const whiteFile = await upload('variant.step', { applicability: white })

    const heads = await currentHeads('variant.step')
    expect(new Set(heads.map((head) => head.id))).toEqual(
      new Set([blackFile.id, whiteFile.id]),
    )
  })

  it('allows a branch row beside the main head', async () => {
    const suffix = randomUUID().slice(0, 8).toUpperCase()
    const program = await ProgramService.create(
      { name: `One latest ${suffix}`, code: `OL-${suffix}` },
      user.id,
    )
    const design = await DesignService.create(
      {
        programId: program.id,
        name: `One latest ${suffix}`,
        code: `OLD-${suffix}`,
        designType: 'Engineering',
      },
      user.id,
    )
    const branch = takeFirst(
      await testDb.db
        .insert(branches)
        .values({
          designId: design.id,
          name: `eco/${suffix}`,
          branchType: 'eco',
          createdBy: user.id,
        })
        .returning(),
    )
    const { item } = await insertTestPart(testDb.db, design.id, user.id, {
      itemNumber: `100.301.${suffix}`,
    })

    await upload('shared.dwg', { targetItemId: item.id })
    await upload('shared.dwg', {
      targetItemId: item.id,
      branchId: branch.id,
    })

    const rows = await testDb.db
      .select()
      .from(vaultFiles)
      .where(
        and(
          eq(vaultFiles.itemId, item.id),
          eq(vaultFiles.isLatestVersion, true),
          isNull(vaultFiles.deletedAt),
        ),
      )
    const named = rows.filter(
      (row) => row.originalFileName.toLowerCase() === 'shared.dwg',
    )
    expect(named).toHaveLength(2)
    expect(named.filter((row) => row.branchId === null)).toHaveLength(1)
    expect(named.filter((row) => row.branchId === branch.id)).toHaveLength(1)
  })

  it('still lets check-in create version 2 and demote version 1', async () => {
    const first = await upload('revision.dwg')
    await FileService.checkOutFile(first.id, user.id)
    const data = bytesFor('revision-v2')
    const second = await FileService.checkInFile(first.id, user.id, data, {
      originalFileName: 'revision.dwg',
      mimeType: MIME,
      size: data.length,
    })
    if (!second) throw new Error('check-in with new bytes made no version')

    expect(second.fileVersion).toBe(2)
    const heads = await currentHeads('revision.dwg')
    expect(heads.map((head) => head.id)).toEqual([second.id])
  })

  it('refuses to restore an older file while a newer head with its name exists', async () => {
    const retired = await upload('restore.dwg')
    await FileService.deleteFile(retired.id, user.id)
    // A deleted row does not hold the name, so this upload may take it.
    const replacement = await upload('restore.dwg')

    await expect(
      FileService.restoreFile(retired.id, user.id),
    ).rejects.toMatchObject({ code: 'RESOURCE_ALREADY_EXISTS' })

    const heads = await currentHeads('restore.dwg')
    expect(heads.map((head) => head.id)).toEqual([replacement.id])
  })

  it('restores a retired file when nothing has taken its head', async () => {
    const retired = await upload('lone.dwg')
    await FileService.deleteFile(retired.id, user.id)
    await FileService.restoreFile(retired.id, user.id)

    const heads = await currentHeads('lone.dwg')
    expect(heads.map((head) => head.id)).toEqual([retired.id])
  })
})
