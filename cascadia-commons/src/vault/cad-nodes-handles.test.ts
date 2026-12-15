// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { describe, expect, it } from 'vitest'
import {
  bomRowDisplayName,
  bomRowLengthSuffixes,
  bomRowPart,
  createNodeResolutionContext,
  findXrefAncestorRow,
  handleJoinRow,
  isGenericStandardName,
  isGeometryContainerName,
  isProfileOrPipeRow,
  matchNestedLocalRow,
  matchNestedLocalRowPath,
  matchNestedSnapshotRow,
  normalizeHandle,
  normalizeLengthValue,
  normalizeSizeDesignation,
  parseBomSnapshot,
  resolveNodePart,
  toMatchCandidate,
} from './cad-nodes'
import type {
  BomSnapshot,
  BomSnapshotRow,
  CadModelNodeSource,
  MatchCandidate,
} from './cad-nodes'

const row = (
  name: string,
  paths: Array<Array<string>>,
  number = '',
): BomSnapshotRow => ({ name, number, paths })

describe('normalizeHandle', () => {
  it('accepts uppercase hex and the BricsCAD forms', () => {
    expect(normalizeHandle('4B0')).toBe('4B0')
    expect(normalizeHandle('Handle(4B0)')).toBe('4B0')
    expect(normalizeHandle('0x4b0')).toBe('4B0')
  })

  it('rejects anything that is not a handle', () => {
    expect(normalizeHandle('')).toBeNull()
    expect(normalizeHandle('xyz')).toBeNull()
    expect(normalizeHandle(1200)).toBeNull()
    expect(normalizeHandle(undefined)).toBeNull()
  })
})

describe('parseBomSnapshot', () => {
  it('parses schemaVersion 1 and normalises paths', () => {
    const snapshot = parseBomSnapshot(
      JSON.stringify({
        schemaVersion: 1,
        sourceFileSha256: 'AB',
        dwgFileName: '10272.dwg',
        rows: [
          { number: '2', name: '10271', quantity: '1', paths: [['499']] },
          { number: '5', name: '10292', quantity: '5', paths: [['0x1EC17']] },
        ],
      }),
    )
    expect(snapshot?.rows).toHaveLength(2)
    expect(snapshot?.rows[1]?.paths).toEqual([['1EC17']])
    expect(snapshot?.dwgFileName).toBe('10272.dwg')
  })

  it('parses the additive class, CAD line and PDM identity cells', () => {
    const snapshot = parseBomSnapshot(
      JSON.stringify({
        schemaVersion: 1,
        rows: [
          {
            rowKey: 'r5',
            number: '6',
            name: 'ISO 657-SQ PIPE',
            quantity: '6',
            paths: [['4F1'], ['503']],
            class: 'local',
            cadLine: '4',
            source: 'local',
            properties: {
              Size: 'SHS80 X 80 X 4.0',
              Length: '3500',
              LengthUnit: 'mm',
            },
            itemNumber: null,
            itemName: null,
          },
          {
            rowKey: 'r1',
            number: '2',
            name: '10271',
            paths: [['499']],
            class: 'library',
            properties: {},
            itemNumber: '10271',
            itemName: 'Stativ f. 3MW rev2 Cyklon',
          },
        ],
      }),
    )
    expect(snapshot?.rows[0]).toMatchObject({
      class: 'local',
      cadLine: '4',
      source: 'local',
      properties: {
        Size: 'SHS80 X 80 X 4.0',
        Length: '3500',
        LengthUnit: 'mm',
      },
    })
    // Empty item cells and an empty property map are absent, not empty strings.
    expect(snapshot?.rows[0]?.itemNumber).toBeUndefined()
    expect(snapshot?.rows[0]?.itemName).toBeUndefined()
    expect(snapshot?.rows[1]?.itemNumber).toBe('10271')
    expect(snapshot?.rows[1]?.itemName).toBe('Stativ f. 3MW rev2 Cyklon')
    expect(snapshot?.rows[1]?.properties).toBeUndefined()
  })

  it('tolerates malformed additive cells instead of losing the row', () => {
    const snapshot = parseBomSnapshot(
      JSON.stringify({
        schemaVersion: 1,
        rows: [
          {
            name: 'ROW',
            paths: [['499']],
            class: 'not-a-class',
            properties: { Size: 80, Length: null, Material: ' S235JR ' },
            itemNumber: '',
          },
        ],
      }),
    )
    expect(snapshot?.rows).toHaveLength(1)
    expect(snapshot?.rows[0]?.class).toBeUndefined()
    expect(snapshot?.rows[0]?.properties).toEqual({ Material: 'S235JR' })
    expect(snapshot?.rows[0]?.itemNumber).toBeUndefined()
  })

  it('tolerates malformed, absent or wrong-version snapshots', () => {
    expect(parseBomSnapshot('not json')).toBeNull()
    expect(
      parseBomSnapshot(JSON.stringify({ schemaVersion: 2, rows: [] })),
    ).toBeNull()
    expect(
      parseBomSnapshot(JSON.stringify({ schemaVersion: 1, rows: [] })),
    ).toBeNull()
    expect(
      parseBomSnapshot(
        JSON.stringify({
          schemaVersion: 1,
          rows: [{ name: 'x', paths: [['not-a-handle']] }],
        }),
      ),
    ).toBeNull()
  })
})

