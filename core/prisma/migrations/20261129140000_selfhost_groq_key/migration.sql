-- Transcripts moved from Deepgram to Whisper on Groq: the self-host key column
-- follows (the Deepgram key was never released, so nothing to carry over).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'SelfHostConfig' AND column_name = 'deepgramApiKey') THEN
    ALTER TABLE "SelfHostConfig" DROP COLUMN "deepgramApiKey";
  END IF;
END $$;
ALTER TABLE "SelfHostConfig" ADD COLUMN IF NOT EXISTS "groqApiKey" TEXT;
