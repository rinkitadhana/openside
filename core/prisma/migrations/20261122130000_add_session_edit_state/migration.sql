-- Editor cut list for SPACE takes.
ALTER TABLE "RecordingSession" ADD COLUMN IF NOT EXISTS "editState" JSONB;
ALTER TABLE "RecordingSession" ADD COLUMN IF NOT EXISTS "editUpdatedAt" TIMESTAMP(3);