describe('handleJoinRow', () => {
  const rows = [row('10271', [['499']]), row('sub', [['1EC17', '8A5']])]

  it('joins only an exact chain', () => {
    expect(handleJoinRow(['499'], rows)?.name).toBe('10271')
    expect(handleJoinRow(['499', '4B0', '2519'], rows)).toBeNull()
  })

  it('does not join a chain that only shares a suffix', () => {
    expect(handleJoinRow(['999', '499'], rows)).toBeNull()
  })

  it('joins a deeper chain only when the full path is present', () => {
    const nested = [row('parent', [['499']]), row('child', [['499', '4B0']])]
    expect(handleJoinRow(['499', '4B0'], nested)?.name).toBe('child')
    // The chain is one segment deeper than the child row: this is nested
    // geometry, not the child part, so it must not inherit that identity.
    expect(handleJoinRow(['499', '4B0', '2519'], nested)).toBeNull()
  })

  it('returns null for ambiguous rows at the same depth', () => {
    const ambiguous = [row('a', [['499']]), row('b', [['499']])]
    expect(handleJoinRow(['499'], ambiguous)).toBeNull()
  })

  it('returns null for nodes without handles', () => {
    expect(handleJoinRow([], rows)).toBeNull()
    expect(handleJoinRow(undefined, rows)).toBeNull()
  })
})

describe('findXrefAncestorRow', () => {
  const rows = [
    row('local', [['499']]),
    {
      ...row('10290', [['3825E']]),
      class: 'xref' as const,
      itemNumber: '10290',
    },
    {
      ...row('10287', [['3825E', '84C']]),
      class: 'xref' as const,
      itemNumber: '10287',
    },
  ]

  it('returns the nearest xref row and the remaining suffix', () => {
    const found = findXrefAncestorRow(['3825E', '84C', '5C2E'], rows)
    expect(found?.row.name).toBe('10287')
    expect(found?.suffix).toEqual(['5C2E'])
  })

  it('does not treat the exact xref row itself as a nested ancestor', () => {
    expect(findXrefAncestorRow(['3825E'], rows)).toBeNull()
  })

  it('ignores non-xref rows', () => {
    expect(findXrefAncestorRow(['499', '4B0'], rows)).toBeNull()
  })
})

describe('matchNestedSnapshotRow', () => {
  const nestedRows = [row('Body_1', [['6F']]), row('Body_2', [['72']])]

  it('resolves the final nested handle segment exactly', () => {
    expect(matchNestedSnapshotRow(['6F'], nestedRows)?.name).toBe('Body_1')
  })

  it('does not inherit a row from a deeper suffix', () => {
    expect(matchNestedSnapshotRow(['6F', '999'], nestedRows)).toBeNull()
    expect(matchNestedSnapshotRow(['999'], nestedRows)).toBeNull()
  })

  it('returns null for an empty suffix or ambiguous exact path', () => {
    expect(matchNestedSnapshotRow([], nestedRows)).toBeNull()
    expect(
      matchNestedSnapshotRow(['6F'], [row('a', [['6F']]), row('b', [['6F']])]),
    ).toBeNull()
  })
})

describe('matchNestedLocalRow (insert handle vs leaf chain)', () => {
  // Exactly the 10271 shape: snapshot rows carry the insert handle, while the
  // GLB node suffix carries the insert handle plus the Solid3D leaf handle.
  const nestedRows = [
    rowOf({
      rowKey: 'r0',
      name: 'ISO 657-RECT PIPE',
      number: '1',
      class: 'local',
      paths: [['B4B'], ['B84']],
      properties: {
        Length: '1928',
        LengthUnit: 'mm',
        Size: 'RHS80 X 40 X 4.0',
      },
    }),
    rowOf({
      rowKey: 'r4',
      name: 'ISO 657-SQ PIPE',
      number: '5',
      class: 'local',
      paths: [['4B0'], ['502']],
      properties: {
        Length: '3240',
        LengthUnit: 'mm',
        Size: 'SHS80 X 80 X 4.0',
      },
    }),
    rowOf({
      rowKey: 'rx',
      name: '10287',
      number: '6',
      class: 'xref',
      itemNumber: '10287',
      paths: [['A55']],
    }),
  ]

  it('matches a local row whose path omits the trailing solid handle', () => {
    const matched = matchNestedLocalRow(['B4B', 'B55'], nestedRows)
    expect(matched?.name).toBe('ISO 657-RECT PIPE')
    expect(bomRowDisplayName(matched!)).toBe('RHS80x40x4-L1928')
    expect(matchNestedLocalRowPath(['B4B', 'B55'], nestedRows)?.path).toEqual([
      'B4B',
    ])
    expect(matchNestedLocalRow(['4B0', '2519'], nestedRows)?.rowKey).toBe('r4')
  })

  it('leaves an unmatched local solid handle unnamed', () => {
    expect(matchNestedLocalRow(['825'], nestedRows)).toBeNull()
  })

  it('does not prefix-match xref rows (deeper chain must not inherit)', () => {
    expect(matchNestedLocalRow(['A55', '5CAD'], nestedRows)).toBeNull()
    expect(matchNestedSnapshotRow(['A55', '5CAD'], nestedRows)).toBeNull()
    expect(matchNestedSnapshotRow(['A55'], nestedRows)?.name).toBe('10287')
  })

  it('returns null for ambiguous local rows', () => {
    expect(
      matchNestedLocalRow(
        ['B4B', 'B55'],
        [row('a', [['B4B']]), row('b', [['B4B']])],
      ),
    ).toBeNull()
  })

  it('recognises only geometry-container suffixes', () => {
    expect(isGeometryContainerName('Solid3D#B55')).toBe(true)
    expect(isGeometryContainerName('Solid3D#B55#2')).toBe(true)
    expect(isGeometryContainerName('*U12')).toBe(false)
    expect(isGeometryContainerName('10287')).toBe(false)
  })
})

