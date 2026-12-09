CREATE TABLE "RecordingRequest" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "reservedSlots" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "RecordingRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RecordingRequestSubmission" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "recordingSessionId" TEXT NOT NULL,
    "guestName" TEXT NOT NULL,
    "extension" TEXT NOT NULL,
    "assetKey" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "submittedAt" TIMESTAMP(3),
    CONSTRAINT "RecordingRequestSubmission_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RecordingRequest_token_key" ON "RecordingRequest"("token");
CREATE INDEX "RecordingRequest_ownerId_createdAt_idx" ON "RecordingRequest"("ownerId", "createdAt");
CREATE UNIQUE INDEX "RecordingRequestSubmission_recordingSessionId_key" ON "RecordingRequestSubmission"("recordingSessionId");
CREATE INDEX "RecordingRequestSubmission_requestId_submittedAt_idx" ON "RecordingRequestSubmission"("requestId", "submittedAt");
CREATE INDEX "RecordingRequestSubmission_submittedAt_expiresAt_idx" ON "RecordingRequestSubmission"("submittedAt", "expiresAt");

ALTER TABLE "RecordingRequest" ADD CONSTRAINT "RecordingRequest_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecordingRequestSubmission" ADD CONSTRAINT "RecordingRequestSubmission_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "RecordingRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RecordingRequestSubmission" ADD CONSTRAINT "RecordingRequestSubmission_recordingSessionId_fkey" FOREIGN KEY ("recordingSessionId") REFERENCES "RecordingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
