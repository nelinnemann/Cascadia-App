#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * Report the CAD derivative rows that accumulate on items — READ ONLY.
 *
 *   node scripts/report-derivative-prune.mjs --base-url https://host/api/v1 \
 *     --token-file "$TEMP/CascadiaPdm/token.txt" [--out report.md] \
 *     [--format markdown|json] [--insecure] [--concurrency 4]
 *
 * Token: `--token`, `--token-file`, `CASCADIA_API_TOKEN`, or `CASCADIA_API_KEY`.
 * Base URL: `--base-url` or `CASCADIA_API_URL`.
 *
 * ## What it does
 *
 * A CAD conversion uploads its output (a `.glb` / `.stl` mesh) as a new
 * `vault_files` row every time. Since migration 0020 the writer records which
 * source file/version the derivative came from and removes the previous rows of
 * the same derivative chain, so accumulation cannot recur. Rows written before
 * that migration still carry the old accumulation, and they have no provenance
 * — this report lists them, per item, with a proposed keep/delete decision, for
 * an operator to review. **It deletes nothing**: it only issues GET requests,
 * and it never reads or writes the database.
 *
 * ## The rule
 *
 * Keep the newest derivative of each *source*, or of each *drawing* when the
 * source is unknown:
 *
 * - with provenance (rows written from migration 0020 on): one group per
 *   (item, source vault file id, format, applicability, branch);
 * - without provenance (every existing row): one group per (item, source
 *   drawing inferred from the output name, format, applicability, branch).
 *
 * Format and variant/branch are part of the group on purpose: a GLB and an STL
 * of the same drawing are both wanted, and two configurations are two files.
 * The proposal keeps the newest row of each group and proposes deleting the
 * rest. A row proposed for deletion whose `isLatestVersion` is true (or a keep
 * candidate whose flag is false) is flagged, because that is a data anomaly
 * worth looking at before anything is removed.
 *
 * Stale rows are only listed by the per-item endpoint — the instance-wide file
 * listing returns latest versions only — so this walks every item and reads its
 * files. No writes are issued anywhere.
 */

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

const DERIVATIVE_FORMATS = ['glb', 'stl']
/** Storage prefix only the CAD converters write; a person's upload never has it. */
const CONVERTER_OUTPUT_PREFIX = 'cad-output/'
const ITEM_PAGE_SIZE = 1000
/**
 * The read API is rate-limited per caller (the deployment default is ~1000
 * requests/minute, and another client — a cleanup run, a second verifier —
 * shares the same bucket). A clean read therefore retries politely and honours
 * `Retry-After`, rather than failing a report halfway through.
 */
const MAX_ATTEMPTS = 8
const MAX_RETRY_DELAY_MS = 10_000
/** A stuck socket must not hang the whole read: every request has a deadline. */
const REQUEST_TIMEOUT_MS = 30_000

function usage() {
  console.error(
    [
      'usage: node scripts/report-derivative-prune.mjs --base-url <url> [options]',
      '',
      '  --base-url <url>       API root, e.g. https://host/api/v1 (env CASCADIA_API_URL)',
      '  --token <token>        API bearer token (prefer --token-file)',
      '  --token-file <path>    file containing the bearer token (env CASCADIA_API_TOKEN/CASCADIA_API_KEY)',
      '  --out <path>           write the report to this file instead of stdout',
      '  --format <markdown|json>  report format (default markdown)',
      '  --insecure             accept a self-signed TLS certificate (local CA installs)',
      '  --concurrency <n>      concurrent file requests (default 2)',
      '  --min-interval-ms <n>  minimum spacing between request starts (default 400;',
      '                         the read API is rate-limited per caller and a cleanup',
      '                         or batch-convert run may share the same bucket)',
      '  --progress-file <path> append a progress line every 50 items read',
      '',
      'Read-only: only GET requests are issued; nothing is deleted.',
    ].join('\n'),
  )
}