const nodeOf = (
  name: string,
  options: {
    nodeKey?: string
    handles?: Array<string>
    path?: Array<string>
  } = {},
): CadModelNodeSource => ({
  nodeKey: options.nodeKey ?? `${name}#1`,
  name,
  path: options.path ?? [],
  ...(options.handles ? { handles: options.handles } : {}),
})

const candidateOf = (
  itemNumber: string,
  name: string | null = null,
  masterId: string = `master-${itemNumber}`,
): MatchCandidate =>
  toMatchCandidate({
    id: `item-${masterId}`,
    masterId,
    itemNumber,
    name,
    itemType: 'Part',
    revision: 'A',
    state: 'Released',
  })

const snapshotOf = (rows: Array<BomSnapshotRow>): BomSnapshot => ({
  schemaVersion: 1,
  rows,
})

const rowOf = (
  partial: Partial<BomSnapshotRow> & { name: string },
): BomSnapshotRow => ({
  number: '',
  paths: [['499']],
  ...partial,
})

const contextOf = (input: {
  candidates?: Array<MatchCandidate>
  overrides?: Array<[string, string | null]>
  snapshot?: BomSnapshot | null
}) =>
  createNodeResolutionContext({
    candidates: input.candidates ?? [],
    overrides: new Map(input.overrides ?? []),
    snapshot: input.snapshot ?? null,
  })

const localRow = (
  properties: Record<string, string>,
  extra: Partial<BomSnapshotRow> = {},
): BomSnapshotRow => ({
  name: 'ISO 657-SQ PIPE',
  number: '6',
  paths: [['4F1']],
  class: 'local',
  cadLine: '4',
  source: 'local',
  properties,
  ...extra,
})

describe('normalizeSizeDesignation', () => {
  it('normalises the CAD spelling of a section size', () => {
    expect(normalizeSizeDesignation('SHS80 X 80 X 4.0')).toBe('SHS80x80x4')
    expect(normalizeSizeDesignation('RHS80 X 40 X 4.0')).toBe('RHS80x40x4')
    expect(normalizeSizeDesignation('  shs40  x  40x4.0 ')).toBe('SHS40x40x4')
  })

  it('keeps a real decimal but drops a trailing .0 per dimension', () => {
    expect(normalizeSizeDesignation('SHS40 X 40 X 3.2')).toBe('SHS40x40x3.2')
    expect(normalizeSizeDesignation('SHS100 X 100 X 10.0')).toBe(
      'SHS100x100x10',
    )
  })

  it('folds the multiplication sign and returns blank for no size', () => {
    expect(normalizeSizeDesignation('SHS80×80×4.0')).toBe('SHS80x80x4')
    expect(normalizeSizeDesignation('   ')).toBe('')
    expect(normalizeSizeDesignation(undefined)).toBe('')
    expect(normalizeSizeDesignation(80)).toBe('')
  })
})

describe('normalizeLengthValue', () => {
  it('strips trailing zero padding from numeric values', () => {
    expect(normalizeLengthValue('10.000000')).toBe('10')
    expect(normalizeLengthValue('1928.0')).toBe('1928')
    expect(normalizeLengthValue('1.50')).toBe('1.5')
    expect(normalizeLengthValue('3500')).toBe('3500')
    expect(normalizeLengthValue(' 500 ')).toBe('500')
  })

  it('refuses a value that is not a number', () => {
    expect(normalizeLengthValue('L=3500')).toBeNull()
    expect(normalizeLengthValue('3500 mm')).toBeNull()
    expect(normalizeLengthValue('')).toBeNull()
    expect(normalizeLengthValue(3500)).toBeNull()
  })
})

describe('isGenericStandardName', () => {
  it('recognises a bare standard-family designation', () => {
    for (const name of [
      'ISO',
      'ISO 657-SQ PIPE',
      'EN 10217-7',
      'DIN 3570',
      'ANSI B16.5',
      'ASTM A36',
      '  ISO 657  ',
    ]) {
      expect(isGenericStandardName(name)).toBe(true)
    }
  })

  it('does not treat a part name that merely contains a family token as generic', () => {
    for (const name of [
      'Isolator-1',
      'SHS-CF-80x80x4',
      'Pipe-EN-10217-7-88.9x2',
      'L-EN-10056-1-80x80x8',
      '10290',
      '',
    ]) {
      expect(isGenericStandardName(name)).toBe(false)
    }
  })
})

