CREATE TABLE "BrandPreset" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "aspect" TEXT NOT NULL,
    "background" TEXT NOT NULL,
    "captionStyle" TEXT NOT NULL,
    "captionHighlightColor" TEXT NOT NULL,
    "logo" BYTEA,
    "logoMime" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BrandPreset_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BrandPreset_ownerId_createdAt_idx" ON "BrandPreset"("ownerId", "createdAt");

ALTER TABLE "BrandPreset" ADD CONSTRAINT "BrandPreset_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
