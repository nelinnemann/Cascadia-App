// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * FileService — one latest main head, real concurrency.
 *
 * The transactional suite (`FileService.oneLatest.test.ts`) runs inside one
 * database transaction, where two `Promise.all` uploads share a connection and
 * a transaction-scoped advisory lock is re-entrant — it cannot show whether
 * two *connections* serialise. This file deliberately runs on the pool with no
 * outer transaction: the two uploads take separate connections, so the
 * advisory lock is the thing that decides the winner.
 *
 * Rows created here are committed, so the file cleans them up by id.
 *
 * Run: npx vitest run cascadia-api/src/vault/services/FileService.oneLatest.concurrency.test.ts
 */

import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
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
import type { TestUser } from '@/__tests__/fixtures/users'
import { TestDatabase } from '@/__tests__/helpers/db'
import { insertTestUser } from '@/__tests__/fixtures/users'
import { insertTestPart } from '@/__tests__/fixtures/items'
import { items, parts, users, vaultFiles } from '@/db/schema'
import { LocalFileStorage, StorageFactory } from '@/vault/storage'

const MIME = 'application/octet-stream'

describe('FileService — one latest main head (concurrent connections)', () => {
  const testDb = new TestDatabase()
  let vaultRoot: string
  let storage: LocalFileStorage
  let user: TestUser
  let itemId: string

  beforeAll(async () => {
    await testDb.setup()
    vaultRoot = await mkdtemp(join(tmpdir(), 'cascadia-vault-one-latest-race-'))
    storage = new LocalFileStorage(vaultRoot)

    // Committed rows: this file cannot use the savepoint isolation.
    user = await insertTestUser(testDb.db)
    const { item } = await insertTestPart(testDb.db, null, user.id, {
      itemNumber: `100.302.${randomUUID().slice(0, 8)}`,
    })
    itemId = item.id
  })

  afterAll(async () => {
    await testDb.db.delete(users).where(eq(users.id, user.id))
    await testDb.teardown()
    await rm(vaultRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    vi.spyOn(StorageFactory, 'createFromSettings').mockResolvedValue(storage)
    vi.stubEnv('VAULT_NATIVE_CAD_NAMING', 'preserve')
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await testDb.db.delete(vaultFiles).where(eq(vaultFiles.itemId, itemId))
    await testDb.db.delete(parts).where(eq(parts.itemId, itemId))
    await testDb.db.delete(items).where(eq(items.id, itemId))
  })

  it('settles a concurrent duplicate pair with one success, one 409 and one head', async () => {
    const upload = (suffix: string) => {
      const file = Buffer.from(`race ${suffix}`)
      return FileService.uploadFile({
        itemId,
        file,
        metadata: {
          originalFileName: 'race.dwg',
          mimeType: MIME,
          size: file.length,
        },
        uploadedBy: user.id,
      })
    }

    const results = await Promise.allSettled([upload('a'), upload('b')])
    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')

    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: 'RESOURCE_ALREADY_EXISTS',
    })

    const heads = await testDb.db
      .select()
      .from(vaultFiles)
      .where(eq(vaultFiles.itemId, itemId))
    expect(heads.filter((row) => row.isLatestVersion)).toHaveLength(1)
  })
})
