// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * Recursive DWG xref staging: which drawings a conversion gets and how deep.
 *
 * The reported defect was `10272 -> 10290 -> 10019`: the tree rows for the
 * nested reference existed (the node manifest came from 10290's snapshot) but
 * the nodes had no meshes, because the worker staged only the root drawing's
 * direct xrefs. Depth 4 in the converter cannot help without the file.
 *
 * These tests drive the walk with an in-memory PDM: records per drawing,
 * item-number -> item, usage-of -> owner definition, and vault files. They pin:
 *
 * - the nested target is staged and mapped (and the level log lines name it);
 * - the snapshot and file come from the owner definition when the BOM target
 *   is a design-local usage copy (`10290`'s copy -> COMMON-PARTS definition);
 * - depth, the file ceiling and the dedupe keep the walk bounded;
 * - a sha mismatch warns but still stages, like the root level.
 *
 * Run: npx vitest run cascadia-workers-job/src/handlers/conversion-xref-stage.test.ts
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { stageXrefsWith, xrefRecordsFromStructure } from './conversion'
import type {
  BomXrefRecord,
  XrefRecordSet,
  XrefStageSource,
} from './conversion'
import type { CadFileStructure } from '@cascadia/commons/vault/file-structure'

const ROOT_ITEM = 'item-10272'

interface FakePdm {
  /** drawing item -> its xref rows (a bare array means a readable snapshot). */
  records: Record<string, Array<BomXrefRecord> | XrefRecordSet>
  /** item number -> the item row the number resolves to (a usage copy). */
  items: Record<string, string | null>
  /** item id -> root definition of its usage_of chain (default: itself). */
  owners: Record<string, string>
  /** owner item id -> its latest DWG. */
  dwgs: Record<string, { storagePath: string; originalFileName: string }>
  /** storage path -> bytes. */
  files: Record<string, Buffer>
}

interface FakeCalls {
  recordsFor: Array<string>
  reads: Array<string>
}

function fakeXrefSource(pdm: FakePdm): {
  source: XrefStageSource
  calls: FakeCalls
} {
  const calls: FakeCalls = { recordsFor: [], reads: [] }
  const source: XrefStageSource = {
    recordsFor: (itemId) => {
      calls.recordsFor.push(itemId)
      const entry = pdm.records[itemId]
      if (entry === undefined)
        return Promise.resolve({ records: [], source: 'none' })
      if (Array.isArray(entry)) {
        return Promise.resolve({
          records: entry,
          source: 'snapshot',
        })
      }
      return Promise.resolve(entry)
    },
    itemIdForNumber: (number) =>
      Promise.resolve(pdm.items[number.trim()] ?? null),
    ownerItemId: (itemId) => Promise.resolve(pdm.owners[itemId] ?? itemId),
    dwgForItem: (itemId) => Promise.resolve(pdm.dwgs[itemId] ?? null),
    read: (storagePath) => {
      calls.reads.push(storagePath)
      const bytes = pdm.files[storagePath]
      return bytes
        ? Promise.resolve(bytes)
        : Promise.reject(new Error('no such vault file'))
    },
  }
  return { source, calls }
}

const temporaryDirs: Array<string> = []

async function temporaryDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xref-stage-test-'))
  temporaryDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    temporaryDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  )
})

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex').toUpperCase()
}

/** Read one converter-map entry, failing loudly when the walk never wrote it. */
function mapPath(map: Record<string, string>, key: string): string {
  const value = map[key]
  if (value === undefined) throw new Error(`no xref map entry for ${key}`)
  return value
}

