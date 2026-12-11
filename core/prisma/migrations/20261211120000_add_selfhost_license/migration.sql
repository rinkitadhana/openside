-- Self-host becomes a paid one-time license (Polar order).
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "selfHostLicensedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "selfHostOrderId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "User_selfHostOrderId_key" ON "User"("selfHostOrderId");

-- Grandfather everyone who already had validated self-host keys.
UPDATE "User" u
SET "selfHostLicensedAt" = NOW()
FROM "SelfHostConfig" c
WHERE c."userId" = u."id"
  AND c."lastValidatedAt" IS NOT NULL
  AND u."selfHostLicensedAt" IS NULL;
