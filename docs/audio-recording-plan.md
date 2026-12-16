# See each other while recording audio and preserve voice quality

Ask for approval before each milestone. Verify, commit, and push each approved change to a branch on origin. Review the camera interaction before merge. M1 and M3 can start from main independently. Deliver in order.

## M1. Keep video out of the recording

- [x] Check web/src/hooks/useRecordingManager.ts and core/src/services/recording-service.ts. Disable camera egress for audio-only sessions and reject non-PCM and screen tracks.
- [x] Test simulated camera toggles, late joins, and replayed start events. Run `node --test web/tests/recordingManager.test.mjs` and `bun test core/tests/audio-only.test.ts` from the repository root.
- [ ] Repeat with live devices and a real reconnect once M2 enables cameras.
- [ ] Inspect uploads and the finalized WAV. Require zero video bytes and no missing speech compared with the camera-off baseline. Verify normal video recording still works.

## M2. Allow live cameras

- [ ] After M1, update AudioOnlyMode.tsx, LiveKitControls.tsx, CameraPreview.tsx, and CallSettingsDialog.tsx under web/src/components/Space/livekit. Allow cameras for all participants with existing room permissions.
- [ ] Test camera permissions and keep the screen share restriction. Preserve each person's camera choice. Label video as live only during audio-only recording.
- [ ] Join as host and guest. Toggle both cameras during a take. Verify mutual visibility, camera refusal, and audio continuity. Compare upload traffic with M1. Fail on any recorded video bytes or new audio gaps.

## M3. Reproduce the voice quality problem

- [ ] Start from main or the completed M2 branch. Add a repeatable test under web for usePcmCapture.ts and useRecordingManager.ts. Trace finalization-service.ts and download-service.ts in core.
- [ ] Play a known speech sample through the same input. Log actual mic settings and compare the live track, PCM, downloaded WAV, and video audio at matched loudness. Check iOS separately because it clones the call track.
- [ ] Establish a main baseline for missing samples, clipping, and duration. Verify the test detects an injected gap. Identify the first audible change before choosing M4. A Riverside comparison requires matched source material.

## M4. Correct the first confirmed loss

- [ ] After M3, add a failing regression test and change only the implicated capture or export path from M3.
- [ ] Repeat the same speech test. Require the reproduced defect to disappear, no additional clipped or missing samples, and no new echo in a two-person call. Listen to the final download at matched loudness.
