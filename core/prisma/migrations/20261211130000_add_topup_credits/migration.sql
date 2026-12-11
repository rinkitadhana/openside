-- Pro top-up packs: purchased recording time that never resets.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "topUpSeconds" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "TopUpOrder" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "seconds" INTEGER NOT NULL,
    "refunded" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TopUpOrder_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "TopUpOrder_userId_idx" ON "TopUpOrder"("userId");
DO $$ BEGIN
    ALTER TABLE "TopUpOrder" ADD CONSTRAINT "TopUpOrder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