describe('bomRowLengthSuffixes', () => {
  it('appends the raw millimetre length without a unit', () => {
    expect(bomRowLengthSuffixes({ Length: '3500', LengthUnit: 'mm' })).toEqual([
      '-L3500',
    ])
    // A missing unit means the implicit millimetre of the CAD line.
    expect(bomRowLengthSuffixes({ Length: '1928' })).toEqual(['-L1928'])
  })

  it('picks up the per-instance ProfileLength of a library profile', () => {
    expect(bomRowLengthSuffixes({ ProfileLength: '500' })).toEqual(['-L500'])
    expect(
      bomRowLengthSuffixes({ ProfileLength: '1000', ProfileLengthUnit: 'mm' }),
    ).toEqual(['-L1000'])
  })

  it('appends every distinct length, one suffix per value', () => {
    expect(
      bomRowLengthSuffixes({
        Length: '10.000000',
        ProfileLength: '500',
        LengthUnit: 'mm',
        ProfileLengthUnit: 'mm',
      }),
    ).toEqual(['-L10', '-L500'])
    // The same value under two keys is one suffix, not two.
    expect(
      bomRowLengthSuffixes({ Length: '10', ProfileLength: '10.0' }),
    ).toEqual(['-L10'])
  })

  it('keeps a non-millimetre unit rather than converting the value', () => {
    expect(bomRowLengthSuffixes({ Length: '1.928', LengthUnit: 'm' })).toEqual([
      '-L1.928m',
    ])
    expect(bomRowLengthSuffixes({ Length: '76', LengthUnit: 'in' })).toEqual([
      '-L76in',
    ])
  })

  it('never prints a Unit key, a non-numeric value or a missing map', () => {
    expect(
      bomRowLengthSuffixes({ LengthUnit: 'mm', ProfileLengthUnit: 'mm' }),
    ).toEqual([])
    expect(bomRowLengthSuffixes({ Length: 'L=3500' })).toEqual([])
    expect(bomRowLengthSuffixes(undefined)).toEqual([])
  })
})

describe('isProfileOrPipeRow', () => {
  it('recognises the per-instance ProfileLength of a library profile', () => {
    expect(isProfileOrPipeRow({ ProfileLength: '500' })).toBe(true)
    expect(
      isProfileOrPipeRow({ ProfileLength: '1000', ProfileLengthUnit: 'mm' }),
    ).toBe(true)
  })

  it('recognises the CAD line category Profiles, case-insensitively', () => {
    expect(isProfileOrPipeRow({ Category: 'Profiles' })).toBe(true)
    expect(isProfileOrPipeRow({ Category: ' profiles ' })).toBe(true)
    expect(isProfileOrPipeRow({ Category: 'Piping' })).toBe(false)
    expect(isProfileOrPipeRow({ Category: 'Fasteners' })).toBe(false)
  })

  it('is false for a row with no profile sign', () => {
    expect(isProfileOrPipeRow({ Length: '10', Size: 'M5' })).toBe(false)
    expect(isProfileOrPipeRow({ Material: 'S235JR' })).toBe(false)
    expect(isProfileOrPipeRow(undefined)).toBe(false)
  })
})

