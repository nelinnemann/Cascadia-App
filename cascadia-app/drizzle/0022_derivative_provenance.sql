-- Derivative provenance, recorded as its own upstream migration.
--
-- This database already has the exact schema from the fork's 0020 (same four
-- nullable columns, same non-unique index), because both lineages grew the
-- feature independently. The journal still has to carry the upstream step so
-- the two histories reconcile in order; every statement is therefore
-- idempotent and a no-op on a database that applied 0020.
--
-- A derivative chain is the set of converter outputs with the same (item,
-- output file name, applicability, branch). The writers remove the previous
-- rows of their own chain; that supersede behavior stays in the fork (it is
-- production-proven and upstream can take it later).
ALTER TABLE "vault_files"
  ADD COLUMN IF NOT EXISTS "derivative_source_file_id" uuid,
  ADD COLUMN IF NOT EXISTS "derivative_source_file_version" integer,
  ADD COLUMN IF NOT EXISTS "derivative_converter" varchar(100),
  ADD COLUMN IF NOT EXISTS "derivative_converter_version" varchar(100);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vault_files_derivative_source"
  ON "vault_files" USING btree ("derivative_source_file_id");
