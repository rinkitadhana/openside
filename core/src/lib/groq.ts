/**
 * Whisper on Groq (OpenAI-compatible speech-to-text). Same provider and model
 * as fireclip.
 */

import { openAsBlob } from "node:fs";
import path from "node:path";

const API = "https://api.groq.com/openai/v1";
export const GROQ_WHISPER_MODEL =
	process.env.GROQ_WHISPER_MODEL?.trim() || "whisper-large-v3-turbo";
/** Per-request upload limit on Groq's free tier. */
export const GROQ_MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_RETRIES = 4;

/**
 * Whisper drops "um"/"uh" unless the prompt itself is written that way
 * (OpenAI's documented trick); filler removal needs them.
 */
const VERBATIM_PROMPT =
	"Umm, let me think like, hmm... Okay, here's what I'm, uh, thinking.";

export interface WhisperWord {
	word: string;
	start: number;
	end: number;
}

export interface WhisperSegment {
	start: number;
	end: number;
	/** Whisper's own "this was not speech" probability. */
	no_speech_prob: number;
	avg_logprob: number;
}

export interface WhisperResult {
	language: string | null;
	words: WhisperWord[];
	segments: WhisperSegment[];
}

/** Live-check a Groq key: list the models it can use. */
export async function validateGroqKey(key: string): Promise<boolean> {
	try {
		const res = await fetch(`${API}/models`, {
			headers: { Authorization: `Bearer ${key}` },
			signal: AbortSignal.timeout(10_000),
		});
		return res.ok;
	} catch {
		return false;
	}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Transcribe one local audio file with word timestamps. Retries rate limits. */
export async function whisperTranscribe(
	key: string,
	file: string,
): Promise<WhisperResult> {
	for (let attempt = 0; ; attempt++) {
		const form = new FormData();
		form.append(
			"file",
			await openAsBlob(file, { type: "audio/ogg" }),
			path.basename(file),
		);
		form.append("model", GROQ_WHISPER_MODEL);
		form.append("response_format", "verbose_json");
		form.append("timestamp_granularities[]", "word");
		// Segments carry no_speech_prob, used to drop words made up in silence.
		form.append("timestamp_granularities[]", "segment");
		form.append("temperature", "0");
		form.append("prompt", VERBATIM_PROMPT);

		const res = await fetch(`${API}/audio/transcriptions`, {
			method: "POST",
			headers: { Authorization: `Bearer ${key}` },
			body: form,
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		if (res.ok) {
			const body = (await res.json()) as {
				language?: string;
				words?: WhisperWord[];
				segments?: WhisperSegment[];
			};
			return {
				language: body.language ?? null,
				words: body.words ?? [],
				segments: body.segments ?? [],
			};
		}
		const retryable = res.status === 429 || res.status >= 500;
		if (!retryable || attempt >= MAX_RETRIES) {
			const detail = (await res.text()).slice(0, 500);
			throw new Error(`Groq ${res.status}: ${detail}`);
		}
		const retryAfter = Number(res.headers.get("retry-after"));
		await sleep(
			Number.isFinite(retryAfter) && retryAfter > 0
				? retryAfter * 1000
				: 2000 * 2 ** attempt,
		);
	}
}
