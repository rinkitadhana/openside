CREATE TABLE "EditRevision" (
    "editId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "state" JSONB NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EditRevision_pkey" PRIMARY KEY ("editId", "version")
);

CREATE TABLE "EditReview" (
    "id" TEXT NOT NULL,
    "exportId" TEXT NOT NULL,
    "token" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EditReview_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EditReviewComment" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "timeMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EditReviewComment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EditReview_exportId_key" ON "EditReview"("exportId");
CREATE UNIQUE INDEX "EditReview_token_key" ON "EditReview"("token");
CREATE INDEX "EditReviewComment_reviewId_createdAt_idx" ON "EditReviewComment"("reviewId", "createdAt");

ALTER TABLE "EditRevision" ADD CONSTRAINT "EditRevision_editId_fkey" FOREIGN KEY ("editId") REFERENCES "Edit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EditReview" ADD CONSTRAINT "EditReview_exportId_fkey" FOREIGN KEY ("exportId") REFERENCES "EditExport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EditReviewComment" ADD CONSTRAINT "EditReviewComment_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "EditReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;
