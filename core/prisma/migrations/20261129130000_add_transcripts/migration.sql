-- Editor transcripts (one per track) and a bring-your-own Deepgram key.
ALTER TABLE "SelfHostConfig" ADD COLUMN IF NOT EXISTS "deepgramApiKey" TEXT;

DO $$ BEGIN
  CREATE TYPE "TranscriptStatus" AS ENUM ('QUEUED', 'PROCESSING', 'READY', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "Transcript" (
    "id" TEXT NOT NULL,
    "recordingSessionId" TEXT NOT NULL,
    "outputId" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT,
    "language" TEXT,
    "status" "TranscriptStatus" NOT NULL DEFAULT 'QUEUED',
    "wordsKey" TEXT,
    "wordCount" INTEGER,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Transcript_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "Transcript_outputId_key" ON "Transcript"("outputId");
CREATE INDEX IF NOT EXISTS "Transcript_recordingSessionId_idx" ON "Transcript"("recordingSessionId");

DO $$ BEGIN
  ALTER TABLE "Transcript" ADD CONSTRAINT "Transcript_recordingSessionId_fkey" FOREIGN KEY ("recordingSessionId") REFERENCES "RecordingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