describe('bomRowDisplayName', () => {
  it('designates a generic local CAD line by size and cut length', () => {
    // 10271: every row is named `ISO 657-SQ PIPE` or `ISO 657-RECT PIPE`, so
    // the size is the identity and the length the instance.
    expect(
      bomRowDisplayName(
        localRow({
          Size: 'SHS80 X 80 X 4.0',
          Length: '3500',
          LengthUnit: 'mm',
        }),
      ),
    ).toBe('SHS80x80x4-L3500')
    expect(
      bomRowDisplayName(
        localRow({
          Size: 'RHS80 X 40 X 4.0',
          Length: '1928',
          LengthUnit: 'mm',
        }),
      ),
    ).toBe('RHS80x40x4-L1928')
  })

  it('uses the normalised size alone when the row carries no length', () => {
    expect(
      bomRowDisplayName(
        localRow({ Size: 'SHS80 X 80 X 4.0', LengthUnit: 'mm' }),
      ),
    ).toBe('SHS80x80x4')
  })

  it('keeps a named local part and appends its ProfileLength', () => {
    // PN-010328: the CAD component names are real part names, not standards.
    expect(
      bomRowDisplayName(
        localRow(
          {
            ProfileLength: '500',
            ProfileLengthUnit: 'mm',
            Size: '80x80x4',
            Standard: 'EN 10219',
          },
          { name: 'SHS-CF-80x80x4' },
        ),
      ),
    ).toBe('SHS-CF-80x80x4-L500')
    expect(
      bomRowDisplayName(
        localRow(
          { ProfileLength: '1000', ProfileLengthUnit: 'mm' },
          { name: 'Pipe-EN-10217-7-88.9x2' },
        ),
      ),
    ).toBe('Pipe-EN-10217-7-88.9x2-L1000')
    expect(
      bomRowDisplayName(
        localRow(
          { ProfileLength: '1250', ProfileLengthUnit: 'mm' },
          { name: 'L-EN-10056-1-80x80x8' },
        ),
      ),
    ).toBe('L-EN-10056-1-80x80x8-L1250')
  })

  it('keeps a named local part with no length as its component name', () => {
    expect(
      bomRowDisplayName(
        localRow(
          { Size: 'DN80', Standard: 'EN 10253-4' },
          { name: 'Elbow-EN-10253-4-90-DN80x2' },
        ),
      ),
    ).toBe('Elbow-EN-10253-4-90-DN80x2')
  })

  it('appends a plain Length only when the row is a profile/pipe', () => {
    // Category `Profiles` is the second qualification: the CAD line of a
    // profile whose length key is the plain `Length`.
    expect(
      bomRowDisplayName(
        localRow(
          { Category: 'Profiles', Length: '500', Size: '80x80x4' },
          { name: 'SHS-CF-80x80x4' },
        ),
      ),
    ).toBe('SHS-CF-80x80x4-L500')
    // A piping component with a Length cell is not a cut-to-length row: its
    // length is already part of its designation and must stay plain.
    expect(
      bomRowDisplayName(
        localRow(
          { Category: 'Piping', Length: '86', Size: 'DN80' },
          { name: 'Tee-EN-10253-4-DN80xDN50x2-1.4404' },
        ),
      ),
    ).toBe('Tee-EN-10253-4-DN80xDN50x2-1.4404')
  })

  it('falls back to the row name when a generic row has no Size', () => {
    // Without a Size the generic designation cannot become a profile label, so
    // no length suffix qualifies either.
    expect(
      bomRowDisplayName(
        localRow({ Length: '3500' }, { name: '', number: '7' }),
      ),
    ).toBe('7')
    expect(
      bomRowDisplayName(localRow({ Material: 'S235JR' }, { name: '10290' })),
    ).toBe('10290')
  })

  it('keeps a fastener library row as its plain item number', () => {
    // PN-010328: a bolt's `Length` cell is already in its item number
    // (`M5x10`); appending it would print the length twice.
    expect(
      bomRowDisplayName({
        class: 'library',
        name: 'ButtonHead-ISO-7380-1-M5x10',
        number: '1',
        paths: [['ED1']],
        properties: {
          Category: 'Fasteners',
          Length: '10.000000',
          Size: 'M5',
          Type: 'Bolt',
        },
        itemNumber: 'ButtonHead-ISO-7380-1-M5x10',
        itemName: 'Button Head M5x10 ISO 7380-1',
      }),
    ).toBe('ButtonHead-ISO-7380-1-M5x10')
    expect(
      bomRowDisplayName({
        class: 'library',
        name: 'Collar-EN-1092-1-33-DN80x2',
        number: '3',
        paths: [['1097']],
        properties: { Category: 'Piping', Length: '12.000000', Size: 'DN80' },
        itemNumber: 'Collar-EN-1092-1-33-DN80x2',
      }),
    ).toBe('Collar-EN-1092-1-33-DN80x2')
  })

  it('appends the length of a library profile/pipe', () => {
    expect(
      bomRowDisplayName({
        class: 'library',
        name: 'SHS-CF-80x80x4',
        number: '6',
        paths: [['FFC']],
        properties: {
          Category: 'Profiles',
          ProfileLength: '500',
          ProfileLengthUnit: 'mm',
        },
        itemNumber: 'SHS-CF-80x80x4',
      }),
    ).toBe('SHS-CF-80x80x4-L500')
  })

  it('keeps a library row without a length as its plain item identity', () => {
    expect(
      bomRowDisplayName({
        class: 'library',
        name: 'Washer-ISO-7089-M10',
        number: '13',
        paths: [['F4D']],
        properties: { Size: 'M10' },
        itemNumber: 'Washer-ISO-7089-M10',
      }),
    ).toBe('Washer-ISO-7089-M10')
    // No item number: the item name, then the row name.
    expect(
      bomRowDisplayName({
        class: 'library',
        name: 'ROW',
        number: '1',
        paths: [['1']],
        itemName: 'Item name',
      }),
    ).toBe('Item name')
    expect(
      bomRowDisplayName({
        class: 'library',
        name: 'ROW',
        number: '1',
        paths: [['1']],
      }),
    ).toBe('ROW')
  })

  it('leaves xref rows and snapshots without a class on the row name', () => {
    // An xref row on 10272 names its target item; a pre-1.3.30 snapshot has no
    // class at all. Neither has a designation, and neither is guessed at.
    expect(
      bomRowDisplayName({
        class: 'xref',
        name: '10271',
        number: '2',
        paths: [['499']],
        itemNumber: '10271',
        properties: { Length: '10' },
      }),
    ).toBe('10271')
    expect(
      bomRowDisplayName({
        name: 'ISO 657-SQ PIPE',
        number: '6',
        paths: [['4F1']],
        properties: { Size: 'SHS80 X 80 X 4.0', Length: '3500' },
      }),
    ).toBe('ISO 657-SQ PIPE')
  })

  it('falls back to the number when the row has no name', () => {
    expect(bomRowDisplayName({ name: '', number: '9', paths: [['4F1']] })).toBe(
      '9',
    )
  })
})