/** 10272's root snapshot names 10290; 10290's definition snapshot names 10019. */
function nestedPdm(): FakePdm {
  return {
    records: {
      [ROOT_ITEM]: [
        {
          blockName: '10290',
          targetItemNumber: '10290',
          path: '..\\COMMON-PARTS\\10290.dwg',
        },
      ],
      'def-10290': [
        {
          blockName: '10019',
          targetItemNumber: '10019',
          path: 'H:\\Shared drives\\Tegninger\\Parts\\10019.dwg',
        },
      ],
      'def-10019': [],
    },
    items: { '10290': 'copy-10290', '10019': 'copy-10019' },
    owners: { 'copy-10290': 'def-10290', 'copy-10019': 'def-10019' },
    dwgs: {
      'def-10290': {
        storagePath: 'vault/10290.dwg',
        originalFileName: '10290.dwg',
      },
      'def-10019': {
        storagePath: 'vault/10019.dwg',
        originalFileName: '10019.dwg',
      },
    },
    files: {
      'vault/10290.dwg': Buffer.from('10290 drawing bytes'),
      'vault/10019.dwg': Buffer.from('10019 drawing bytes'),
    },
  }
}

describe('stageXrefsWith', () => {
  it('stages a nested reference (10272 -> 10290 -> 10019) from the owner definitions', async () => {
    const pdm = nestedPdm()
    const { source, calls } = fakeXrefSource(pdm)
    const directory = await temporaryDir()

    const staged = await stageXrefsWith(source, {
      itemId: ROOT_ITEM,
      temporaryDir: directory,
      depth: 4,
    })

    expect(staged.mapPath).not.toBeNull()
    expect(staged.counters).toMatchObject({
      xrefDepth: 4,
      xrefRootRecords: 1,
      xrefNestedRecords: 1,
      xrefStaged: 2,
      xrefUnresolved: 0,
      xrefDepthLimited: 0,
    })
    // Root snapshot, 10290's snapshot, then 10019's (empty) snapshot.
    expect(calls.recordsFor).toEqual([ROOT_ITEM, 'def-10290', 'def-10019'])
    // Files come from the definition owners, not the design-local copies.
    expect(calls.reads).toEqual(['vault/10290.dwg', 'vault/10019.dwg'])

    const stagedEntries = staged.entries.filter(
      (entry) => entry.status === 'staged',
    )
    expect(stagedEntries).toEqual([
      expect.objectContaining({
        depth: 1,
        itemNumber: '10290',
        itemId: 'def-10290',
        fileName: '10290.dwg',
      }),
      expect.objectContaining({
        depth: 2,
        itemNumber: '10019',
        itemId: 'def-10019',
        fileName: '10019.dwg',
      }),
    ])
    // 10019's own snapshot is empty: nothing deeper to stage.
    expect(staged.entries).toContainEqual(
      expect.objectContaining({
        depth: 2,
        itemNumber: '10019',
        status: 'snapshot-none',
      }),
    )

    const map = JSON.parse(
      await fs.readFile(path.join(directory, 'xref-map.json'), 'utf8'),
    ) as Record<string, string>
    // The converter matches any of these variants for the nested xref.
    expect(map['10290.dwg']).toBe(
      path.join(directory, 'xrefs', 'COMMON-PARTS', '10290.dwg'),
    )
    expect(map['10290']).toBe(map['10290.dwg'])
    expect(map['10019.dwg']).toBe(
      path.join(directory, 'xrefs', 'abs', '10019.dwg'),
    )
    expect(map['10019']).toBe(map['10019.dwg'])
    expect(map['H:\\Shared drives\\Tegninger\\Parts\\10019.dwg']).toBe(
      map['10019.dwg'],
    )
    // The staged bytes are the owner files.
    await expect(fs.readFile(mapPath(map, '10019.dwg'))).resolves.toEqual(
      pdm.files['vault/10019.dwg'],
    )
    await expect(fs.readFile(mapPath(map, '10290.dwg'))).resolves.toEqual(
      pdm.files['vault/10290.dwg'],
    )
  })

  it('stops after the root level when the depth is 1', async () => {
    const { source, calls } = fakeXrefSource(nestedPdm())
    const directory = await temporaryDir()

    const staged = await stageXrefsWith(source, {
      itemId: ROOT_ITEM,
      temporaryDir: directory,
      depth: 1,
    })

    expect(calls.recordsFor).toEqual([ROOT_ITEM])
    expect(staged.counters).toMatchObject({
      xrefDepth: 1,
      xrefStaged: 1,
      xrefDepthLimited: 1,
    })
    expect(staged.entries).toContainEqual(
      expect.objectContaining({
        depth: 2,
        itemNumber: '10290',
        status: 'depth',
      }),
    )
    const map = JSON.parse(
      await fs.readFile(path.join(directory, 'xref-map.json'), 'utf8'),
    ) as Record<string, string>
    expect(map['10290.dwg']).toBeDefined()
    expect(map['10019.dwg']).toBeUndefined()
  })

  it('clamps a depth above the converter maximum to 4', async () => {
    const { source } = fakeXrefSource(nestedPdm())
    const staged = await stageXrefsWith(source, {
      itemId: ROOT_ITEM,
      temporaryDir: await temporaryDir(),
      depth: 99,
    })
    expect(staged.counters.xrefDepth).toBe(4)
  })

  it('stages a target reached by two rows once and reuses it', async () => {
    const pdm = nestedPdm()
    pdm.records[ROOT_ITEM] = [
      {
        blockName: '10290',
        targetItemNumber: '10290',
        path: '..\\COMMON-PARTS\\10290.dwg',
      },
      {
        blockName: '10290_alias',
        targetItemNumber: '10290',
        path: '..\\COMMON-PARTS\\10290.dwg',
      },
    ]
    const { source } = fakeXrefSource(pdm)
    const directory = await temporaryDir()

    const staged = await stageXrefsWith(source, {
      itemId: ROOT_ITEM,
      temporaryDir: directory,
      depth: 1,
    })

    expect(staged.counters).toMatchObject({ xrefStaged: 1, xrefReused: 1 })
    expect(
      staged.entries.filter((entry) => entry.status === 'reused'),
    ).toHaveLength(1)
  })

  it('honours the file ceiling and reports what was skipped', async () => {
    const pdm = nestedPdm()
    pdm.records[ROOT_ITEM] = [
      {
        blockName: '10290',
        targetItemNumber: '10290',
        path: '..\\COMMON-PARTS\\10290.dwg',
      },
      {
        blockName: '10291',
        targetItemNumber: '10291',
        path: '..\\COMMON-PARTS\\10291.dwg',
      },
    ]
    pdm.items['10291'] = 'def-10291'
    pdm.dwgs['def-10291'] = {
      storagePath: 'vault/10291.dwg',
      originalFileName: '10291.dwg',
    }
    pdm.files['vault/10291.dwg'] = Buffer.from('10291 drawing bytes')
    const { source } = fakeXrefSource(pdm)

    const staged = await stageXrefsWith(source, {
      itemId: ROOT_ITEM,
      temporaryDir: await temporaryDir(),
      depth: 1,
      maxFiles: 1,
    })

    expect(staged.counters).toMatchObject({
      xrefStaged: 1,
      xrefLimitReached: 1,
    })
    expect(
      staged.entries.filter((entry) => entry.status === 'limit'),
    ).toHaveLength(1)
    expect(staged.warnings.join('\n')).toContain(
      'xref staging stopped at 1 files',
    )
  })

  it('warns on a snapshot sha mismatch and stages the current DWG anyway', async () => {
    const pdm = nestedPdm()
    const bytes = pdm.files['vault/10290.dwg']
    pdm.records[ROOT_ITEM] = [
      {
        blockName: '10290',
        targetItemNumber: '10290',
        path: '..\\COMMON-PARTS\\10290.dwg',
        sha256: sha256(Buffer.from('a different drawing')),
      },
    ]
    const { source } = fakeXrefSource(pdm)
    const directory = await temporaryDir()

    const staged = await stageXrefsWith(source, {
      itemId: ROOT_ITEM,
      temporaryDir: directory,
      depth: 1,
    })

    expect(staged.counters.xrefShaMismatch).toBe(1)
    expect(staged.warnings.join('\n')).toContain('differs from the snapshot')
    expect(staged.entries[0]).toMatchObject({
      status: 'staged',
      shaMatch: false,
    })
    const map = JSON.parse(
      await fs.readFile(path.join(directory, 'xref-map.json'), 'utf8'),
    ) as Record<string, string>
    await expect(fs.readFile(mapPath(map, '10290.dwg'))).resolves.toEqual(bytes)
  })

  it('records an unresolvable target instead of throwing', async () => {
    const pdm = nestedPdm()
    pdm.records[ROOT_ITEM] = [
      {
        blockName: '1D2D_Cyklon',
        targetItemNumber: null,
        path: 'H:\\Shared drives\\Tegninger\\1D2D_Cyklon.dwg',
      },
    ]
    const { source } = fakeXrefSource(pdm)

    const staged = await stageXrefsWith(source, {
      itemId: ROOT_ITEM,
      temporaryDir: await temporaryDir(),
      depth: 1,
    })

    expect(staged.mapPath).toBeNull()
    expect(staged.counters.xrefUnresolved).toBe(1)
    expect(staged.entries).toEqual([
      expect.objectContaining({
        depth: 1,
        status: 'unresolved',
        itemNumber: '1D2D_Cyklon',
      }),
    ])
    expect(staged.warnings.join('\n')).toContain('no PDM target item')
  })
})