function parseArgs(argv) {
  const options = {
    baseUrl: process.env.CASCADIA_API_URL ?? null,
    token: null,
    tokenFile: null,
    out: null,
    format: 'markdown',
    insecure: false,
    concurrency: 2,
    minIntervalMs: 400,
    progressFile: null,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const value = () => {
      const next = argv[index + 1]
      if (next === undefined) throw new Error(`${arg} needs a value`)
      index += 1
      return next
    }
    switch (arg) {
      case '--base-url':
        options.baseUrl = value()
        break
      case '--token':
        options.token = value()
        break
      case '--token-file':
        options.tokenFile = value()
        break
      case '--out':
        options.out = value()
        break
      case '--format':
        options.format = value()
        break
      case '--insecure':
        options.insecure = true
        break
      case '--concurrency':
        options.concurrency = Number.parseInt(value(), 10)
        break
      case '--min-interval-ms':
        options.minIntervalMs = Number.parseInt(value(), 10)
        break
      case '--progress-file':
        options.progressFile = value()
        break
      case '--help':
      case '-h':
        usage()
        process.exit(0)
        break
      default:
        throw new Error(`unknown argument: ${arg}`)
    }
  }
  if (!options.baseUrl)
    throw new Error('--base-url (or CASCADIA_API_URL) is required')
  if (!['markdown', 'json'].includes(options.format)) {
    throw new Error('--format must be markdown or json')
  }
  if (!Number.isInteger(options.concurrency) || options.concurrency < 1) {
    throw new Error('--concurrency must be a positive integer')
  }
  if (!Number.isInteger(options.minIntervalMs) || options.minIntervalMs < 0) {
    throw new Error('--min-interval-ms must be a non-negative integer')
  }
  options.baseUrl = options.baseUrl.replace(/\/+$/, '')
  return options
}

function resolveToken(options) {
  if (options.token) return options.token.trim()
  if (options.tokenFile) {
    return readFileSync(options.tokenFile, 'utf8').trim()
  }
  const fromEnv = process.env.CASCADIA_API_TOKEN ?? process.env.CASCADIA_API_KEY
  if (fromEnv) return fromEnv.trim()
  throw new Error(
    'No API token: pass --token-file/--token or set CASCADIA_API_TOKEN/CASCADIA_API_KEY',
  )
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Delay before the next attempt: `Retry-After` when sent, else exponential. */
function retryDelayMs(response, attempt) {
  const retryAfter = response?.headers?.get('retry-after')
  if (retryAfter) {
    const seconds = Number.parseFloat(retryAfter)
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000 + 100, MAX_RETRY_DELAY_MS)
    }
  }
  return Math.min(500 * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS)
}

/**
 * Global request pacer: at most one request start per `minIntervalMs`, shared
 * by every concurrent worker. This is the difference between a report that
 * finishes and one that collides with another API client and 429s forever.
 */
function createPacer(initialIntervalMs) {
  let nextStartAt = 0
  let intervalMs = initialIntervalMs
  return {
    async pace() {
      const now = Date.now()
      const waitMs = Math.max(0, nextStartAt - now)
      nextStartAt = Math.max(now, nextStartAt) + intervalMs
      if (waitMs > 0) await sleep(waitMs)
    },
    /** A 429 means another client is competing for the same bucket: back off. */
    slowDown() {
      intervalMs = Math.min(Math.max(intervalMs * 2, 500), 2_000)
    },
    speedUp() {
      if (intervalMs > initialIntervalMs)
        intervalMs = Math.max(initialIntervalMs, Math.round(intervalMs * 0.85))
    },
  }
}

