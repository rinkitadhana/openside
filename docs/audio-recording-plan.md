# See each other while recording audio and preserve voice quality

Ask for approval before each milestone. Verify, commit, and push each approved change to a branch on origin. Review the camera interaction before merge. M1 and M3 can start from main independently. Deliver in order.

## M1. Keep video out of the recording

- [x] Check web/src/hooks/useRecordingManager.ts and core/src/services/recording-service.ts. Disable camera egress for audio-only sessions and reject non-PCM and screen tracks.
- [x] Test simulated camera toggles, late joins, and replayed start events. Run `node --test web/tests/recordingManager.test.mjs` and `bun test core/tests/audio-only.test.ts` from the repository root.
- [ ] Repeat with live devices and a real reconnect once M2 enables cameras.
- [ ] Inspect uploads and the finalized WAV. Require zero video bytes and no missing speech compared with the camera-off baseline. Verify normal video recording still works.

## M2. Allow live cameras

- [x] Allow cameras for all participants with existing room permissions. Show the active recording mode beside the timer.
- [x] Check desktop host and mobile guest controls in Chromium with simulated media and a mock room. Verify preview, camera toggles, permission denial, and the screen share restriction.
- [ ] Join as host and guest. Toggle both cameras during a take. Verify mutual visibility, camera refusal, and audio continuity. Compare upload traffic with M1. Fail on any recorded video bytes or new audio gaps.

## M3. Reproduce the voice quality problem

- [x] Exercise usePcmCapture and useLocalRecording with synthetic speech on the M2 branch. Compare the call, PCM, local WAV, MP3 and video audio. Verify the comparison detects an injected 100 ms gap.
- [x] Trace useRecordingManager, finalization-service and download-service. Compare the requested and actual microphone settings before encoding.
- [ ] Verify a real session download, physical microphone, iOS Safari and a matched Riverside sample. The browser test covers the clone branch in Chromium only.

### Repeat the local comparison

Use Node 22.15 or newer, the installed web dependencies, FFmpeg on PATH and Playwright with Chromium. Install Playwright in a separate directory and set NODE_PATH to its node_modules directory if it is unavailable locally. Set CHROMIUM_PATH to use an existing Chromium executable.

Run these commands at the repository root with a 5 to 28 second speech clip.

```sh
node --test web/tests/audioComparison.test.mjs web/tests/recordingManager.test.mjs
node web/scripts/audio-probe.mjs speech.wav
```

The script prints a temporary directory. It keeps the speech and simulated camera files there. The browser uses a fake microphone and camera. It runs the real recording hooks and worklet, then applies the WAV and MP3 encoding commands locally. It skips LiveKit transport, cloud storage and the server timeline. The video sample comes from the browser recorder before server processing.

Compare input.wav with the files ending in -matched.wav. The probe aligns 10 ms energy frames within one second and matches RMS gain over source frames above -40 dBFS. It counts near-silent frames below -80 dBFS during active speech and full-scale samples before gain matching. These checks can miss short dropouts. They do not rate perceived quality.

### Findings on Windows Chromium

With the same synthesized speech, the headphone call requested suppression and automatic gain. The separate PCM request disabled both, but Chromium reported both enabled. The WAV contained the same 27 full-scale samples as the call. Turning both processors off at call acquisition removed the mismatch and the full-scale samples. The PCM survived WAV wrapping byte for byte. The video recorder used the processed call track. In the speaker case, Chromium reported echo cancellation off on the PCM track despite the request to enable it. Verify speaker echo separately.

For M4, align headphone capture settings when opening the microphone, including pre-join and device changes. Preserve speaker echo protection and explicit processing choices. Repeat the probe with the updated call constraints. The probe mirrors the call settings in audio-probe-client.js because it bypasses room setup.

## M4. Correct the first confirmed loss

- [ ] After M3, add a failing regression test and change only the implicated capture or export path from M3.
- [ ] Repeat the same speech test. Require the reproduced defect to disappear, no additional clipped or missing samples, and no new echo in a two-person call. Listen to the final download at matched loudness.
