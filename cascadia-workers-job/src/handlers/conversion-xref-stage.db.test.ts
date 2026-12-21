// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * `createDbXrefStageSource.recordsFor` against a real database: the xref rows
 * now come from the DB CAD structure snapshot (`cad_file_structures`,
 * schemaVersion 2), not a `.bom.json` sidecar. The old sidecar query is gone;
 * an item with no snapshot falls back to its BOM children; an item with
 * neither stays `none` so the conversion completes with placeholders.
 *
 * Run: npx vitest run cascadia-workers-job/src/handlers/conversion-xref-stage.db.test.ts
 */

import { randomUUID } from 'node:crypto'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'
import { TestDatabase } from '@test/helpers/db'
import { insertTestUser } from '@test/fixtures/users'
import {
  cadFileStructures,
  itemRelationships,
  items,
  vaultFiles,
} from '@cascadia/api/db/schema'
import { takeFirst } from '@cascadia/api/db/take-first'
import { LifecycleService } from '@cascadia/api/services/LifecycleService'
import { createDbXrefStageSource } from './conversion'
import type { CadFileStructure } from '@cascadia/commons/vault/file-structure'
import type { TestUser } from '@test/fixtures/users'

import '@cascadia/api/items/registerItemTypes.server'

describe('createDbXrefStageSource — DB structure snapshots', () => {
  const testDb = new TestDatabase()
  let user: TestUser
  let uniquePrefix: string

  beforeAll(async () => {
    await testDb.setup()
  })

  afterAll(async () => {
    await testDb.teardown()
  })

  beforeEach(async () => {
    await testDb.beginTransaction()
    uniquePrefix = `XRS${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
    user = await insertTestUser(testDb.db)
  })

  afterEach(async () => {
    await testDb.rollback()
  })

  async function addItem(itemNumber: string): Promise<string> {
    const item = takeFirst(
      await testDb.db
        .insert(items)
        .values({
          masterId: randomUUID(),
          itemNumber,
          revision: 'A',
          itemType: 'Part',
          name: `Part ${itemNumber}`,
          state: await LifecycleService.getInitialStateId('Part'),
          createdBy: user.id,
          modifiedBy: user.id,
        })
        .returning(),
    )
    return item.id
  }

  async function addDwg(itemId: string, name: string): Promise<{ id: string }> {
    return takeFirst(
      await testDb.db
        .insert(vaultFiles)
        .values({
          itemId,
          fileName: name,
          originalFileName: name,
          fileSize: 100,
          mimeType: 'application/acad',
          fileHash: 'c'.repeat(64),
          storagePath: `xref/${randomUUID()}-${name}`,
          uploadedBy: user.id,
        })
        .returning({ id: vaultFiles.id }),
    )
  }

  function structure(
    references: CadFileStructure['references'],
  ): CadFileStructure {
    return {
      schemaVersion: 2,
      cadSystem: 'BricsCAD V27.1',
      generator: 'cascadia-bricscad-connector/1.5.76',
      rows: [
        {
          rowKey: 'r1',
          parentRowKey: null,
          class: 'external',
          name: '10271',
          label: '10271',
          quantity: 1,
          occurrencePaths: [['499']],
          itemNumber: '10271',
        },
      ],
      references,
    }
  }

  it('reads the DB structure snapshot and returns xref records without any .bom.json sidecar', async () => {
    const itemId = await addItem(`${uniquePrefix}-ASSY`)
    const dwg = await addDwg(itemId, '10272.dwg')
    await testDb.db.insert(cadFileStructures).values({
      vaultFileId: dwg.id,
      snapshot: structure([
        {
          path: '..\\01 Parts\\10271.dwg',
          fileName: '10271.dwg',
          occurrencePaths: [['499']],
        },
      ]),
      createdBy: user.id,
      updatedBy: user.id,
    })

    const source = createDbXrefStageSource({
      retrieve: () => Promise.resolve(Buffer.from('unused')),
    })
    const set = await source.recordsFor(itemId)

    expect(set.source).toBe('snapshot')
    expect(set.records).toEqual([
      {
        path: '..\\01 Parts\\10271.dwg',
        basename: '10271.dwg',
        blockName: '10271',
        targetItemNumber: '10271',
        sha256: null,
      },
    ])
  })

  it('falls back to BOM children when the snapshot is null', async () => {
    const assemblyId = await addItem(`${uniquePrefix}-ASSY`)
    const childId = await addItem(`${uniquePrefix}-CHILD`)
    await addDwg(assemblyId, '10272.dwg')
    await testDb.db.insert(itemRelationships).values({
      sourceId: assemblyId,
      targetId: childId,
      relationshipType: 'BOM',
      createdBy: user.id,
    })

    const source = createDbXrefStageSource({
      retrieve: () => Promise.resolve(Buffer.from('unused')),
    })
    const set = await source.recordsFor(assemblyId)

    expect(set.source).toBe('bom-children')
    expect(set.records).toHaveLength(1)
    expect(set.records[0]).toMatchObject({
      targetItemNumber: `${uniquePrefix}-CHILD`,
    })
  })

  it('returns none when there is no snapshot and no BOM children, without failing', async () => {
    const itemId = await addItem(`${uniquePrefix}-ALONE`)
    await addDwg(itemId, '10272.dwg')

    const source = createDbXrefStageSource({
      retrieve: () => Promise.resolve(Buffer.from('unused')),
    })
    await expect(source.recordsFor(itemId)).resolves.toEqual({
      records: [],
      source: 'none',
    })
  })
})
