# Openside Editor: Research & Plan

_Research date: 2026-11-28. Branch: `feat/editor`._

Goal: let users edit their Openside recordings directly in the browser, the way
Riverside's editor works. Openside already records **per-participant tracks**, the same
starting point Riverside and Descript have.

---

## Status (2026-11-28)

**Done on `feat/editor`:**
- Phase 0: `editor-prepare` job (720p proxy + peaks on the general worker, no ffmpeg in the API); `Edit` + `EditExport` tables with versioned saves; shared `core/src/editor-shared/` module (types, cut math, layout, render plan) used by web and core.
- Phase 1: export worker role + `export` queue; chunked renderer (frame-exact pieces, rounded corners, names, watermark) + sample-exact audio pass + loudness normalization; Export panel with 720p/1080p/4K by plan, progress, downloads.

**Done 2026-11-29:**
- Editor is Pro and self-host only: `editor` entitlement, API returns `EDITOR_REQUIRES_PRO`, Edit button shows the plan picker on free plans.
- Proxies and waveforms are queued right after a track finalizes (Pro and self-host owners only).
- Export audio comes from the lossless WAV when there is one, re-synced to the master's audio by measuring the offset (the WAV ran 37–67 ms early).
- Exports can be cancelled (queued or mid-render) and removed (row and file).

