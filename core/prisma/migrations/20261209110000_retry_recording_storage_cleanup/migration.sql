CREATE TABLE "RecordingStorageCleanup" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "accessKey" TEXT,
    "secretKey" TEXT,
    "prefixes" TEXT[] NOT NULL,
    "keys" TEXT[] NOT NULL,
    "verifyAfter" TIMESTAMP(3) NOT NULL,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RecordingStorageCleanup_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RecordingStorageCleanup_nextAttemptAt_idx" ON "RecordingStorageCleanup"("nextAttemptAt");
