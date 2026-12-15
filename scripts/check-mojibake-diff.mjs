// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * Reject mojibake introduced by a change.
 *
 * A UTF-8 file read as cp1252 and written back as UTF-8 turns an em dash into
 * three visible characters (U+00E2 U+20AC U+201D instead of U+2014) and an
 * accented letter into two. That is exactly what happened while resolving the
 * integration merge: the resolver read a UTF-8 source with the Windows default
 * encoding and wrote it back as UTF-8, so four lines (one of them a real UI
 * string) were corrupted this way.
 *
 *   node scripts/check-mojibake-diff.mjs [base]
 *
 * Defaults to `origin/main`. Scans the added lines of `<base>..HEAD` (all
 * files, minus the vendored trees whose own encoding is not ours) and fails on
 * any cp1252-mis-decoded sequence, printing file:line and the offending text.
 * Run it after resolving a merge or rebase, before committing the resolution.
 *
 * This is a review tool rather than a CI gate: on a merged branch the base ref
 * is a moving target, and the check is about the resolution work, not the
 * repository's whole history.
 */

import { execFileSync } from 'node:child_process'

const base = process.argv[2] ?? process.env.MOJIBAKE_BASE ?? 'origin/main'
// cp1252 mis-decoding of multi-byte UTF-8: U+00E2 followed by U+20AC/U+0080-U+009F,
// U+00C3 followed by U+0080-U+00BF, and the same shape for the other lead bytes.
const MOJIBAKE =
  /\u00e2\u20ac|\u00c3[\u0080-\u00bf]|\u00e2\u0153|\u00e2\u20ac\u017e|\u00f0\u0178|\u00c2[\u00a0-\u00bf]/

const diff = execFileSync(
  'git',
  ['diff', `${base}..HEAD`, '-U0', '--no-color', '--', '.', ':!**/vendor/**'],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
)

let file = null
let lineNumber = 0
const hits = []
for (const line of diff.split('\n')) {
  const fileMatch = line.match(/^\+\+\+ b\/(.+)$/)
  if (fileMatch) {
    file = fileMatch[1]
    continue
  }
  const hunk = line.match(/^@@ .* \+(\d+)/)
  if (hunk) {
    lineNumber = Number(hunk[1])
    continue
  }
  if (line.startsWith('+') && !line.startsWith('+++')) {
    if (MOJIBAKE.test(line)) {
      hits.push({ file, line: lineNumber, text: line.slice(1).trim() })
    }
    lineNumber += 1
  }
}

if (hits.length === 0) {
  console.log(`No mojibake in added lines of ${base}..HEAD.`)
  process.exit(0)
}
console.error(
  `Mojibake found in ${hits.length} added line(s) of ${base}..HEAD:`,
)
for (const hit of hits) {
  console.error(`  ${hit.file}:${hit.line} ${hit.text}`)
}
process.exit(1)
