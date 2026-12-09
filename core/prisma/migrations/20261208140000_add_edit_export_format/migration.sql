CREATE TYPE "EditorExportFormat" AS ENUM ('mp4', 'wav', 'mp3');

ALTER TABLE "EditExport"
    ADD COLUMN "format" "EditorExportFormat" NOT NULL DEFAULT 'mp4',
    ALTER COLUMN "quality" DROP NOT NULL;
