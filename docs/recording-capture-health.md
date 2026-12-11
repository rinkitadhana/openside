# Recording capture health checks

Use a physical iPhone with Safari and a desktop host signed in to a test account. Open the same test Space on both devices through an HTTPS test environment. Use test media and enable the guest microphone. Test with cloud backup off so playback verifies the local recording tracks.

## Remote recording start

1. Join on the iPhone and leave its screen untouched. Start a recording from the desktop.
2. If Safari blocks audio, verify that the guest sees **Tap to start recording** and the host sees the guest's audio warning while they can still hear the call.
3. Leave the iPhone untouched for at least 35 seconds. An enabled audio track with no confirmed chunks must be flagged, even if the camera is uploading.
4. Tap **Start audio recording**, speak a recognizable phrase, and verify the host sees the upload confirmation warning clear after the first new audio chunk is registered.
5. Stop and play or export the result. Confirm the phrase is audible and aligned with video, and that the late start did not shift audio earlier in the take.

If Safari starts normally, repeat in a fresh private window. If it still starts normally, document that outcome and use the interruption case to exercise recovery. To exercise the upload-only fallback, block the recording segment request on the guest while leaving the LiveKit call connected. The host should warn within the 30-second grace period plus one polling interval.

## Interruptions and normal sessions

1. Start a healthy take. Lock the iPhone or switch apps, then return. If Safari interrupts audio, verify **Tap to resume recording** appears. Confirm the host warning lasts until a new audio chunk is registered.
2. Drop uploads mid-take while the guest stays in the call. Verify the host sees a stall after about 30 seconds and the warning clears when uploads recover.
3. Test a late join, an intentionally muted microphone, camera off, audio-only mode, screen share stop/start, and a host pause longer than 30 seconds. Verify the host only sees warnings for media currently expected and each newly expected track receives a fresh grace period.
4. Repeat with a desktop or Android guest and with a longer iPhone take. Verify both expected tracks keep uploading and the final output plays with synchronized audio.
5. Join as a signed-in co-host and verify the warnings are visible there too. Check that a signed-in guest cannot call the capture health endpoint successfully.