describe('bomRowPart', () => {
  it('describes a snapshot row as a virtual part and echoes the row', () => {
    expect(
      bomRowPart({
        rowKey: 'r3',
        number: '10',
        name: 'BRACKET',
        quantity: '2',
        paths: [['499']],
      }),
    ).toEqual({
      part: {
        kind: 'bomRow',
        name: 'BRACKET',
        displayName: 'BRACKET',
        number: '10',
        quantity: '2',
        rowKey: 'r3',
      },
      bomRow: {
        rowKey: 'r3',
        number: '10',
        name: 'BRACKET',
        displayName: 'BRACKET',
        quantity: '2',
      },
    })
  })

  it('carries the additive class, CAD line and PDM identity cells', () => {
    const { part, bomRow } = bomRowPart(
      localRow(
        { Size: 'SHS80 X 80 X 4.0', Length: '3500', LengthUnit: 'mm' },
        { rowKey: 'r5', quantity: '6', number: '6' },
      ),
    )
    expect(part).toMatchObject({
      kind: 'bomRow',
      name: 'SHS80x80x4-L3500',
      displayName: 'SHS80x80x4-L3500',
      number: '6',
      quantity: '6',
      rowKey: 'r5',
      class: 'local',
      cadLine: '4',
      source: 'local',
      properties: {
        Size: 'SHS80 X 80 X 4.0',
        Length: '3500',
        LengthUnit: 'mm',
      },
    })
    // The echo keeps the row's own name next to the derived label.
    expect(bomRow.name).toBe('ISO 657-SQ PIPE')
    expect(bomRow.displayName).toBe('SHS80x80x4-L3500')
    expect(bomRow.class).toBe('local')
    expect(bomRow.properties).toEqual({
      Size: 'SHS80 X 80 X 4.0',
      Length: '3500',
      LengthUnit: 'mm',
    })
  })

  it('omits the cells the row does not carry', () => {
    const { part } = bomRowPart({
      number: '10',
      name: 'SOLID',
      paths: [['499']],
    })
    expect(part).toEqual({
      kind: 'bomRow',
      name: 'SOLID',
      displayName: 'SOLID',
      number: '10',
    })
    expect('quantity' in part).toBe(false)
    expect('rowKey' in part).toBe(false)
    expect('class' in part).toBe(false)
    expect('properties' in part).toBe(false)
  })
})

describe('nested-node resolver fixtures', () => {
  const candidate = candidateOf('10290', 'L Askeflange')

  it('resolves an exact root row', () => {
    const result = resolveNodePart(
      nodeOf('10290', { handles: ['3825E'] }),
      contextOf({
        candidates: [candidate],
        snapshot: snapshotOf([
          rowOf({ name: '10290', itemNumber: '10290', paths: [['3825E']] }),
        ]),
      }),
    )
    expect(result.resolution).toBe('handle')
    expect(result.part).toMatchObject({ itemNumber: '10290' })
  })

  it('does not let a deeper chain inherit the root row', () => {
    const result = resolveNodePart(
      nodeOf('10290/10284/Solid3D#5CAD', { handles: ['3825E', '891', '5CAD'] }),
      contextOf({
        candidates: [candidate],
        snapshot: snapshotOf([
          rowOf({ name: '10290', itemNumber: '10290', paths: [['3825E']] }),
        ]),
      }),
    )
    expect(result.resolution).toBe('unmatched')
    expect(result.part).toBeNull()
  })

  it('resolves a nested node through the second snapshot (10290 -> 10287 -> 6286)', () => {
    // Root drawing 10272: 10290 is an xref row at 3825E. Its own snapshot says
    // 10287 is an xref row at A55. 10287's snapshot has the local row 6286.
    const rootRows = [
      {
        ...row('10290', [['3825E']]),
        class: 'xref' as const,
        itemNumber: '10290',
      },
    ]
    const nested10290 = snapshotOf([
      {
        ...row('10287', [['A55']]),
        class: 'xref' as const,
        itemNumber: '10287',
      },
    ])
    const nested10287 = snapshotOf([
      {
        ...row('L Askeflange Askeudløb M8 2000mm_1', [['6286']]),
        class: 'local' as const,
      },
    ])
    const handles = ['3825E', 'A55', '6286']

    const first = findXrefAncestorRow(handles, rootRows)
    expect(first?.row.name).toBe('10290')
    expect(first?.suffix).toEqual(['A55', '6286'])

    const second = findXrefAncestorRow(first!.suffix, nested10290.rows)
    expect(second?.row.name).toBe('10287')
    expect(second?.suffix).toEqual(['6286'])

    const row6286 = matchNestedSnapshotRow(second!.suffix, nested10287.rows)
    expect(row6286).not.toBeNull()
    expect(bomRowDisplayName(row6286!)).toBe(
      'L Askeflange Askeudløb M8 2000mm_1',
    )
  })

  it('leaves a nested node unnamed when no row matches', () => {
    const rootRows = [
      {
        ...row('10290', [['3825E']]),
        class: 'xref' as const,
        itemNumber: '10290',
      },
    ]
    const nested = snapshotOf([
      {
        ...row('10287', [['A55']]),
        class: 'xref' as const,
        itemNumber: '10287',
      },
    ])
    const first = findXrefAncestorRow(['3825E', 'A55', '6286'], rootRows)
    expect(first).not.toBeNull()
    expect(findXrefAncestorRow(first!.suffix, nested.rows)).not.toBeNull()
    expect(matchNestedSnapshotRow(['6286'], snapshotOf([]).rows)).toBeNull()
  })
})

