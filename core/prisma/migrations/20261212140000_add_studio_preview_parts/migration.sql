ALTER TABLE "RecordingSession" ADD COLUMN "studioPreviewEnabled" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "RecordingSegment"
    ADD COLUMN "previewPartStart" INTEGER,
    ADD COLUMN "previewKey" TEXT,
    ADD COLUMN "previewDurationMs" INTEGER;

CREATE INDEX "RecordingSegment_participantRecordingId_previewPartStart_idx"
    ON "RecordingSegment"("participantRecordingId", "previewPartStart");