function createApi(baseUrl, token, minIntervalMs) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  }
  const pacer = createPacer(minIntervalMs)
  let successesSinceRetry = 0
  async function getJson(path) {
    let lastError = null
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      let response = null
      try {
        await pacer.pace()
        response = await fetch(baseUrl + path, {
          headers,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
        if (response.status === 429 || response.status >= 500) {
          lastError = new Error(`GET ${path} -> HTTP ${response.status}`)
          if (response.status === 429) pacer.slowDown()
          if (attempt < MAX_ATTEMPTS) {
            await sleep(retryDelayMs(response, attempt))
            continue
          }
          const body = await response.text()
          throw new Error(
            `GET ${path} -> HTTP ${response.status} after ${MAX_ATTEMPTS} attempts: ${body.slice(0, 300)}`,
          )
        }
        if (!response.ok) {
          const body = await response.text()
          throw new Error(
            `GET ${path} -> HTTP ${response.status}: ${body.slice(0, 300)}`,
          )
        }
        const body = await response.json()
        successesSinceRetry += 1
        if (successesSinceRetry >= 20) {
          pacer.speedUp()
          successesSinceRetry = 0
        }
        return body
      } catch (error) {
        lastError = error
        if (response === null && attempt < MAX_ATTEMPTS && isRetryable(error)) {
          pacer.slowDown()
          await sleep(retryDelayMs(null, attempt))
          continue
        }
        throw error
      }
    }
    throw lastError
  }
  return { getJson }
}

function isRetryable(error) {
  if (error instanceof Error && error.name === 'TimeoutError') return true
  const cause = error instanceof Error ? error.cause : null
  const code = cause && typeof cause === 'object' ? cause.code : null
  return (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === 'UND_ERR_SOCKET' ||
    code === 'UND_ERR_CONNECT_TIMEOUT'
  )
}

/** Every item the caller can read, as `{ id, itemNumber, name }`. */
async function listItems(api) {
  const items = []
  let offset = 0
  for (;;) {
    const body = await api.getJson(
      `/items?limit=${ITEM_PAGE_SIZE}&offset=${offset}`,
    )
    const data = body.data ?? body
    const page = data.items ?? []
    for (const item of page) {
      items.push({
        id: item.id,
        itemNumber: item.itemNumber ?? null,
        name: item.name ?? null,
      })
    }
    offset += page.length
    const total = typeof data.total === 'number' ? data.total : null
    if (page.length === 0 || (total !== null && offset >= total)) break
    if (page.length < ITEM_PAGE_SIZE && total === null) break
  }
  return items
}

async function filesForItem(api, itemId) {
  const body = await api.getJson(`/items/${itemId}/files`)
  const data = body.data ?? body
  return Array.isArray(data.files) ? data.files : []
}

/** Run `worker` over `items`, at most `concurrency` at a time, preserving order. */
async function mapConcurrent(items, concurrency, worker) {
  const results = new Array(items.length)
  let next = 0
  async function run() {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await worker(items[index], index)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => run()),
  )
  return results
}

function formatOf(file) {
  const match = /\.(glb|stl)$/i.exec(file.originalFileName ?? '')
  return match ? match[1].toLowerCase() : null
}

/**
 * A converter output: the storage prefix and the mesh extension are what
 * identify it. Thumbnails share the prefix but not the extension, and a
 * person's upload has neither.
 */
function isDerivative(file) {
  return (
    typeof file.storagePath === 'string' &&
    file.storagePath.startsWith(CONVERTER_OUTPUT_PREFIX) &&
    formatOf(file) !== null &&
    DERIVATIVE_FORMATS.includes(formatOf(file))
  )
}

/** The drawing the derivative was made from, inferred from its output name. */
function inferredDrawing(file) {
  return (file.originalFileName ?? '')
    .replace(/\.(glb|stl)$/i, '')
    .toLowerCase()
}

function sourceLabel(file) {
  if (!file.derivativeSourceFileId) return 'unknown'
  const version =
    file.derivativeSourceFileVersion === null ||
    file.derivativeSourceFileVersion === undefined
      ? 'unknown'
      : file.derivativeSourceFileVersion
  return `${file.derivativeSourceFileId}@${version}`
}

/**
 * One group per derivative chain: (item, source — or inferred drawing when the
 * source is unknown, format, applicability, branch).
 */