**Phase 2 done 2026-11-29 (transcript on demand; switched from Deepgram to Whisper on Groq, as in fireclip):**
- `Transcript` table + `transcribe` queue (general worker); Whisper `whisper-large-v3-turbo` on Groq ($0.04/h). The worker extracts 16 kHz mono Opus (~11 MB/h), splits long tracks into ~15 min pieces at quiet points (Groq's 25 MB limit), uses a verbatim prompt to keep "um/uh", and drops Whisper's silence hallucinations (no_speech_prob + the speaker's own waveform). Words stored gzipped in R2.
- Self-host users bring their own Groq key (Settings → Self-host); platform uses `GROQ_API_KEY`.
- Transcript panel: click a word to seek, select words + Delete to cut, cut words struck through, live word highlight, search, SRT download.
- Remove filler words (skips fillers spoken over another speaker).
- Captions: outline/box, top/middle/bottom, size, spoken-word highlight; same font in preview and export; burned in with libass, timed on the export's frame-exact timeline.

**Deferred:**
- thumbnail sprites
- `EditSnapshot` (version history, phase 5)
- word corrections ("Correct" / "Correct all")
- fanning one export across several machines

## 0. TL;DR

**What we're building:** a Riverside-style editor for multi-track recordings:
- a canvas preview with scenes and layouts, and a timeline with one row per speaker
- text-based editing from the transcript
- AI cleanup: remove pauses, filler words and fluff, plus smart layouts
- captions and branding
- server-rendered MP4 export

**How the big editors are built (what's public):**

| Product | Preview (in the browser) | Export | Heavy AI |
|---|---|---|---|
| **Riverside** | Down-sampled preview in the browser. Runs on AWS. | Full-quality render after you press Export (almost certainly server-side; not published) | Server |
| **Descript** | WebCodecs decode + WebGL compositing + WebAudio. libav.js (FFmpeg in WASM) for demuxing and seeking. A "Media Transformation Server" streams edit-ready 2 s chunks. | WebCodecs in the browser today. Backend render is their stated goal. | Server (Studio Sound = multi-stage FFmpeg audio pipeline; Eye Contact; background removal) |
| **Kapwing** | WebCodecs for timeline thumbnails, IndexedDB for media | Server, FFmpeg filter graph. A "splice" fast path uses the concat demuxer (no re-encode). | Server |
| **Clipchamp** | In the browser | In the browser: FFmpeg-WASM with WebCodecs encoder stubs | n/a |

**Our approach: hybrid, same pattern as Riverside and Descript.**
- **Browser:** the preview and every editing interaction, drawn from **lightweight proxy files**.
- **Server:** the final render, plus transcription and AI.
- **One source of truth:** a versioned **edit document** (JSON) and a shared **layout engine** that both the browser and the server use to place videos.

**Tech:**
- **Frontend:** React 19, a Canvas2D compositor (WebGL later if needed), `<video>` elements on proxies now, and WebCodecs + Mediabunny later.
- **Backend:** Node/BullMQ workers running FFmpeg, building on the finalize/transcode workers we already run.
- **Transcription:** hosted speech-to-text (Deepgram or AssemblyAI) behind a provider interface, with self-hosted Whisper as the bring-your-own option.
- **LLM:** Claude (`claude-opus-5-5`) for clips, chapters, show notes and "fluff" detection.

**Infra:**
- **No new platforms for the MVP.** Same Railway API + workers, Redis/BullMQ, Postgres and R2.
- **New pieces:** about 4 new queues (`editor-prepare`, `transcribe`, `export`, `export-chunk`) and a dedicated export worker service.
- **GPU:** none needed until we self-host Whisper or ML audio enhancement (and Railway has no GPUs; use Modal or RunPod then).

**Rough running cost per 1-hour, 2-speaker episode** (all estimates):
- Proxies: about $0.05
- Transcription: about $0.30–0.60 hosted
- AI features: about $0.30–0.70
- Export: about $0.10–0.30 per render
- Storage: pennies per month

---

## 1. Riverside's editor: what it does

The editor was rebuilt and launched on Jul 16 2026 ("The New Riverside Editor"). It was
announced as part of Riverside 2.0 on Oct 27 2026. The Co-Creator AI was replaced by four
chat agents in Oct 2026.

### 1.1 Screen layout
- **Left sidebar:** project files (Source files, Edits, Magic Clips, Exports, Assets, Snapshots).
- **Center:** canvas (preview) on top, timeline below. The transcript is a collapsible panel beside the canvas.
- **Right tool rail:** Co-Creator/Agents, AI tools, Brand, Tracks, Text, plus layout/design panels.
- **Top bar:** aspect ratio, Undo, Export, help. A cloud icon opens Version history.
- **Panels:** all resizable and collapsible, so the transcript + canvas can go full width.

### 1.2 Timeline
- **Tracks:** collapsed (all tracks in sync, the default) or expanded (one row per speaker). A **lock** keeps tracks in sync, and unlocking lets you move them separately.
- **Split (S) is context-aware:**
  - with a clip selected: splits that clip
  - with nothing selected: splits everything at the playhead
  - with the scene bar selected: makes a scene boundary
- **Editing:** delete pieces, trim edges by dragging, rearrange pieces when unlocked, copy/paste. Drag a range and press Delete to cut it. Cuts can be restored.
- **Zoom and stepping:** ⌘/Ctrl+scroll zooms at the cursor. The ruler shows frames when zoomed in, and arrow keys step one frame.
- **Waveforms:** words are drawn on the waveform. Click a word to select its audio, and Shift-click selects a range.
- **Per-piece volume, overlays on their own tracks** (they snap to clip edges), and comment markers.
- **Jump to Start / Jump to End** buttons, and right-click menus (Nov 2026).

### 1.3 Text-based editing
- **Cutting:** select words in the transcript and press Delete to cut the media. "Keep only this" removes everything else. Restore works, and edits sync both ways with the timeline.
- **Fixing the transcript:** **Correct** (C) and **Correct all** fix transcript words, and a **Dictionary** remembers names. You can regenerate the transcript in another language, and search highlights matches on the timeline.
- **Exports:** transcript, subtitles (SRT/TXT), chapter list, comments. Export controls choose what's included: cut content, fillers, line length.

### 1.4 Scenes & layouts
- **Scenes:** the timeline is divided into scenes, and each scene sets the canvas layout.
- **Presets:** solo speaker, side by side, screen + cams, and others. **Similar scenes** applies a change to every scene with the same layout.
- **Free-form canvas:**
  - move, resize, crop or rotate any video
  - rounded corners (circular talking head), drop shadows, stacking order
  - snap to edges, and swap two cameras by dragging
- **Design:** corner radius, spacing, background image or colour, per-speaker colour correction, background replacement, auto-crop.
- **Smart Layouts:** switch scenes to whoever is talking. Settings: Style, **Frequency**, Cutaway, Video frame (fill/fit), optional Eye contact.
- **Transitions** sit between scenes (crossfade, duration editable). Zoom & pan effects too.

### 1.5 Captions
- **Presets and styling:** typeface, size, animation, two colours, case, lines, characters per line, alignment, corner radius, opacity. **Word-level caption styling** (Nov 2026).
- **Placement:** drag captions on the canvas, and **Hide in this scene** works per scene.
- **Export:** burned into the video at export. SRT/TXT downloads carry no styling.

### 1.6 Audio
- **Magic Audio:** noise, reverb and echo cleanup with a blend %. A reviewer advises staying at 10–25% for most content.
- **Per-speaker controls:** EQ (volume, frequency, gain, width).
- **Smart Mute:** mutes a track when that person isn't talking.
- **Remove pauses:** set a minimum pause length. A reviewer saw it sometimes clip the start or end of words.
- **Remove filler words:** um/uh, plus contextual "like" and "you know" with a per-item review (Oct 2026). The choice is mute, cut or both.
- **Find fluff:** flags rambling and off-topic chatter.
- **Music & sound-effect library** with fades.
- **Export-time options:** normalize audio and remove background noise.

### 1.7 AI / repurposing
- **Magic Clips:** short clips from the best moments, now with one-click b-roll and motion graphics. **Magic episode:** an automatic edit of the whole episode.
- **Text generation:** show notes, blog posts, social captions.
- **Agents (Oct 2026):** Producer, Editor, Clipper, Marketer. There's also an MCP server so Claude or ChatGPT can drive edits.
- **Generation:** AI b-roll and image/video generation, prompt-generated motion graphics.
- **Smooth cuts:** one-click smoothing of jump cuts.
- **Eye contact correction, VideoDub** (re-voice + lip-sync).
- **Credits:** heavy AI features cost credits.

### 1.8 Export, sharing & collaboration
- **Output:** MP4 at 720p, 1080p or 4K, 24 fps by default. Watermark on free plans. Normalize-audio and noise options.
- **Where it goes:** renders land on an **Exports** page as an async job. Also direct publishing to YouTube, Instagram, Apple Podcasts and Spotify, XML export for Premiere/Final Cut (Business plan), and Google Drive.
- **Review links:** comments on them, plus password or expiry protection.
- **Version history:** snapshots about every 15 min, restorable. Collaborators get an add-on.

### 1.9 How Riverside is built (what's public)
- **AWS:** "entirely built on top of AWS" (their AWS partner page).
- **Recording:** local recording on each guest's device, uploaded progressively. This is the same model as Openside.
- **Preview vs export:** the editor plays a **down-sampled preview**, and the export is full quality (third-party review).
- **Platforms:** Safari support for the editor arrived in Sep 2026, and the full editor runs inside the Mac app.
- **Stack hints from job posts:** Node.js, Kafka, MongoDB on AWS.
- **Unknown:** no engineering write-up exists. Riverside hasn't said whether it composites with WebGL or WebCodecs or how export rendering works. "Server-side render" is an inference from the async Exports page and the preview/export quality gap.

---

## 2. Other web editors: how they're built

### 2.1 Descript (the best public technical source)

Sources: Descript's engine blog post (Jul 2026), and Romain Beauxis's FOSDEM 2026 talk
"Bridging the gap between browser and backend media processing".

**What they rejected and why:**
- **HTML `<video>`:**
  - no frame-accurate stepping (`requestVideoFrameCallback` only partly helps)
  - hard to keep audio/video in sync across many layers
  - can't run in a Web Worker
- **Software decoding in WASM:** about half native speed, needs multi-threaded WASM, and is too slow at high resolutions.
- **Cloud rendering for preview:** needs a full upload before playback, plus a cloud GPU per active user.

**What they built:**
- **Demuxing and seeking: libav.js**, an FFmpeg WASM port Descript sponsored. It demuxes MP4/MOV/WebM/WAV and knows keyframe positions, so seeking is instant ("browsers have no demuxing API").
- **Decoding: WebCodecs.** Hardware decode for H.264, HEVC and VP8/9. The packets libav.js reads are turned into `EncodedVideoChunk` objects for the decoder.
- **Compositing: WebGL** for compositing and effects, **Canvas2D** for text. Their point: browser text rendering is far better than FFmpeg `drawtext`, but fonts and emoji differ by platform.
- **Audio:** WebAudio for playback. WebCodecs isn't used for audio because "not all browsers support it yet". libav.js decodes audio on the CPU.
- **Media Transformation Server (MTS):**
  - Takes a request of resolution + effects + timestamp and returns a **2-second, optimized MP4 segment** (full MP4, not HLS or fragmented MP4).
  - Built as a thin Rust layer over FFmpeg (libav).
  - Inserts keyframes every 0.5–1 s and scales the resolution to the viewport.
  - The first segment takes 500 ms–2 s, so they prefetch and cache.
- **Upload handoff:**
  1. Playback starts instantly from the local file while it uploads.
  2. When the upload finishes, the client switches its media URLs to MTS.
  3. Some features stay unavailable until MTS processing starts.
- **Client vs backend split:**
  - Client: filler-word removal (a **regex over the transcript**), basic cuts (timeline data updates), preview playback.
  - Backend: Overdub (voice synthesis), Studio Sound (a multi-stage FFmpeg audio pipeline), Eye Contact, background removal.
- **Open problem, browser-to-backend fidelity:**
  - Reproducing WebGL compositions pixel-perfect on a server is hard: GPU drivers, shader precision, colour space and blending all differ.
  - Candidates they're looking at: wgpu, headless GL, Google Dawn.
- **Codec and container facts (from their slides):**
  - WebCodecs is video only in practice (H.264, HEVC, VP8, VP9, AV1). AAC, Opus and MP3 go through `<audio>`/WebAudio or WASM instead.
  - MP4 is the safest container. MKV is not supported in Safari. MPEG-TS works only via HLS.
  - AV1 on Safari needs a hardware decoder (iPhone 15 Pro, M3 Macs).
  - Chrome on iOS is WebKit, so it behaves like Safari.
  - **VFR** (variable frame rate: screen recordings, phone video) breaks frame-index math, so you need a frame index → timestamp map and known keyframe positions.
- **Results:** 4K exports 2–3× faster after moving to WebCodecs. The old Electron path (FFmpeg → copies → WebGL) capped playback at about 720p on an average computer.

### 2.2 Kapwing
- **Render:** server-side. Most render time is spent in an **FFmpeg filter_complex** that combines layers and post-processes multi-scene videos.
- **Splice fast path:** simple cut-and-join projects use FFmpeg's **concat demuxer**, which joins clips without re-encoding.
- **Scaling limit:** the filter graph breaks past **a few hundred layers**. Subtitle-heavy projects therefore take a separate flow, which handles 1,000+ subtitles.
- **Browser:** WebCodecs in workers draws timeline thumbnails, because `<video>`-based thumbnailing made the UI janky. IndexedDB stores uploaded media.

### 2.3 Clipchamp (Microsoft)
- Fully in-browser editor. FFmpeg is compiled to WASM, with codec stubs that call out to WebCodecs' VideoEncoder.
- They found WebCodecs' default encoder behaviour wasn't quality-focused enough for an editor, which is why they built on FFmpeg.

### 2.4 Canva, CapCut web, Veed
- No public architecture write-ups. Canva hires for a "Video Web Engine", with WebGL/WebCodecs in the job descriptions.

### 2.5 Rendering-via-browser approaches
- **Remotion:**
  - Videos are React compositions, rendered frame by frame in headless Chrome (also Lambda).
  - **License:** free only for individuals and companies of up to 3 people; companies of 4+ need a paid licence. That's wrong for MIT-licensed, self-hosted Openside, so avoid it.
- **Replit's renderer:**
  - Headless Chrome with a fake clock (`Date.now`, `requestAnimationFrame` and timers all replaced). Each frame advances the clock and takes a screenshot.
  - Audio is captured by watching what the page *intends* to play, which has gaps.
  - This approach gives perfect browser fidelity but is slow and fragile.

### 2.6 Open-source pieces
| Project | What it is | License | Use for us |
|---|---|---|---|
| **Mediabunny** | TS demux/mux/convert toolkit (MP4, MOV, WebM, MKV, WAV, Ogg…) on top of WebCodecs. Runs in the browser and Node. Successor to mp4-muxer/webm-muxer. | MPL-2.0 | Phase-2 preview engine (demux + WebCodecs decode in a worker), filmstrip thumbnails, possible in-browser export of short clips |
| **libav.js** | FFmpeg compiled to WASM | LGPL (FFmpeg) | Fallback demuxer for odd containers (Descript's choice) |
| **OpenCut** | CapCut-style app (MIT, about 47k★), being rewritten from scratch | MIT | UI reference only |
| **OpenReel** | Browser editor on WebCodecs + WebGPU | MIT | Reference |
| **Miraiclip** | Headless editor engine (timeline, undo, WebGL render) | MIT | Too new to depend on |
| **Remotion / Twick** | Rendering framework / editor SDK | Paid for 4+ people / Sustainable Use License | Avoid (licence) |
| **Silero VAD** | Voice activity detection model | MIT | Better pause detection and smart mute than plain waveform thresholds |
| **CrisperWhisper** | Whisper fine-tuned for **verbatim** output (keeps um/uh) with accurate word timestamps | see repo | Self-hosted filler-word detection |
| **WhisperX** | Whisper large-v3 + alignment + pyannote diarization | BSD-style | Self-hosted transcription option |
| **DeepFilterNet** | Low-complexity real-time speech enhancement | MIT/Apache (verify) | CPU "Magic Audio" candidate |
| **Resemble Enhance** | Denoise + enhance (needs a GPU) | open source | GPU "Magic Audio" candidate |

---

## 3. Browser platform state (late 2026)

- **WebCodecs:**
  - Chromium: full support.
  - Safari 26: full support (16.4–18.x had partial or buggy support).
  - Firefox desktop: core support (about 130+).
  - **Firefox Android: none.**
  - Encoding is less uniform than decoding (e.g. no AAC encode in Firefox).
  - Always feature-detect with `isConfigSupported()`.
- **WebGPU:**
  - Chrome/Edge, and Safari 26 (macOS, iOS, iPadOS).
  - Firefox 141+ on Windows, and 145+ on Apple Silicon running macOS 26. Linux, Android and Intel Macs were still pending.
  - Verdict: **WebGL2 is still the safe compositing target.** WebGPU is an optional upgrade.
- **No demux/mux API in browsers.** That job needs a JS/WASM library (Mediabunny or libav.js).
- **`<video>` element:** easy and hardware-accelerated, but not frame-accurate and not available in workers. Fine for preview **if** the media has dense keyframes (that's the proxy job's purpose).

---

## 4. Architecture decisions

### 4.1 The core idea: one edit document, two renderers

```
Edit document (JSON, versioned, saved in Postgres)
  ├─ cuts[]        removed ranges on the take's shared timeline
  ├─ splits[]      edit points
  ├─ scenes[]      layout per time range (grid / solo / screen / custom)
  ├─ tracks{}      volume, mute, hide, audio fx per track
  ├─ canvas{}      aspect, background, radius, spacing, names
  ├─ captions{}    (next) style + per-scene visibility
  └─ overlays[]    (later) text / image / logo / music / b-roll
            │
   shared TS module: cutMath + layoutEngine (pure functions)
            │
   ┌────────┴─────────┐
 Browser preview      Server export
 Canvas2D/WebGL draw  FFmpeg filter graph built from the
 from proxy files     same tile rectangles, at full quality
```

Both sides call the **same** `layoutScene()` to get tile rectangles. The server turns
them into `crop/scale/overlay` filters, so geometry can't drift between the two. Text is
the one place they can differ; see 4.4.

**Decision:** move `cutMath.ts` + `layoutEngine.ts` into a shared folder (e.g.
`shared/editor/`) that both `web` and `core` import. Today they live in `web/`.

### 4.2 Preview pipeline

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| **A. `<video>` per track + one master clock + canvas compositor** (built) | Simple, hardware decode, works everywhere | Not frame-accurate; sync relies on a drift-correction loop; heavy with 4K masters | **MVP, but switched to proxies** |
| B. Mediabunny demux + WebCodecs decode in a worker + OffscreenCanvas/WebGL | Frame-accurate, filmstrips, scales to many tracks, unlocks in-browser export | Weeks of work; audio via WebAudio is its own engine | **Phase 3+**, when we need frame stepping or filmstrips |
| C. Server-streamed chunks (Descript MTS style) | Effects applied server-side, adaptive resolution | Needs a stateful-ish segment service and cache | Not needed: our media is already uploaded and finalized |

**Proxies are the most important preview fix.** Riverside previews down-sampled media,
and Descript serves keyframes every 0.5–1 s at the viewport's resolution. We'll generate,
per track:
- a 720p H.264 proxy with a keyframe every second (`-g fps -keyint_min fps -sc_threshold 0`) and `+faststart`
- AAC audio, or Opus in MP4
- the waveform peaks file
- a sprite sheet of thumbnails (optional, for a filmstrip)

This runs in a worker job right after finalization (or the first time the editor opens).
The editor plays proxies, and the export uses the masters.

### 4.3 Export pipeline

| Option | Verdict |
|---|---|
| **Server FFmpeg, built from the edit document** | **Chosen.** Full quality, no strain on the user's laptop, works on every browser, matches the existing worker fleet. Same approach as Kapwing and Riverside. |
| In-browser WebCodecs + Mediabunny export | Later, for **short clips only** (instant 9:16 clip export). Long 4K exports in the browser fail on memory, background tabs and Firefox Android. |
| Headless Chrome replaying the canvas (Remotion/Replit style) | No: slow, fragile, heavy infra. Only worth it if we add complex WebGL effects. |

**Chunked, parallel render** avoids Kapwing's "few hundred layers" filter-graph limit and
cuts wall time:
1. Turn the edit into an **output timeline**: a list of `(keptRange, scene)` pieces.
2. Group pieces into **chunks** of about 30–120 s along scene/cut boundaries. Each chunk is its own `export-chunk` job: trim the inputs, build the layout overlays for that chunk's scenes, burn captions, and encode H.264 with identical settings starting on an IDR frame.
3. Render **audio once** as a continuous pass: per-track trim + `volume` + `amix`, then loudness normalization. This avoids clicks at chunk joins and allows two-pass loudnorm.
4. **Concat** the video chunks with the concat demuxer (`-c copy`), mux in the audio, add `faststart`, and upload to R2.
5. Progress = finished chunks / total, pushed over Socket.IO.

**Inputs:**
- Video: the video masters (up to 4K), scaled to the export size.
- Audio: the **lossless WAV** tracks (`audioWavKey`). We already capture these, which is better than Riverside's Opus audio.

**Output presets:** 720p, 1080p, 4K. Frame rate = the session's `targetFps`. MP4
(H.264/AAC), plus an audio-only MP3/WAV option.

**Plans:** DEMO plans keep the existing watermark.

### 4.4 Text, captions and fonts
- **Server:** burn captions through **ASS subtitles + libass** (FFmpeg `subtitles` filter). ASS handles styling, outlines, positioning and karaoke-style word highlighting, which is enough for animated word-level captions.
- **Browser:** draw the same captions with Canvas2D, using the **same font files** (bundle a curated set and pass `fontsdir` to FFmpeg).
- **Limits:** no emoji in captions for v1. Descript's warning is that emoji differ per platform.
- **Later:** if pixel-perfect text matters, render text overlays in the browser to transparent PNGs and upload them as overlay assets.

### 4.5 Transcript and text-based editing
- **Transcribe each participant's track separately.** Every track is one speaker, so speaker labels come for free with no diarization model. This is the advantage of separate tracks.
- **Storage:**
  - Words: `{text, startMs, endMs, confidence, trackId}` in the take's shared timeline time.
  - Saved as a gzip JSON file in R2, with a `Transcript` row in Postgres.
  - User corrections live in the edit document as overrides, so a re-transcribe doesn't wipe them.
- **Editing behaviour:**
  - Deleting words in the transcript **creates cuts**. Cuts stay the single source of truth, which keeps transcript and timeline in sync both ways.
  - Fillers: a regex/list over a **verbatim** transcript, done in the browser like Descript. That needs a speech-to-text engine that keeps "um/uh": standard Whisper drops them, while CrisperWhisper keeps them. For Deepgram or AssemblyAI, check their filler-word options.
  - Pauses: word gaps + VAD instead of waveform thresholds. This also fixes the "clipped word starts" problem a reviewer saw in Riverside.

### 4.6 Audio processing (export, server-side)
- **Per track:** `volume`, mute, optional `highpass` + `afftdn` (FFmpeg noise reduction) or `arnndn` (RNNoise) as cheap CPU cleanup.
- **"Magic Audio" v2:** DeepFilterNet on CPU with a blend %, as a pre-pass job that caches the cleaned WAV.
- **Mix:** `loudnorm` two-pass to the target. That's −16 LUFS for podcasts and −14 LUFS for YouTube (common published targets; verify for our presets).
- **Smart Mute:** VAD per track produces a gain envelope that ducks a track while its speaker is silent.

### 4.7 AI features (LLM)
- **Model:** Claude Opus 5.5 (`claude-opus-5-5`, $4 input / $20 output per million tokens) on the transcript with timestamps. Use structured outputs for JSON.
  - Clips: start/end, title, hook.
  - Chapters, show notes, social posts.
  - "Fluff": ranges to suggest cutting.
- **Cost:** a 1-hour transcript is about 15–25k tokens. Running 4 tasks on it with **prompt caching** (the transcript is the cached prefix) costs about $0.30–0.70 per episode. The **Batch API** halves that for non-urgent runs.
- **Smart layouts:** stay deterministic (speaker activity from per-track audio). They don't need an LLM.

---

## 5. What Openside has today (branch `feat/editor`)

| Area | Status |
|---|---|
| Editor route `/dashboard/editor/:sessionId`, **Edit** button on meeting takes (host only) | ✅ |
| API: `GET /api/editor/:sessionId`, `PUT …/edit` (2 MB limit), `GET …/peaks/:outputId` | ✅ |
| Edit document v2 (cuts, splits, scenes, tracks, canvas) with server validation; v1 saves upgrade | ✅ |
| Canvas compositor preview: grid, solo, screen + cams; 16:9, 1:1, 9:16; background, corners, spacing, names | ✅ |
| Synced multi-track playback (one clock, drift correction, waits for buffering, skips cuts) | ✅ |
| Timeline: ruler, scene bar (select, split, drag edges), waveforms, splits, piece select, range select, snapping, zoom | ✅ |
| Undo/redo (zundo, sliders = one step), autosave with retry | ✅ |
| Tools: Remove pauses and Smart layouts (from waveforms), track volume/mute/hide | ✅ |
| **Gaps found during this research** | |
| Peaks are built with ffmpeg **inside the API process**. The queue module's rule is "the API server must NEVER run ffmpeg in-process". | ❌ move to a worker |
| Preview plays **full-res masters** (up to 4K × N tracks) | ❌ needs proxies |
| Edit state is one JSON column on `RecordingSession`, so one edit per take and no clips or versions | ⚠️ needs an `Edit` model |
| No export, no transcript, no captions | ❌ |

---

## 6. What we need: feature plan

Estimates are focused build time for this codebase, before polish and QA.

### Phase 0: foundations (~2 days)
1. **`editor-prepare` job** (general worker): per track, build the 720p proxy (keyframe every second), waveform peaks and a thumbnail sprite, all in R2. Removes ffmpeg from the API.
2. **Data model:** `Edit` (many per take: `main`, `clip`), `EditSnapshot` (version history), `EditExport`, `Transcript`. Migrate the `editState` column into `Edit`.
3. **Shared module:** move `cutMath` + `layoutEngine` to a shared folder used by `web` and `core`.

### Phase 1: export MVP (~4–5 days)
4. Export job: chunked video render + one audio pass + concat (section 4.3). Covers cuts, scenes/layouts, design, volume/mute/hide, loudnorm.
5. Export panel: quality (720p/1080p/4K), progress, an Exports list with download links, watermark rules per plan.
6. Metering and limits: decide whether exports count against the plan (see open questions).

### Phase 2: transcript and captions (~1.5–2 weeks)
7. `transcribe` job per track, behind a provider interface (Deepgram/AssemblyAI, or BYO self-hosted Whisper).
8. Transcript panel:
   - click a word to seek, current word highlighted while playing
   - select + Delete to cut, Correct / Correct all
   - search with hits shown on the timeline
9. Filler words: detect, review, cut or mute. Pauses from word gaps + VAD.
10. Captions: style presets, position on the canvas, per-scene hide, preview drawing, ASS burn-in on export, SRT/VTT download.

### Phase 3: audio polish (~3–4 days)
11. Noise reduction (afftdn/arnndn now, DeepFilterNet later) with a blend %. Smart Mute. Per-track EQ presets.
12. Music track (upload or library) with fades and ducking under speech.

### Phase 4: AI repurposing (~1 week)
13. Magic-Clips-style job: the LLM picks highlights, which become `clip` edits (9:16, solo layout following the speaker, captions on).
14. Chapters, show notes, social posts. Fluff suggestions shown as removable ranges.

### Phase 5: canvas and branding (~2–3 weeks)
15. Free-form layout: drag, resize, crop, rotate tiles; circle crop; shadows; "similar scenes".
16. Brand kit: logo (position), colours, fonts, caption presets. Text overlays and lower thirds. Image and b-roll overlays from uploads.
17. Transitions between scenes (crossfade, plus zoom/pan later).
18. Version history UI (snapshots), review link with comments (we already have comments on recordings).

### Later
- **WebCodecs + Mediabunny engine:** frame-accurate stepping, filmstrips, instant in-browser clip export.
- **Collaboration** (CRDT/Yjs), **unlocked tracks** (moving one speaker's piece independently).
- **Heavier AI:** eye contact, background replacement, AI b-roll, dubbing. All GPU, all later.

---

## 7. Tech stack

| Layer | Choice | Why |
|---|---|---|
| Editor UI | React 19 + Tailwind (existing), Zustand + zundo (state/undo) | Already in use; small; undo comes free |
| Timeline | Custom Canvas2D (built) | Library timelines are clip-drag oriented and `react-timeline-editor` depends on `react-virtualized`; ours is built for podcasts |
| Preview compositor | Canvas2D now, WebGL2 when we add effects or transitions | WebGPU support is still patchy on Firefox and Linux |
| Preview media | `<video>`/`<audio>` on **proxies**, then Mediabunny + WebCodecs in a worker | Proxies fix seek and decode cost; WebCodecs when we need frame accuracy |
| Layout / cut math | Shared pure TS module (web + core) | Preview and export geometry stay identical |
| Export render | FFmpeg (`ffmpeg-static`) in BullMQ workers, chunked + concat | Matches existing workers; Kapwing-proven pattern |
| Captions | ASS + libass on the server; Canvas2D in preview; bundled fonts | Styled, positioned, word-level captions |
| Audio | FFmpeg filters (volume, amix, loudnorm, afftdn/arnndn), DeepFilterNet later | No GPU needed |
| Transcription | Provider interface: Deepgram or AssemblyAI (hosted) / WhisperX or CrisperWhisper (self-host) | Hosted = simplest; self-host for privacy-minded self-hosters |
| VAD | Silero VAD (worker, CPU) | Accurate pauses and Smart Mute |
| LLM | Claude `claude-opus-5-5` via `@anthropic-ai/sdk`, structured outputs, prompt caching, Batch API | Clips, chapters, notes, fluff |
| Realtime progress | Socket.IO (existing) | Export and transcribe progress |

---

## 8. Infra

### 8.1 Topology

```mermaid
flowchart LR
  B[Browser editor] -->|edit JSON, export request| API[core API]
  B -->|stream proxies / peaks / sprites| R2[(R2)]
  API --> DB[(Postgres: Edit, EditExport, Transcript)]
  API -->|enqueue| Q[(Redis / BullMQ)]
  Q -->|editor-prepare| GW[General worker]
  Q -->|transcribe| GW
  Q -->|export, export-chunk| EW[Export worker - new service]
  GW <--> R2
  EW <--> R2
  GW -.->|hosted STT| STT[Deepgram / AssemblyAI]
  GW -.->|LLM| CL[Claude API]
  GW -.->|optional self-host STT| GPU[Modal / RunPod GPU]
  API -->|progress| B
```

### 8.2 Queues & workers
| Queue | Worker | Work | CPU profile |
|---|---|---|---|
| `editor-prepare` | general | proxy (720p), peaks, thumbnail sprite per track | ~5–10 min CPU per track-hour (estimate) |
| `transcribe` | general | upload WAV to STT or self-host, store words JSON | I/O bound when hosted |
| `export` | **export** (new) | plan chunks, audio pass, concat, upload | moderate |
| `export-chunk` | **export** | render one 30–120 s chunk | CPU heavy; scale out |
| `ai` | general | LLM tasks on the transcript | I/O bound |

- **Export worker as its own service** (like `finalize`), so a long 4K export never delays finalization or proxies.
- **Same build** with a new `--role=export`, Serverless/wake-on-demand like today's workers.
- **Bigger instances** (8+ vCPU) for the export worker.

### 8.3 Storage layout (R2)
```
spaces/{spaceId}/sessions/{sessionId}/{participantId}/{kind}/
  master.mp4 | master.webm      (existing)
  audio.wav                     (existing PCM master)
  editor/proxy-720.mp4          new
  editor/peaks.bin              new (25 peaks/s, 8-bit)
  editor/sprite-{n}.jpg         new
spaces/{spaceId}/sessions/{sessionId}/edits/{editId}/
  transcript.json.gz            new
  exports/{exportId}.mp4        new
  exports/{exportId}/chunks/*   temp, deleted after concat
```
Retention follows the existing retention service. Proxies and chunks are rebuildable, so
they can expire sooner than masters.

### 8.4 Cost model: 1 h episode, 2 speakers (estimates; measure before pricing plans)
| Item | Estimate |
|---|---|
| Proxies (2 track-hours) | ~10–20 vCPU-min, about **$0.01–0.05** |
| Transcription, hosted (2 track-hours) | Deepgram ~$0.26/h, AssemblyAI ~$0.15–0.21/h, so **~$0.30–0.60** |
| Transcription, self-host GPU | WhisperX on an L4 (~$0.48–0.85/h serverless): **~$0.06–0.20** + ops work |
| LLM features | **~$0.30–0.70** (Opus 5.5, cached transcript); about half with Batch |
| Export 1080p | x264 `veryfast` does ~1.4–2.8× realtime at 1080p30 for a single input; compositing 2–4 inputs is slower. Say ~60–240 vCPU-min, about **$0.05–0.30**. Measure with `ffmpeg -benchmark` on our instance. |
| Storage | Proxies ~0.6–0.8 GB per track-hour at ~1.5 Mbps; R2 ~$0.015/GB-month, egress free |

vCPU-minute → $ conversions assume roughly Railway's per-vCPU-month rate; check current pricing.

### 8.5 GPU
- **Railway has no GPUs.** The MVP needs none: export, audio and VAD all run on CPU.
- **When we need GPUs** (self-hosted Whisper, Resemble Enhance, eye contact), use a serverless GPU provider (Modal or RunPod, L4 ≈ $0.48–0.85/h), called from the general worker.

### 8.6 Self-hosting
Openside lets users bring their own LiveKit + R2. The editor should match that:
- **Export, proxies, audio, VAD:** pure FFmpeg/CPU in the user's own workers. No extra keys.
- **Transcription:** bring your own Deepgram/AssemblyAI key, **or** point at a self-hosted Whisper endpoint (whisper.cpp / faster-whisper). Store the keys encrypted like `SelfHostConfig`.
- **AI features:** bring your own Anthropic key, or the features are hidden.

---

## 9. Data model changes (Phase 0)

```prisma
model Edit {
  id                 String   @id @default(cuid())
  recordingSessionId String
  kind               String   @default("main") // main | clip
  name               String
  state              Json     // edit document (v2+)
  version            Int      @default(1)       // optimistic concurrency
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt
  snapshots          EditSnapshot[]
  exports            EditExport[]
}
model EditSnapshot { id String @id @default(cuid()); editId String; state Json; createdAt DateTime @default(now()) }
model EditExport {
  id String @id @default(cuid()); editId String
  preset String            // 720p | 1080p | 2160p | audio
  status String            // QUEUED | RENDERING | READY | FAILED
  progress Float @default(0)
  outputKey String?; durationMs Int?; fileSize BigInt?; error String?
  createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
}
model Transcript {
  id String @id @default(cuid()); recordingSessionId String; trackOutputId String
  provider String; language String; wordsKey String // R2 json.gz
  status String; createdAt DateTime @default(now())
}
```
Saves send `version`. The server rejects stale writes, which protects against two open tabs.

---

## 10. Risks & open questions

1. **Export fidelity:** geometry is shared, so it should match. Text and fonts are the risk, so lock down fonts and test captions on Safari, Chrome and Firefox against the server output.
2. **Long exports:** 3-hour 4K takes. Chunking + parallelism handles them, but we need a timeout policy and resumable chunks.
3. **Variable frame rate input** (uploaded videos): finalization already normalizes to constant frame rate (`targetFps`). Uploads should go through the same normalization.
4. **Billing:** do exports, transcription and AI count against plan minutes? DEMO watermark only, or limits too? Transcription and LLM cost real money per hour.
5. **Transcription provider:** hosted (fast to ship, per-hour cost) or self-host Whisper (cheap at scale, needs GPU ops)? Recommendation: hosted first, with the interface ready for bring-your-own.
6. **Filler words:** needs a verbatim speech-to-text engine. Verify the chosen provider keeps um/uh with accurate timestamps before building the UI.
7. **Proxies for old recordings:** generate lazily the first time the editor opens. The editor plays masters until the proxies are ready.
8. **Firefox Android / mobile editing:** out of scope; show "use a desktop browser".

---

## Sources

**Riverside**
- [Riverside Editor: full walkthrough](https://riverside.com/university-videos/editor-clips-walkthrough)
- [Riverside product updates](https://riverside.com/university/product-updates)
- [Riverside video editor page](https://riverside.com/video-editor)
- [Riverside 2.0 editor launch (press release)](https://www.financialcontent.com/article/newsfile-2026-10-27-riverside-launches-new-editor-as-part-of-riverside-20)
- [Yahoo Finance: Riverside launches new editor](https://finance.yahoo.com/media-advertising/articles/riverside-launches-editor-part-riverside-120000900.html)
- [Cotovan: new editor walkthrough](https://cotovan.com/post/riversides-new-editor-a-complete-walkthrough-of-the-redesigned-workspace/)
- [Red11 Media: Riverside review 2026](https://www.red11media.com/blog/riverside-review-2026)
- [CapsAI: Riverside captions](https://capsai.co/blogs/riverside-captions)
- [Riverside & AWS](https://riverside.com/partner-aws)
- [Riverside Senior Full Stack Engineer posting](https://builtin.com/job/senior-full-stack-engineer/8967469)
- [Riverside (Wikipedia)](https://en.wikipedia.org/wiki/Riverside_(software))

**Descript**
- [FOSDEM 2026 talk page](https://archive.fosdem.org/2026/schedule/event/ZFUHDH-bridging_the_gap_between_browser_and_backend_media_processing/)
- [FOSDEM 2026 slides (PDF)](https://archive.fosdem.org/2026/events/attachments/ZFUHDH-bridging_the_gap_between_browser_and_backend_media_processing/slides/266741/presentat_001td9g.pdf)
- [Descript: rebuilding on WebCodecs](https://www.descript.com/blog/article/the-new-descript-how-we-multiplied-the-apps-speed-and-performance)

**Kapwing, Clipchamp, Replit, Remotion**
- [Kapwing: scaling to 100k projects/day](https://www.kapwing.com/blog/how-we-built-it-scaling-to-100k-projects-a-day/)
- [web.dev: Kapwing case study](https://web.dev/case-studies/kapwing)
- [Kapwing CTO on MoviePy (HN)](https://news.ycombinator.com/item?id=16300320)
- [W3C: Clipchamp + WebCodecs](https://www.w3.org/2021/03/media-production-workshop/talks/soeren-balko-clipchamp-webcodecs.html)
- [Replit: video rendering engine](https://replit.com/blog/browsers-dont-want-to-be-cameras)
- [Remotion license](https://remotion.dev/docs/license)
- [Remotion pricing](https://www.remotion.dev/docs/license/pricing)

**Browser platform**
- [MDN: WebCodecs API](https://developer.mozilla.org/docs/Web/API/WebCodecs_API)
- [WebCodecs support overview](https://www.testmuai.com/learning-hub/webcodecs-browser-support/)
- [Frontier Web APIs 2026](https://www.utsubo.com/blog/frontier-web-apis-2026-production-ready)
- [web.dev: WebGPU in major browsers](https://web.dev/blog/webgpu-supported-major-browsers)

**Open-source libraries**
- [Mediabunny](https://mediabunny.dev/guide/introduction)
- [Mediabunny GitHub](https://github.com/Vanilagy/mediabunny)
- [OpenCut](https://github.com/OpenCut-app/OpenCut)
- [OpenReel](https://github.com/Augani/openreel-video)
- [Miraiclip](https://dev.to/vinamrasareen/miraiclip-an-open-source-engine-for-building-video-editors-in-the-browser-1eo0)
- [img.ly: open-source editor SDK roundup](https://img.ly/blog/best-open-source-video-editor-sdks-2025-roundup/)
- [Twick Studio license](https://ncounterspecialist.github.io/twick/docs/packages/studio/)

**Transcription**
- [CrisperWhisper paper](https://arxiv.org/html/2408.16589v1)
- [CrisperWhisper GitHub](https://github.com/nyrahealth/CrisperWhisper)
- [STT comparison 2026 (Codesota)](https://www.codesota.com/guides/speech-recognition)
- [Whisper vs AssemblyAI vs Deepgram (VidNavigator)](https://vidnavigator.com/en/blog/whisper-vs-assemblyai-vs-deepgram)
- [Best transcription API 2026 (Vexascribe)](https://vexascribe.com/compare/best-transcription-api-for-developers)

**Audio**
- [DeepFilterNet paper](https://arxiv.org/pdf/2305.08227)
- [Resemble Enhance](https://the-decoder.com/resemble-ais-open-source-model-transforms-noisy-audio-into-crystal-clear-speech/)

**Compute & GPU**
- [HandBrake performance (x264 speeds)](https://handbrake.fr/docs/en/1.3.0/technical/performance.html)
- [x264-benchmark](https://github.com/cmoore1776/x264-benchmark)
- [Railway pricing explained (Beam)](https://www.beam.cloud/blog/railway-pricing)
- [Serverless GPU pricing](https://gpuperhour.com/blog/serverless-gpu-pricing)
- [RunPod pricing](https://www.runpod.io/pricing)
