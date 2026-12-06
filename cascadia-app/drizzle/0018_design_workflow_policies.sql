-- Additive design workflow policy columns. IF NOT EXISTS / duplicate-object
-- guards make this safe on a database that already applied the earlier
-- feature-branch migration of the same shape.
ALTER TABLE "designs" ADD COLUMN IF NOT EXISTS "eco_workflow_definition_id" uuid;--> statement-breakpoint
ALTER TABLE "designs" ADD COLUMN IF NOT EXISTS "ecn_workflow_definition_id" uuid;--> statement-breakpoint
ALTER TABLE "designs" ADD COLUMN IF NOT EXISTS "mco_workflow_definition_id" uuid;--> statement-breakpoint
ALTER TABLE "designs" ADD COLUMN IF NOT EXISTS "deviation_workflow_definition_id" uuid;--> statement-breakpoint
ALTER TABLE "designs" ADD COLUMN IF NOT EXISTS "xco_workflow_definition_id" uuid;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'designs_eco_workflow_definition_id_workflow_definitions_id_fk') THEN
    ALTER TABLE "designs" ADD CONSTRAINT "designs_eco_workflow_definition_id_workflow_definitions_id_fk" FOREIGN KEY ("eco_workflow_definition_id") REFERENCES "public"."workflow_definitions"("id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'designs_ecn_workflow_definition_id_workflow_definitions_id_fk') THEN
    ALTER TABLE "designs" ADD CONSTRAINT "designs_ecn_workflow_definition_id_workflow_definitions_id_fk" FOREIGN KEY ("ecn_workflow_definition_id") REFERENCES "public"."workflow_definitions"("id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'designs_mco_workflow_definition_id_workflow_definitions_id_fk') THEN
    ALTER TABLE "designs" ADD CONSTRAINT "designs_mco_workflow_definition_id_workflow_definitions_id_fk" FOREIGN KEY ("mco_workflow_definition_id") REFERENCES "public"."workflow_definitions"("id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'designs_deviation_workflow_definition_id_workflow_definitions_id_fk') THEN
    ALTER TABLE "designs" ADD CONSTRAINT "designs_deviation_workflow_definition_id_workflow_definitions_id_fk" FOREIGN KEY ("deviation_workflow_definition_id") REFERENCES "public"."workflow_definitions"("id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'designs_xco_workflow_definition_id_workflow_definitions_id_fk') THEN
    ALTER TABLE "designs" ADD CONSTRAINT "designs_xco_workflow_definition_id_workflow_definitions_id_fk" FOREIGN KEY ("xco_workflow_definition_id") REFERENCES "public"."workflow_definitions"("id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;