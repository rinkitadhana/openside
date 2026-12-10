-- The edit as it was when Export was pressed.
ALTER TABLE "EditExport" ADD COLUMN IF NOT EXISTS "state" JSONB;
