-- Usage copies created before this migration never received their definition's
-- vault-file references: only the design-clone job copied them, so a part
-- pulled into a design from another design (cross-design pull-in, or any other
-- caller of UsageService.createUsage) listed no files and rendered no CAD model
-- on its page. Copy the missing references now, in the same shape
-- UsageService.copyVaultFileReferences does it: same storage path (the vault
-- keeps one file), version, latest flag, applicability and primary/thumbnail
-- flags preserved, checkout state reset (a usage copy is never checked out).
--
-- Idempotent: a usage that already has any live file row is left alone.
INSERT INTO "vault_files" (
  "item_id",
  "file_name",
  "original_file_name",
  "file_size",
  "mime_type",
  "file_hash",
  "storage_type",
  "storage_path",
  "file_version",
  "is_latest_version",
  "uploaded_by",
  "file_category",
  "category_source",
  "is_primary_model",
  "is_item_thumbnail",
  "cad_metadata",
  "metadata",
  "applicability"
)
SELECT
  u."id",
  f."file_name",
  f."original_file_name",
  f."file_size",
  f."mime_type",
  f."file_hash",
  f."storage_type",
  f."storage_path",
  f."file_version",
  f."is_latest_version",
  f."uploaded_by",
  f."file_category",
  f."category_source",
  f."is_primary_model",
  f."is_item_thumbnail",
  f."cad_metadata",
  f."metadata",
  f."applicability"
FROM "items" u
JOIN "vault_files" f ON f."item_id" = u."usage_of"
WHERE u."usage_of" IS NOT NULL
  AND u."deleted_at" IS NULL
  AND u."is_current" = true
  AND f."deleted_at" IS NULL
  AND f."branch_id" IS NULL
  -- Do not touch a usage that already has live file rows of its own.
  AND NOT EXISTS (
    SELECT 1 FROM "vault_files" vf
    WHERE vf."item_id" = u."id" AND vf."deleted_at" IS NULL
  );
