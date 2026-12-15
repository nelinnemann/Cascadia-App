-- Design workflow policies: one row per (design, change type) instead of the
-- five provisional columns on `designs` that the fork shipped first
-- (0018_design_workflow_policies). Upstream made the same feature a map table
-- because the set of change types is an API contract; a change type added later
-- needs no schema change.
--
-- Append-only reconciliation: this database already applied the fork lineage
-- (0000-0020), so the table arrives here as 0021 rather than reusing upstream's
-- 0017 slot. Existing column values are copied into the table first; the
-- columns stay in place for one deploy so a rollback of the application code
-- still has its data, and a later cleanup migration may drop them.
--
-- Zero rows are expected on production today (the feature shipped but no design
-- has a policy set), so the INSERT is a no-op there; it is written anyway so a
-- database that did set policies is not silently emptied.
CREATE TABLE IF NOT EXISTS "design_workflow_policies" (
	"design_id" uuid NOT NULL,
	"change_type" varchar(20) NOT NULL,
	"workflow_definition_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "design_workflow_policies_pk" PRIMARY KEY("design_id","change_type")
);--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_design_wf_policies_design') THEN
    ALTER TABLE "design_workflow_policies" ADD CONSTRAINT "fk_design_wf_policies_design" FOREIGN KEY ("design_id") REFERENCES "public"."designs"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_design_wf_policies_workflow') THEN
    ALTER TABLE "design_workflow_policies" ADD CONSTRAINT "fk_design_wf_policies_workflow" FOREIGN KEY ("workflow_definition_id") REFERENCES "public"."workflow_definitions"("id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_design_wf_policies_created_by') THEN
    ALTER TABLE "design_workflow_policies" ADD CONSTRAINT "fk_design_wf_policies_created_by" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_design_wf_policies_updated_by') THEN
    ALTER TABLE "design_workflow_policies" ADD CONSTRAINT "fk_design_wf_policies_updated_by" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_design_workflow_policies_workflow" ON "design_workflow_policies" USING btree ("workflow_definition_id");--> statement-breakpoint
INSERT INTO "design_workflow_policies" ("design_id", "change_type", "workflow_definition_id", "created_at", "created_by", "updated_at", "updated_by")
SELECT d.id, v.change_type, v.workflow_definition_id,
       COALESCE(d.created_at, now()), COALESCE(d.created_by, d.updated_by),
       COALESCE(d.updated_at, now()), d.updated_by
FROM "designs" d
CROSS JOIN LATERAL (VALUES
  ('ECO', d.eco_workflow_definition_id),
  ('ECN', d.ecn_workflow_definition_id),
  ('MCO', d.mco_workflow_definition_id),
  ('Deviation', d.deviation_workflow_definition_id),
  ('XCO', d.xco_workflow_definition_id)
) AS v(change_type, workflow_definition_id)
WHERE v.workflow_definition_id IS NOT NULL
  AND COALESCE(d.created_by, d.updated_by) IS NOT NULL
ON CONFLICT ("design_id", "change_type") DO NOTHING;