describe('resolveNodePart', () => {
  it('turns a joined row without an item number into a virtual part', () => {
    const result = resolveNodePart(
      nodeOf('Solid3D#4B0', { handles: ['499', '4B0'] }),
      contextOf({
        snapshot: snapshotOf([
          rowOf({
            rowKey: 'r0',
            name: 'LOCAL-1',
            number: '10',
            quantity: '3',
            paths: [['499', '4B0']],
          }),
        ]),
      }),
    )
    expect(result.resolution).toBe('bom')
    expect(result.part).toEqual({
      kind: 'bomRow',
      name: 'LOCAL-1',
      displayName: 'LOCAL-1',
      number: '10',
      quantity: '3',
      rowKey: 'r0',
    })
    expect(result.bomRow).toEqual({
      rowKey: 'r0',
      number: '10',
      name: 'LOCAL-1',
      displayName: 'LOCAL-1',
      quantity: '3',
    })
  })

  it('labels a local row with its designation, not the CAD line name', () => {
    const result = resolveNodePart(
      nodeOf('Solid3D#4B0', { handles: ['4B0'] }),
      contextOf({
        snapshot: snapshotOf([
          {
            rowKey: 'r5',
            number: '6',
            name: 'ISO 657-SQ PIPE',
            quantity: '6',
            class: 'local',
            cadLine: '4',
            source: 'local',
            properties: {
              Size: 'SHS80 X 80 X 4.0',
              Length: '3500',
              LengthUnit: 'mm',
            },
            paths: [['4B0']],
          },
        ]),
      }),
    )
    expect(result.resolution).toBe('bom')
    expect(result.part).toMatchObject({
      kind: 'bomRow',
      name: 'SHS80x80x4-L3500',
      displayName: 'SHS80x80x4-L3500',
      number: '6',
      quantity: '6',
      rowKey: 'r5',
      class: 'local',
    })
    expect(result.bomRow?.name).toBe('ISO 657-SQ PIPE')
    expect(result.bomRow?.displayName).toBe('SHS80x80x4-L3500')
  })

  it('resolves a joined row whose exact item number matches one candidate', () => {
    const result = resolveNodePart(
      nodeOf('10271', { handles: ['499'] }),
      contextOf({
        candidates: [candidateOf('10271', 'Stativ f. 3MW rev2 Cyklon')],
        snapshot: snapshotOf([
          rowOf({
            name: '10271',
            number: '2',
            itemNumber: '10271',
          }),
        ]),
      }),
    )
    expect(result.resolution).toBe('handle')
    expect(result.part).toEqual({
      itemId: 'item-master-10271',
      masterId: 'master-10271',
      itemNumber: '10271',
      name: 'Stativ f. 3MW rev2 Cyklon',
      itemType: 'Part',
      revision: 'A',
      state: 'Released',
    })
    expect(result.bomRow).toBeUndefined()
  })

  it('normalises the row item number exactly as the candidates are', () => {
    // Same `normalizeCadName` both sides: case, padding and a tool extension
    // on the connector's item number must not defeat an identity match.
    const result = resolveNodePart(
      nodeOf('SHS-CF-80x80x4', { handles: ['FFC'] }),
      contextOf({
        candidates: [candidateOf('SHS-CF-80x80x4')],
        snapshot: snapshotOf([
          rowOf({
            name: 'ISO 657-SQ PIPE',
            paths: [['FFC']],
            itemNumber: '  shs-cf-80x80x4.sldprt ',
          }),
        ]),
      }),
    )
    expect(result.resolution).toBe('handle')
    expect(result.part).toMatchObject({ itemNumber: 'SHS-CF-80x80x4' })
  })

  it('never links a row by its name or number cells', () => {
    // The rule this change adds: a row naming `10271` used to resolve to the
    // candidate of that name. The row has no `itemNumber`, so it is the part;
    // the name is a display label, and a matching name is not identity.
    const result = resolveNodePart(
      nodeOf('10271', { handles: ['499'] }),
      contextOf({
        candidates: [candidateOf('10271', '10271')],
        snapshot: snapshotOf([rowOf({ name: '10271', number: '10271' })]),
      }),
    )
    expect(result.resolution).toBe('bom')
    expect(result.part).toMatchObject({
      kind: 'bomRow',
      name: '10271',
      displayName: '10271',
      number: '10271',
    })
    expect(result.part).not.toHaveProperty('itemId')
    expect(result.bomRow?.number).toBe('10271')
  })

  it('takes the row as the part when its item number matches two candidates', () => {
    // The 10217 situation: duplicate item rows in the BOM carry one item
    // number. Picking either would be a confidently wrong link, so ambiguity
    // resolves to the virtual row, never to a coin flip.
    const result = resolveNodePart(
      nodeOf('Pipe-EN-10217-7-88.9x2', { handles: ['DD9'] }),
      contextOf({
        candidates: [
          candidateOf('10217', 'Pipe A', 'master-10217-a'),
          candidateOf('10217', 'Pipe B', 'master-10217-b'),
        ],
        snapshot: snapshotOf([
          rowOf({
            name: 'Pipe-EN-10217-7-88.9x2',
            number: '9',
            paths: [['DD9']],
            itemNumber: '10217',
          }),
        ]),
      }),
    )
    expect(result.resolution).toBe('bom')
    expect(result.part).toMatchObject({ kind: 'bomRow', itemNumber: '10217' })
    expect(result.part).not.toHaveProperty('itemId')
  })

  it('takes the row as the part when its item number matches no candidate', () => {
    const result = resolveNodePart(
      nodeOf('Pipe-EN-10217-7-88.9x2', { handles: ['DD9'] }),
      contextOf({
        candidates: [candidateOf('99999', 'Some Other Pipe')],
        snapshot: snapshotOf([
          rowOf({
            name: 'Pipe-EN-10217-7-88.9x2',
            number: '9',
            paths: [['DD9']],
            itemNumber: '10217',
          }),
        ]),
      }),
    )
    expect(result.resolution).toBe('bom')
    expect(result.part).toMatchObject({ kind: 'bomRow', itemNumber: '10217' })
  })

  it('reports a native node whose chain joins no row as unmatched', () => {
    // The key regression: before this rule the node fell through to the name
    // matcher and, with a candidate called `10271`, resolved `auto`. A native
    // DWG node has a chain; if it joins no row the drawing does not identify
    // it, and no label may stand in for that.
    const result = resolveNodePart(
      nodeOf('10271', { handles: ['999', 'ABC'] }),
      contextOf({
        candidates: [candidateOf('10271', '10271')],
        snapshot: snapshotOf([rowOf({ name: '10271', paths: [['499']] })]),
      }),
    )
    expect(result.resolution).toBe('unmatched')
    expect(result.part).toBeNull()
  })

  it('reports a native node without handles as unmatched', () => {
    // An xref placeholder or a pre-B2 leaf in an otherwise native model: the
    // snapshot is present (native), but the node has no chain to prove itself.
    const result = resolveNodePart(
      nodeOf('10271'),
      contextOf({
        candidates: [candidateOf('10271', '10271')],
        snapshot: snapshotOf([rowOf({ name: '10271' })]),
      }),
    )
    expect(result.resolution).toBe('unmatched')
    expect(result.part).toBeNull()
  })

  it('reports an ambiguous handle join as unmatched', () => {
    const result = resolveNodePart(
      nodeOf('Solid3D#4B0', { handles: ['499', '4B0'] }),
      contextOf({
        snapshot: snapshotOf([rowOf({ name: 'A' }), rowOf({ name: 'B' })]),
      }),
    )
    expect(result.resolution).toBe('unmatched')
    expect(result.part).toBeNull()
  })

  it('lets a manual link outrank the native identity', () => {
    const linked = candidateOf('X-1', 'X-1')
    const node = nodeOf('Solid3D#4B0', {
      nodeKey: 'Solid3D#4B0#1',
      handles: ['499'],
    })
    const result = resolveNodePart(
      node,
      contextOf({
        candidates: [linked],
        overrides: [[node.nodeKey, linked.masterId]],
        snapshot: snapshotOf([rowOf({ name: 'LOCAL-1' })]),
      }),
    )
    expect(result.resolution).toBe('manual')
    expect(result.part).toMatchObject({ itemNumber: 'X-1' })
    expect(result.bomRow).toBeUndefined()
  })

  it('lets a recorded "not a part" outrank the native identity', () => {
    const node = nodeOf('Solid3D#4B0', {
      nodeKey: 'Solid3D#4B0#1',
      handles: ['499'],
    })
    const result = resolveNodePart(
      node,
      contextOf({
        overrides: [[node.nodeKey, null]],
        snapshot: snapshotOf([rowOf({ name: 'LOCAL-1' })]),
      }),
    )
    expect(result.resolution).toBe('excluded')
    expect(result.part).toBeNull()
  })

  it('reports an override whose part has left the BOM as unmatched', () => {
    const node = nodeOf('THING', { nodeKey: 'THING#1' })
    const result = resolveNodePart(
      node,
      contextOf({ overrides: [[node.nodeKey, 'master-gone']] }),
    )
    expect(result.resolution).toBe('unmatched')
    expect(result.part).toBeNull()
  })

  it('keeps the name and path matcher when the item has no snapshot', () => {
    // A STEP/OCCT or legacy GLB leaf: there is no chain/row identity, so the
    // name and the instance path are all the identity the model offers.
    const auto = resolveNodePart(
      nodeOf('10271', { handles: ['499'], path: ['ASSY'] }),
      contextOf({ candidates: [candidateOf('10271', '10271')] }),
    )
    expect(auto.resolution).toBe('auto')
    expect(auto.part).toMatchObject({ itemNumber: '10271' })

    // The path fallback still applies for a handle-less model.
    const inPath = resolveNodePart(
      nodeOf('Tube', { path: ['PUC-1411 Handle Loop, DOM Tube, Bent'] }),
      contextOf({
        candidates: [candidateOf('PUC-1411', 'Handle Loop, DOM Tube, Bent')],
      }),
    )
    expect(inPath.resolution).toBe('auto')
    expect(inPath.part).toMatchObject({ itemNumber: 'PUC-1411' })

    // An ambiguous name still resolves to no part.
    const ambiguous = resolveNodePart(
      nodeOf('Bracket'),
      contextOf({
        candidates: [
          candidateOf('PN-1', 'Bracket'),
          candidateOf('PN-2', 'Bracket'),
        ],
      }),
    )
    expect(ambiguous.resolution).toBe('unmatched')
    expect(ambiguous.part).toBeNull()
  })
})
