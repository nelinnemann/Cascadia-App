-- Derivative provenance and automatic supersede.
--
-- A CAD conversion (DWG/STEP/IGES -> GLB and/or STL) uploads a derivative as a
-- new "vault_files" row and flags it the latest version of its name, but until
-- now nothing recorded which source file/version the derivative came from and
-- nothing removed the superseded rows. The observed result on production was
-- accumulation: item PN-010331 carried ten "PN-010331.dwg.glb" rows, one
-- latest and nine stale, all still listed by the item file endpoint. A PDM
-- that cannot say which drawing a mesh came from, and that keeps every mesh it
-- ever generated, is not the source of truth.
--
-- These four nullable columns are the provenance: the source vault row the
-- converter read, that row's file_version at conversion time, and the converter
-- identity/release. A derivative chain is the set of converter outputs with
-- the same (item, output file name, applicability, branch); the writers
-- (cascadia-workers-job and cascadia-workers-cad) now remove the previous rows
-- of their own chain when they store a new one, keeping the vault's storage
-- bytes.
--
-- Existing rows stay NULL on purpose: the source of a derivative written before
-- this migration is not knowable from the row, and a guessed value is worse
-- than an honest NULL. A dry-run report (scripts/report-derivative-prune.mjs)
-- groups those unknown-provenance rows "per drawing" (inferred from the output
-- file name) for the operator to review.
--
-- Additive and idempotent: no row is read or written, no default, no NOT NULL,
-- no constraint that validates existing rows. The index is non-unique because a
-- soft-deleted or superseded row may share a source with the live one; it
-- answers "which derivatives came from this source".
--
-- Rollback (only if the code deploy is rolled back too):
--   DROP INDEX IF EXISTS "idx_vault_files_derivative_source";
--   ALTER TABLE "vault_files"
--     DROP COLUMN IF EXISTS "derivative_source_file_id",
--     DROP COLUMN IF EXISTS "derivative_source_file_version",
--     DROP COLUMN IF EXISTS "derivative_converter",
--     DROP COLUMN IF EXISTS "derivative_converter_version";

ALTER TABLE "vault_files"
  ADD COLUMN IF NOT EXISTS "derivative_source_file_id" uuid,
  ADD COLUMN IF NOT EXISTS "derivative_source_file_version" integer,
  ADD COLUMN IF NOT EXISTS "derivative_converter" varchar(100),
  ADD COLUMN IF NOT EXISTS "derivative_converter_version" varchar(100);

CREATE INDEX IF NOT EXISTS "idx_vault_files_derivative_source"
  ON "vault_files" ("derivative_source_file_id");