function groupKey(itemId, file) {
  const source = file.derivativeSourceFileId
    ? `source:${file.derivativeSourceFileId}`
    : `drawing:${inferredDrawing(file)}`
  return [
    itemId,
    source,
    formatOf(file),
    JSON.stringify(file.applicability ?? null),
    file.branchId ?? '-',
  ].join('\u0000')
}

function newestFirst(a, b) {
  const uploaded = String(b.uploadedAt ?? '').localeCompare(
    String(a.uploadedAt ?? ''),
  )
  if (uploaded !== 0) return uploaded
  return String(b.id).localeCompare(String(a.id))
}

function buildReport({ baseUrl, items }) {
  const itemReports = []
  const warnings = []
  const summary = {
    itemsScanned: items.length,
    itemsWithDerivatives: 0,
    derivativeRows: 0,
    keep: 0,
    delete: 0,
    deleteBytes: 0,
    unknownProvenanceRows: 0,
    itemsWithProposedDeletions: 0,
    rowsWithProvenance: 0,
  }

  for (const item of items) {
    const derivatives = item.files.filter(isDerivative)
    if (derivatives.length === 0) continue
    summary.itemsWithDerivatives += 1

    const groups = new Map()
    for (const file of derivatives) {
      const key = groupKey(item.id, file)
      const group = groups.get(key)
      if (group) group.push(file)
      else groups.set(key, [file])
    }

    const rows = []
    for (const group of groups.values()) {
      group.sort(newestFirst)
      const [keep, ...remove] = group
      rows.push({ file: keep, decision: 'keep' })
      for (const file of remove) rows.push({ file, decision: 'delete' })
    }
    // Keep the report stable and readable: newest first within each item.
    rows.sort((a, b) => newestFirst(a.file, b.file))

    const deletions = rows.filter((row) => row.decision === 'delete')
    const itemReport = {
      itemId: item.id,
      itemNumber: item.itemNumber,
      itemName: item.name,
      rows: rows.map(({ file, decision }) => {
        const hasProvenance = Boolean(file.derivativeSourceFileId)
        if (hasProvenance) summary.rowsWithProvenance += 1
        else summary.unknownProvenanceRows += 1
        if (file.isLatestVersion !== (decision === 'keep')) {
          warnings.push(
            `${item.itemNumber ?? item.id}: ${modelLabel(file)} is proposed to ${decision} ` +
              `but its isLatestVersion=${file.isLatestVersion}`,
          )
        }
        return {
          decision,
          id: file.id,
          fileName: file.originalFileName,
          format: formatOf(file),
          sizeBytes: file.fileSize,
          createdAt: file.uploadedAt,
          fileVersion: file.fileVersion,
          isLatestVersion: file.isLatestVersion,
          source: sourceLabel(file),
          unknownProvenance: !hasProvenance,
          branchId: file.branchId ?? null,
          applicability: file.applicability ?? null,
          storagePath: file.storagePath,
        }
      }),
    }
    const itemDeleteBytes = deletions.reduce(
      (total, row) => total + (row.file.fileSize ?? 0),
      0,
    )
    itemReport.deleteBytes = itemDeleteBytes
    summary.derivativeRows += rows.length
    summary.keep += rows.length - deletions.length
    summary.delete += deletions.length
    summary.deleteBytes += itemDeleteBytes
    if (deletions.length > 0) summary.itemsWithProposedDeletions += 1
    itemReports.push(itemReport)
  }

  return {
    generatedAt: new Date().toISOString(),
    baseUrl,
    rule:
      'keep the newest derivative per source (per drawing when the source is unknown); ' +
      'format, applicability and branch are part of the source identity',
    note:
      'Read-only report. No row was deleted and no storage bytes were reclaimed; ' +
      'deleting a row only removes the listing.',
    summary,
    items: itemReports,
    warnings,
  }
}

