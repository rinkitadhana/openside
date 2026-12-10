CREATE TYPE "LivestreamDestination" AS ENUM ('youtube', 'twitch');
CREATE TYPE "LivestreamStatus" AS ENUM ('starting', 'live', 'reconnecting', 'stopping', 'stopped', 'failed');

CREATE TABLE "SpaceLivestream" (
    "spaceId" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "destination" "LivestreamDestination" NOT NULL,
    "status" "LivestreamStatus" NOT NULL,
    "egressId" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SpaceLivestream_pkey" PRIMARY KEY ("spaceId"),
    CONSTRAINT "SpaceLivestream_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "SpaceLivestream_egressId_key" ON "SpaceLivestream"("egressId");
CREATE INDEX "SpaceLivestream_status_updatedAt_idx" ON "SpaceLivestream"("status", "updatedAt");
