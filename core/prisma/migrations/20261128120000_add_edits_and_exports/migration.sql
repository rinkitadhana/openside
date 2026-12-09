-- Editor documents and their rendered exports.
DO $$ BEGIN
  CREATE TYPE "ExportStatus" AS ENUM ('QUEUED', 'RENDERING', 'READY', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "Edit" (
    "id" TEXT NOT NULL,
    "recordingSessionId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'main',
    "name" TEXT NOT NULL,
    "state" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Edit_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "EditExport" (
    "id" TEXT NOT NULL,
    "editId" TEXT NOT NULL,
    "quality" INTEGER NOT NULL,
    "editVersion" INTEGER NOT NULL,
    "normalizeAudio" BOOLEAN NOT NULL DEFAULT true,
    "watermark" BOOLEAN NOT NULL DEFAULT false,
    "status" "ExportStatus" NOT NULL DEFAULT 'QUEUED',
    "progress" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "outputKey" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "durationMs" INTEGER,
    "fileSize" BIGINT,
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EditExport_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "Edit_recordingSessionId_kind_idx" ON "Edit"("recordingSessionId", "kind");
CREATE INDEX IF NOT EXISTS "EditExport_editId_createdAt_idx" ON "EditExport"("editId", "createdAt");
CREATE INDEX IF NOT EXISTS "EditExport_status_idx" ON "EditExport"("status");

DO $$ BEGIN
  ALTER TABLE "Edit" ADD CONSTRAINT "Edit_recordingSessionId_fkey" FOREIGN KEY ("recordingSessionId") REFERENCES "RecordingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "EditExport" ADD CONSTRAINT "EditExport_editId_fkey" FOREIGN KEY ("editId") REFERENCES "Edit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Carry over edits saved in the first format (one JSON column per session).
INSERT INTO "Edit" ("id", "recordingSessionId", "kind", "name", "state", "version", "createdAt", "updatedAt")
SELECT 'edit_' || rs."id", rs."id", 'main', 'Main edit', rs."editState", 1,
       COALESCE(rs."editUpdatedAt", CURRENT_TIMESTAMP), COALESCE(rs."editUpdatedAt", CURRENT_TIMESTAMP)
FROM "RecordingSession" rs
WHERE rs."editState" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "Edit" e WHERE e."recordingSessionId" = rs."id" AND e."kind" = 'main');
