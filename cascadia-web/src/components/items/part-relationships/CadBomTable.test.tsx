// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * `CadBomTable` — the local CAD parts table in the BOM tab.
 *
 * The data rules are unit-tested in `cadBom.test.ts`; this file covers what
 * only the rendered table can get wrong: the fixed columns (Name, Type, Qty)
 * and the dynamic property columns, the em dash for a missing value, the
 * click-to-sort headers, and the column menu that can never hide Name or Qty.
 *
 * Run: npx vitest run cascadia-web/src/components/items/part-relationships/CadBomTable.test.tsx
 */

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { CadBomTable } from './CadBomTable'
import type { CadBomRow } from './cadBom'

/** Two rows as `parseCadBom` would return them. */
const rows: Array<CadBomRow> = [
  {
    line: '2',
    cadName: 'Flange-EN-1092-1-DN80',
    type: 'Flange',
    quantity: '2',
    properties: { Standard: 'EN 1092-1', Size: 'DN80' },
  },
  {
    line: '10',
    cadName: 'Elbow-EN-10253-4-90-DN80x2',
    type: 'Elbow',
    quantity: '1',
    properties: {
      Standard: 'EN 10253-4',
      Size: 'DN80',
      ProfileLength: '1000.00',
    },
  },
]

/** The rendered body row at `index`, skipping the header row. */
function bodyRow(index: number): HTMLElement {
  const row = screen.getAllByRole('row')[index + 1]
  if (!row) throw new Error(`no body row ${index}`)
  return row
}

function headers(): Array<string> {
  return screen.getAllByRole('columnheader').map((header) => header.textContent)
}

describe('CadBomTable', () => {
  it('renders the fixed columns and one column per property key', () => {
    render(<CadBomTable rows={rows} />)
    expect(headers()).toEqual([
      'Name',
      'Type',
      'Qty',
      'Standard',
      'Size',
      'ProfileLength',
    ])
  })

  it('renders values verbatim and an em dash where a row has none', () => {
    render(<CadBomTable rows={rows} />)
    const flange = bodyRow(0)
    const elbow = bodyRow(1)
    expect(flange.textContent).toContain('EN 1092-1')
    // The flange has no ProfileLength; the elbow carries it verbatim.
    expect(flange.textContent).toContain('—')
    expect(elbow.textContent).toContain('EN 10253-4')
    expect(elbow.textContent).toContain('1000.00')
    // "1000.00" is never rendered as the number 1000.
    expect(elbow.textContent).not.toContain(' 1000 ')
  })

  it('defaults to Line order, numeric-aware', () => {
    render(<CadBomTable rows={rows} />)
    expect(bodyRow(0).textContent).toContain('Flange')
    expect(bodyRow(1).textContent).toContain('Elbow')
  })

  it('sorts a column ascending on first click and descending on the second', async () => {
    const user = userEvent.setup()
    render(<CadBomTable rows={rows} />)

    await user.click(screen.getByTitle('Sort by Name'))
    expect(bodyRow(0).textContent).toContain('Elbow')
    expect(bodyRow(1).textContent).toContain('Flange')
    expect(screen.getAllByRole('columnheader')[0]).toHaveAttribute(
      'aria-sort',
      'ascending',
    )

    await user.click(screen.getByTitle('Sort by Name'))
    expect(bodyRow(0).textContent).toContain('Flange')
    expect(bodyRow(1).textContent).toContain('Elbow')
    expect(screen.getAllByRole('columnheader')[0]).toHaveAttribute(
      'aria-sort',
      'descending',
    )
  })

  it('hides an optional column from the Columns menu but keeps Name and Qty', async () => {
    const user = userEvent.setup()
    render(<CadBomTable rows={rows} />)

    await user.click(screen.getByRole('button', { name: /columns/i }))
    expect(
      screen.queryByRole('menuitemcheckbox', { name: 'Name' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('menuitemcheckbox', { name: 'Qty' }),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Type' }))
    // Radix hides the rest of the page from the accessibility tree while the
    // menu is open, so close it before asserting what the table shows.
    await user.keyboard('{Escape}')

    expect(headers()).toEqual([
      'Name',
      'Qty',
      'Standard',
      'Size',
      'ProfileLength',
    ])
    // The Name and Qty cells survive the hidden Type column.
    const flange = bodyRow(0)
    expect(flange.textContent).toContain('Flange-EN-1092-1-DN80')
    expect(flange.textContent).toContain('2')
  })

  it('renders Name and Qty when every optional column is hidden', async () => {
    const user = userEvent.setup()
    render(<CadBomTable rows={rows} />)

    await user.click(screen.getByRole('button', { name: /columns/i }))
    for (const name of ['Type', 'Standard', 'Size', 'ProfileLength']) {
      await user.click(screen.getByRole('menuitemcheckbox', { name }))
    }
    await user.keyboard('{Escape}')

    expect(headers()).toEqual(['Name', 'Qty'])
    const flange = bodyRow(0)
    expect(flange.textContent).toContain('Flange-EN-1092-1-DN80')
    expect(within(flange).getAllByRole('cell')).toHaveLength(2)
  })
})
