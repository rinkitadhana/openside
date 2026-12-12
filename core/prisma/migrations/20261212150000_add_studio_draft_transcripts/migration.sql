ALTER TABLE "RecordingSession" ADD COLUMN "studioDraftTranscript" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "StudioTranscriptBatch" (
    "recordingId" TEXT NOT NULL,
    "startSequence" INTEGER NOT NULL,
    "endSequence" INTEGER NOT NULL,
    "startMs" INTEGER NOT NULL,
    "endMs" INTEGER NOT NULL,
    "words" JSONB NOT NULL,
    CONSTRAINT "StudioTranscriptBatch_pkey" PRIMARY KEY ("recordingId", "startSequence"),
    CONSTRAINT "StudioTranscriptBatch_recordingId_fkey" FOREIGN KEY ("recordingId")
        REFERENCES "ParticipantRecording"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