describe('xrefRecordsFromStructure', () => {
  function row(
    name: string,
    occurrencePaths: Array<Array<string>>,
    itemNumber?: string,
  ): CadFileStructure['rows'][number] {
    return {
      rowKey: `r-${name}`,
      parentRowKey: null,
      class: 'external',
      name,
      label: name,
      quantity: 1,
      occurrencePaths,
      ...(itemNumber === undefined ? {} : { itemNumber }),
    }
  }

  function snapshot(
    rows: CadFileStructure['rows'],
    references: CadFileStructure['references'],
  ): CadFileStructure {
    return {
      schemaVersion: 2,
      cadSystem: 'BricsCAD V27.1',
      generator: 'cascadia-bricscad-connector/1.5.76',
      rows,
      references,
    }
  }

  it('maps references to xref records with path, basename, blockName and targetItemNumber, and no sha256', () => {
    const records = xrefRecordsFromStructure(
      snapshot(
        [
          row('10271', [['499']], '10271'),
          row('10292', [['1EC17'], ['1EC5A']]),
          // A local row is never a reference.
          {
            rowKey: 'r-local',
            parentRowKey: null,
            class: 'local',
            name: 'Cyklon Krop',
            label: 'Cyklon krop',
            quantity: 1,
            occurrencePaths: [['8A5']],
          },
        ],
        [
          {
            path: '..\\01 Parts\\10271.dwg',
            fileName: '10271.dwg',
            occurrencePaths: [['499']],
          },
          {
            path: '..\\01 Parts\\10292.dwg',
            fileName: '10292.dwg',
            occurrencePaths: [['1EC17'], ['1EC5A']],
          },
        ],
      ),
    )

    expect(records).toEqual([
      {
        path: '..\\01 Parts\\10271.dwg',
        basename: '10271.dwg',
        blockName: '10271',
        targetItemNumber: '10271',
        sha256: null,
      },
      {
        path: '..\\01 Parts\\10292.dwg',
        basename: '10292.dwg',
        blockName: '10292',
        targetItemNumber: null,
        sha256: null,
      },
    ])
  })

  it('joins by file-name stem when the occurrence paths are empty', () => {
    const records = xrefRecordsFromStructure(
      snapshot(
        [row('10271', [], '10271')],
        [{ path: '10271.dwg', fileName: '10271.dwg', occurrencePaths: [] }],
      ),
    )

    expect(records).toEqual([
      {
        path: '10271.dwg',
        basename: '10271.dwg',
        blockName: '10271',
        targetItemNumber: '10271',
        sha256: null,
      },
    ])
  })

  it('returns no records for a snapshot with no references', () => {
    expect(xrefRecordsFromStructure(snapshot([], []))).toEqual([])
  })
})

describe('createDbXrefStageSource — no .bom.json', () => {
  it('reads cad_file_structures, not a .bom.json sidecar', async () => {
    const source = await fs.readFile(
      fileURLToPath(new URL('./conversion.ts', import.meta.url)),
      'utf8',
    )
    expect(source).toContain('cadFileStructures')
    expect(source).not.toContain("%bom.json'")
    expect(source).not.toContain('BomSnapshot')
  })
})
