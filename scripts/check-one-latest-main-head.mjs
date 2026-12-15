// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

/**
 * One latest main head — deploy/pre-deploy invariant check.
 *
 * Upstream #195 dropped `uq_vault_files_one_latest_main_head`, and this fork
 * enforces the rule in the writers instead (FileService.uploadFile and
 * FileService.restoreFile). Run this against the database an operator is about
 * to deploy onto, and again after the deploy:
 *
 *   DATABASE_URL=postgresql://… npm run db:check-one-latest
 *
 * Exits 1 when the database holds a branchless name with two current rows
 * (they would be inherited silently once the partial index is gone). Exits 2
 * when DATABASE_URL is not set.
 */

import postgres from 'postgres'

const url = process.env.DATABASE_URL?.trim()
if (!url) {
  console.error(
    'DATABASE_URL is not set. Point it at the database to check (read-only query).',
  )
  process.exit(2)
}

const sql = postgres(url, { max: 1, onnotice: () => {} })

try {
  const duplicateGroups = await sql`
    select item_id,
           lower(original_file_name) as file_name,
           coalesce(applicability, '{}'::jsonb) as applicability,
           count(*)::int as latest_rows
    from vault_files
    where is_latest_version = true
      and deleted_at is null
      and branch_id is null
    group by 1, 2, 3
    having count(*) > 1
    order by latest_rows desc, file_name
    limit 50
  `

  if (duplicateGroups.length > 0) {
    console.error(
      `one latest main head: FAIL — ${duplicateGroups.length} duplicate group(s)`,
    )
    for (const group of duplicateGroups) {
      console.error(
        `  item ${group.item_id} file ${group.file_name} applicability ${JSON.stringify(group.applicability)}: ${group.latest_rows} current rows`,
      )
    }
    console.error(
      'Resolve with a reviewed demote of the older rows before deploying (never a bulk delete).',
    )
    process.exitCode = 1
  } else {
    console.log('one latest main head: OK (0 duplicate groups)')
  }
} finally {
  await sql.end({ timeout: 5 })
}