function modelLabel(file) {
  return file.originalFileName ?? file.id
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

function toMarkdown(report) {
  const lines = []
  lines.push('# CAD derivative prune report (read-only)')
  lines.push('')
  lines.push(`- generated: ${report.generatedAt}`)
  lines.push(`- api: ${report.baseUrl}`)
  lines.push(`- rule: ${report.rule}`)
  lines.push(`- ${report.note}`)
  lines.push('')
  lines.push('## Summary')
  lines.push('')
  lines.push('| metric | value |')
  lines.push('| --- | --- |')
  lines.push(`| items scanned | ${report.summary.itemsScanned} |`)
  lines.push(
    `| items with derivative rows | ${report.summary.itemsWithDerivatives} |`,
  )
  lines.push(`| derivative rows | ${report.summary.derivativeRows} |`)
  lines.push(
    `| rows with unknown provenance | ${report.summary.unknownProvenanceRows} |`,
  )
  lines.push(`| proposed keep | ${report.summary.keep} |`)
  lines.push(`| proposed delete | ${report.summary.delete} |`)
  lines.push(
    `| bytes in proposed-delete rows | ${report.summary.deleteBytes} (${formatBytes(report.summary.deleteBytes)}) |`,
  )
  lines.push(
    `| items with >=1 proposed delete | ${report.summary.itemsWithProposedDeletions} |`,
  )
  lines.push('')

  for (const item of report.items) {
    lines.push(
      `### ${item.itemNumber ?? item.itemId}${item.itemName ? ` — ${item.itemName}` : ''}`,
    )
    lines.push('')
    lines.push(
      '| decision | derivative | size | created | version | latest | source | storage path |',
    )
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const row of item.rows) {
      lines.push(
        `| ${row.decision} | ${row.fileName} | ${row.sizeBytes} | ${row.createdAt ?? ''} | ` +
          `${row.fileVersion} | ${row.isLatestVersion} | ${row.unknownProvenance ? 'unknown' : row.source} | ` +
          `${row.storagePath ?? ''} |`,
      )
    }
    lines.push('')
  }

  if (report.warnings.length > 0) {
    lines.push('## Warnings')
    lines.push('')
    for (const warning of report.warnings) lines.push(`- ${warning}`)
    lines.push('')
  }
  return lines.join('\n')
}

async function main() {
  if (process.argv.includes('--insecure')) {
    // Node's fetch uses the undici client and honours this global; scoped to
    // this process only. Needed for installs whose TLS cert comes from a local
    // CA the host does not trust.
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    console.error(
      'warning: --insecure accepts any TLS certificate for this run only',
    )
  }
  const options = parseArgs(process.argv.slice(2))
  const token = resolveToken(options)
  const api = createApi(options.baseUrl, token, options.minIntervalMs)

  const items = await listItems(api)
  console.error(`scanned ${items.length} items; reading their files...`)
  let completed = 0
  const withFiles = await mapConcurrent(
    items,
    options.concurrency,
    async (item) => {
      const files = await filesForItem(api, item.id)
      completed += 1
      if (completed % 50 === 0) {
        const line = `${new Date().toISOString()} ${completed}/${items.length} items read\n`
        console.error(line.trimEnd())
        if (options.progressFile) appendFileSync(options.progressFile, line)
      }
      return { ...item, files }
    },
  )
  const report = buildReport({ baseUrl: options.baseUrl, items: withFiles })

  const rendered =
    options.format === 'json'
      ? JSON.stringify(report, null, 2)
      : toMarkdown(report)
  if (options.out) {
    writeFileSync(options.out, `${rendered}\n`, 'utf8')
    console.error(`wrote ${options.out}`)
  } else {
    process.stdout.write(`${rendered}\n`)
  }
  console.error(
    `derivative rows=${report.summary.derivativeRows} proposed delete=${report.summary.delete} ` +
      `bytes=${report.summary.deleteBytes} unknown provenance=${report.summary.unknownProvenanceRows}`,
  )
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
