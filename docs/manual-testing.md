# Openside manual testing

Use this file to set up Openside on Windows and test it before a merge or release. Record the exact revision that you test.

On this checkout, the local PostgreSQL database and Redis are prepared. Start with the Clerk, LiveKit, and R2 instructions to finish setup. Then start the app and run the first tests.

## 1. Prepare the test environment

Use a development database, Redis instance, Clerk application, LiveKit project, and private R2 bucket. Use test accounts and media. Use the same URL spelling in all settings. This guide uses `localhost` for browser URLs.

Open PowerShell in the repository folder. This folder contains `core` and `web`.

```powershell
git status --short --branch
git rev-parse --short HEAD
node --version
corepack pnpm@10.27.0 --version
```

Use the Node.js 22 version that CI uses when you need the same environment as CI. This machine had Node.js 24.14.0 during setup. The commands below select pnpm 10.27.0 through Corepack.

### PostgreSQL

The prepared checkout uses a separate PostgreSQL 15 test cluster on `127.0.0.1:55432`. Its data is in the ignored folder `core/.openside-test-db.local`. The connection URL is in `core/.env.local`. If this cluster is available, skip database creation and apply pending migrations in section 2.

To check the existing test cluster, run the following command.

```powershell
pg_isready -h 127.0.0.1 -p 55432 -d openside_manual
```

If it stops, start it from the repository folder with these commands.

```powershell
$pgCtl = Join-Path (Split-Path -Parent (Get-Command psql.exe).Source) 'pg_ctl.exe'
$testData = (Resolve-Path core/.openside-test-db.local).Path
& $pgCtl -D $testData -l (Join-Path $testData 'server.log') -o '-p 55432 -h 127.0.0.1' -w start
```

For a fresh checkout without this cluster, the following steps use a local PostgreSQL installation on port 5432. You need its administrator password.

1. Open PostgreSQL as the administrator. Enter its password at the prompt.
2. Run the SQL commands in the next block.
3. Enter a new password for `openside_manual` when `\password` prompts for it.
4. Exit `psql`. Sign in as the new test user to check access.

```powershell
psql -h 127.0.0.1 -U postgres -d postgres -W
```

```sql
CREATE ROLE openside_manual LOGIN;
\password openside_manual
CREATE DATABASE openside_manual OWNER openside_manual;
\q
```

```powershell
psql -h 127.0.0.1 -U openside_manual -d openside_manual -W -c 'select current_database()'
```

The expected database name is `openside_manual`. If the user or database already exists, check that it belongs to this test setup. Reuse its password and skip the creation step. Use a long password with letters and numbers, or URL-encode special characters before you put it in `DATABASE_URL`.

### Redis

This machine uses Redis in Ubuntu WSL. Open an Ubuntu terminal before you start Openside and keep it open while you test. Run `redis-cli ping` in Ubuntu. If the command cannot connect, run `sudo service redis-server start` and try again.

Use the Redis service at `127.0.0.1:6379` if the check below passes. For a machine without this service, use one of these options.

- **Ubuntu in WSL.** Open Ubuntu. Run `sudo apt-get update`, then `sudo apt-get install redis-server`. Run `sudo service redis-server start`. Run `redis-cli ping` in Ubuntu. The expected response is `PONG`. Start the service again after a WSL shutdown if necessary.
- **Docker Desktop.** Start Docker Desktop with Linux containers. Run `docker run --name openside-manual-redis -p 127.0.0.1:6379:6379 -d redis:7`. On later runs, use `docker start openside-manual-redis`. [Install Docker Desktop on Windows](https://docs.docker.com/desktop/setup/install/windows-install/).
- **Team Redis.** Ask for a dedicated test connection URL. Use it in `REDIS_URL`.

```powershell
Test-NetConnection 127.0.0.1 -Port 6379 -InformationLevel Quiet
```

The expected result for a local service is `True`. If Ubuntu returns `PONG` and PowerShell returns `False`, check WSL localhost forwarding or use the Docker option.

### Clerk sign-in

1. Open the Clerk Dashboard.
2. Create or select a development application for Openside.
3. Enable a sign-in method that you can use with at least two test accounts.
4. Open the API keys page.
5. Put the publishable key in `web/.env.local` as `VITE_CLERK_PUBLISHABLE_KEY`.
6. Put the matching secret key in `core/.env.local` as `CLERK_SECRET_KEY`.
7. Keep the API authorized party set to `http://localhost:3000` for this setup.

Use the Clerk development application for local testing. Keep the server key in the core file. [Clerk environment variables](https://clerk.com/docs/guides/development/clerk-environment-variables).

### LiveKit calls

1. Open [LiveKit Cloud](https://cloud.livekit.io/).
2. Create or select a test project.
3. Copy the project WebSocket URL.
4. Create an API key for this project.
5. Set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` in `core/.env.local`.
6. Use credentials from the same project for all three settings.

For LiveKit webhook tests, point the test project to the test API's public HTTPS address with the path `/api/livekit/webhook`. Use a staging API or an approved HTTPS tunnel. The provider cannot reach `localhost`. For self-hosted LiveKit, run Egress before you test cloud backup or livestreaming. [LiveKit Egress documentation](https://docs.livekit.io/transport/self-hosting/egress/).

### R2 uploads and downloads

1. Open Cloudflare R2.
2. Create or select a private test bucket.
3. Create an R2 token with **Object Read & Write** for that bucket.
4. Set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET` in `core/.env.local`.
5. Open the bucket settings and add the following CORS rule.
6. Apply the rule to the separate self-host test bucket if you use one.

Keep any other permitted test origins that the bucket needs. If you test a deployed site, add its exact HTTPS origin. [R2 token setup](https://developers.cloudflare.com/r2/api/tokens/), [R2 CORS settings](https://developers.cloudflare.com/r2/buckets/cors/).

```json
[
  {
    "AllowedOrigins": ["http://localhost:3000"],
    "AllowedMethods": ["GET", "HEAD", "PUT"],
    "AllowedHeaders": ["Content-Type", "If-None-Match", "Range"],
    "ExposeHeaders": ["ETag", "Accept-Ranges", "Content-Range"],
    "MaxAgeSeconds": 3600
  }
]
```

### Optional integrations

| Test | Setup |
| --- | --- |
| Transcripts | Set `GROQ_API_KEY` in the core environment. In self-host mode, save the test Groq key in Openside Settings for that account. |
| Invite email | Set `RESEND_API_KEY` and `EMAIL_FROM`. Use a sender that the Resend test account permits and an inbox you control. |
| Billing | Create a test product and access token in Polar Sandbox. Set `POLAR_SERVER=sandbox`, `POLAR_PRO_PRODUCT_ID`, `POLAR_ACCESS_TOKEN`, and `POLAR_WEBHOOK_SECRET`. Point the webhook to the test API's public HTTPS address at `/api/billing/webhook`. Subscribe to `subscription.created`, `subscription.active`, `subscription.updated`, `subscription.uncanceled`, `subscription.canceled`, `subscription.revoked`, and `order.paid`. [Polar Sandbox](https://polar.sh/docs/integrate/sandbox). |
| Livestream | Use a test YouTube channel or Twitch account. Keep the stream key private. On YouTube, use an unlisted stream where available. |
| Self-host settings | Prepare a second LiveKit project and R2 bucket to prove which infrastructure the session uses. Save the test keys in Openside Settings. Keep the same `SELFHOST_ENCRYPTION_KEY` for the lifetime of this test database. |
| Admin API | Use an existing test admin integration if the team provides one. Set `ADMIN_API_KEY` on the API and keep the matching value on the admin server. |

### Local environment files

The setup prepared `core/.env.local` and `web/.env.local` in this checkout. They are ignored by Git. For a fresh checkout, create them only if they are absent.

```powershell
if (-not (Test-Path core/.env.local)) {
    Copy-Item core/.env.example-api core/.env.local
}
if (-not (Test-Path web/.env.local)) {
    Copy-Item web/.env.example web/.env.local
}
```

Use these core settings and add the provider values from the previous steps. Keep the existing database URL if this checkout already has the dedicated cluster. Remove any example worker wake URLs. The local all-queue worker uses Redis directly.

```dotenv
NODE_ENV=development
DATABASE_URL=postgresql://openside_manual:REPLACE_WITH_TEST_DATABASE_PASSWORD@127.0.0.1:5432/openside_manual
REDIS_URL=redis://127.0.0.1:6379
WEB_URL=http://localhost:3000
CLERK_AUTHORIZED_PARTIES=http://localhost:3000
POLAR_SERVER=sandbox
```

A unique `SELFHOST_ENCRYPTION_KEY` already exists in the prepared local file. If you make a fresh file, run the command below and save its output as that value. Keep the value private.

```powershell
node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
```

Set these web values. Replace the placeholder with the test Clerk publishable key.

```dotenv
VITE_API_URL=http://localhost:4000/api
VITE_API_SOCKET_URL=http://localhost:4000
VITE_CLERK_PUBLISHABLE_KEY=REPLACE_WITH_TEST_PUBLISHABLE_KEY
```

## 2. Start the app

1. Check the database name in `DATABASE_URL`. Use only the test database.
2. Run the commands below to install dependencies and apply existing migrations.
3. Open three PowerShell tabs in the repository folder.
4. Run one process in each tab. Leave the tabs open while you test.

```powershell
Set-Location core
corepack pnpm@10.27.0 install --frozen-lockfile
corepack pnpm@10.27.0 exec prisma generate
corepack pnpm@10.27.0 exec prisma migrate deploy
corepack pnpm@10.27.0 exec prisma migrate status
Set-Location ../web
corepack pnpm@10.27.0 install --frozen-lockfile
Set-Location ..
```

```powershell
# Tab 1 — API
Set-Location core
corepack pnpm@10.27.0 dev
```

```powershell
# Tab 2 — media worker
Set-Location core
corepack pnpm@10.27.0 worker:dev
```

```powershell
# Tab 3 — web app
Set-Location web
corepack pnpm@10.27.0 dev
```

Open `http://localhost:4000/`. The API should reply with `Openside is live :D`. Open `http://localhost:3000`. Sign in and open the dashboard. Check the worker terminal for Redis connection errors.

Stop and restart the affected process after you edit an environment file. Use `Ctrl+C` in its tab to stop it.

### Test accounts and media

- Create **Host A** and **Participant B**. Use separate browser profiles. Use a private window for signed-out links.
- Use a fresh Demo account for limits and watermark tests. Its available minutes decrease as you record.
- Use a Pro account for managed uploads and the editor. Create it through Polar Sandbox when you test billing.
- For tests that do not cover billing, you can set the plan on a test account. Sign in once so the user exists. Open `corepack pnpm@10.27.0 exec prisma studio` from `core`. In `User`, find the test email. Set `plan` to `PRO` and leave `currentPeriodEnd` empty for a fresh test user. Save and reload the app. Use the disposable database only.
- Use a separate account for self-host mode. Keep its bucket separate from the managed bucket for storage-routing checks.
- Use a 15 to 30 second clip with speech, a visible motion cue, and a short pause. Use headphones during two-profile call tests. Keep an MP4 clip for upload tests.

## 3. Run the manual tests

Start with A01, R01, and E01. Run the full list before a broad release. For a small change, repeat the smoke tests and the cases affected by the change.

### Signed-in editor sign-off

1. Sign in with an active Pro test account. Prepare a processed two-person Space recording, a standalone screen recording, and an uploaded MP4.
2. For each source, open **Editor** in the dashboard sidebar, open the project, and choose **Edit** on the recording. Verify that the preview plays and the expected tracks are available.
3. Make a visible cut, wait for autosave, and reopen the edit from the project. Verify that the cut persists.
4. Export as MP4. When it reaches **Ready**, download it and play the local file. Check that it contains the edited range and expected audio and video. Record a result for each source in section 5.

| ID | Procedure | Pass condition |
| --- | --- | --- |
| A01 | Open the landing page. Sign up, complete or skip onboarding, sign out, and sign in again. | The dashboard opens for the correct account. A signed-out visitor cannot open protected dashboard data. |
| A02 | Edit your profile and recording settings. Reload and sign out and back in. | Saved values persist. A second account sees its own settings. |
| A03 | Create several projects. Search for a known title and open the result. Search for an absent title. | Search returns the correct owned project and an empty state for an absent title. |
| S01 | Create a Space as Host A. Join as Participant B. Toggle camera and microphone. Share a screen. Send a chat message and reaction. Leave and rejoin. | Both profiles see the expected media, state, and room events. |
| S02 | Block only camera access in one browser profile. Repeat with only microphone access blocked. | The permitted device still works. The app shows the correct state for the blocked device. |
| S03 | Open the host teleprompter. Enter test text, start scrolling, and change the speed. View the Space as Participant B. | The host can use the teleprompter. The participant's room view stays independent. |
| S04 | Schedule a Space with a test invitee. Open Calendar and the invite from the recipient inbox. | The date and time agree across the app and invite. The join link opens the expected room. The calendar file opens if email is enabled. |
| S05 | In a test Space, try host-only actions as Participant B. End the Space as Host A. | Only the host can perform host-only actions. Participants see the ended state. |
| S06 | Start a test livestream from the host controls. Wait for the destination to show video. Stop it. | Openside and the destination move through start, live, and stop states. No stream key appears in the UI after submission or in test evidence. |
| S07 | With backup enabled on an eligible planned take, record a short Space. Verify the test Egress run and final playback. | The backup runs on the intended project. Recording finalization reaches a playable result. |
| R01 | Start the standalone screen recorder. Select a screen or window. Pause, resume, and stop. Wait for processing. | The project becomes playable. The paused time is absent, and the audio and video match the test input. |
| R02 | Record screen-only with camera and microphone denied. Repeat with a camera overlay and microphone allowed. | Screen-only recording works. The second result shows the camera overlay and expected audio. |
| R03 | Record a two-person Space on an eligible plan. Make a visible clap or other timing cue. Stop and wait for both outputs. | Expected participant tracks appear. Video and audio stay aligned. Reopen playback after reload. |
| R04 | Start a disposable recording. Temporarily disconnect the network. Restore it before ending the take. | Pending uploads continue when the connection returns. The final result contains the recovered section. |
| R05 | In a disposable browser profile, change the recording route or reload after the app has buffered chunks. Return to the app. | The app resumes pending uploads when the recovery conditions apply. The project exposes its actual state. |
| R06 | Use a Pro account to upload the test MP4. Wait for processing. Rename the resulting project. | The imported clip plays and the new name persists. |
| R07 | Open Download on a ready output. Request each format the UI offers. Play the results locally. | The file extension and actual media type match. Audio formats play without video. |
| R08 | Compare a short Demo take with a short Pro take. Check the Demo participant limit and editor access. | Demo limits, watermark, and the editor gate match the plan. Pro retains the features allowed by its plan. |
| P01 | Edit a recording title and description. Add a comment and a reply. Edit your comment. | The library and project show saved values, and the thread survives reload. |
| P02 | Create a share link. Open it signed out. Revoke sharing. Reload the public page and open the old link in a new private window. | The active link plays the intended recording. The revoked link cannot load the recording again. |
| P03 | Open a review link and a guest request link directly in a new private window. Repeat with the Cloudflare preview in section 4. | Each link opens its public page. The room route does not take over on direct navigation. |
| G01 | Create a recording request. Open it signed out. Record a short reply and submit. Repeat with an existing file if offered. | The owner can find the submissions and play the finished clips. The guest does not need an account. |
| G02 | Close the request. Open the old link and try to start a new submission. | The link no longer accepts submissions. Prior valid responses remain available to the owner. |
| E01 | Open an eligible take in the editor. Cut a section, move a clip, change the canvas layout, and reload after auto-save. | Preview and timeline reflect the edit. The saved state survives reload. |
| E02 | Open an uploaded clip and a screen recording in the editor. Create a saved clip from an eligible source. | The correct source appears. The saved clip can reopen and has the expected bounds. |
| E03 | Generate a transcript from clear speech. Correct a word, remove a short section, and inspect chapters, show notes, and highlights. | Words and timing match the source. Transcript actions respect the edit. Suggestions refer to playable time ranges. |
| E04 | Save a brand preset. Apply it to another edit. Change captions and aspect ratio. | The target edit uses the preset. Its preview and exported layout agree. |
| E05 | Export an edit as MP4. Export audio as WAV and MP3. Repeat for a saved clip if available. | Each job reaches Ready. Video and audio files play. They contain the expected edited range. Only eligible MP4 renders offer video reviews. |
| E06 | Start a test export and cancel while it is queued or rendering. Start a new export. | The canceled job shows its canceled state. A later render completes without the canceled job's output. |
| E07 | Create a video review link. Comment as a signed-out reviewer. Restore an earlier edit revision. Revoke the link. | The owner can see the review comment. Restore changes the edit as expected. The revoked link fails on a fresh request. |
| I01 | Save and enable valid self-host credentials. Make a new test recording. Switch the account back. Play old and new takes. | New takes use the selected infrastructure. Old takes still use their original storage. |
| I02 | Complete a Polar Sandbox checkout. Check billing and plan status after the webhook. Cancel in the sandbox. | The correct user receives Pro. Billing status follows the sandbox subscription and its period. |
| I03 | Delete a disposable recording. Reload the library and check its old share link. Use the test R2 bucket to check cleanup. | The project and public link stop serving the recording. The cleanup task removes the expected objects. |
| I04 | Apply the retention procedure below to disposable Demo recordings. | Expired test recordings are removed across pages of candidates. Recent recordings remain available. |

## 4. Run regression and staging checks

### Direct route check through the Cloudflare Worker

1. Stop the Vite tab after you finish the local tests.
2. From `web`, run the command below. Wait for Wrangler to print its address.
3. Open the review and guest request paths directly at that address.
4. If you need the API from the preview, make its web origin match the preview address. Update `WEB_URL`, `CLERK_AUTHORIZED_PARTIES`, and R2 CORS. Restart the API.
5. Verify browser refresh and direct navigation. Verify that a path outside the recognized set returns HTTP 404.

```powershell
corepack pnpm@10.27.0 build
corepack pnpm@10.27.0 exec wrangler dev --port 3000
```

### Integration PR regression cases

| PR feature or fix | Manual check |
| --- | --- |
| Editor additions and review versions | Run E01, E02, and E07. |
| Teleprompter | Run S03. |
| Guest recording requests | Run G01 and G02. |
| Brand presets and transcript insights | Run E03 and E04. |
| Audio exports and livestream | Run E05 and S06. |
| Public routes | Run P03 with the Cloudflare Worker. |
| IndexedDB write rollback | Run R04 for the normal outage case. Use the procedure below to reproduce a write rollback. |
| R2 deletion retry | In a disposable environment, temporarily deny deletion on the test bucket while you delete a recording. Restore permission and wait for maintenance. Check that the pending cleanup completes and the matching media objects disappear. |
| Retention pagination | In the disposable database, use Prisma Studio to backdate `stoppedAt` on Demo recordings. Use more than one page of candidates for the pagination check. Read the current page size in [retention-service.ts](../core/src/services/retention-service.ts). Include a recent Demo recording and a self-hosted recording. Temporarily set `RETENTION_SWEEP_INTERVAL_MS=15000` and restart the API. Verify that old Demo records expire and the two controls remain. Remove the override after the test. |
| Concurrent main edit creation | Open the same fresh take in two windows at the same time. Confirm that both open a usable editor. In Prisma Studio, verify that the take has one main `Edit`. |
| Abandoned transcript recovery | Start a transcription in the disposable setup. Stop the worker while the row is processing. Restart the worker and wait for the stale threshold in [transcription-service.ts](../core/src/services/transcription-service.ts). Verify that the transcript recovers or shows the expected failure when the retry limit applies. |

For the job interruption and storage tests, use isolated services and disposable media. Run the normal tests on the same revision first. Change one condition at a time. Restore the test settings after each fault.

### Reproduce an IndexedDB write rollback

1. Open the Vite app in a disposable Chrome or Edge profile.
2. Open DevTools and select **Sources**. Open [recordingDb.ts](../web/src/lib/recordingDb.ts) in the source tree.
3. In `putChunk`, set a breakpoint on `await waitForCommit(store.transaction)`.
4. Start a short recording. Wait for the breakpoint to pause the browser.
5. Open the DevTools console. Evaluate `store.transaction.abort()` while the `putChunk` frame is selected.
6. Remove the breakpoint and resume. Keep recording for a few seconds, then stop.
7. Verify that the failed write does not lose the chunk. Check upload progress and play the resulting media across the affected time.

If DevTools cannot pause in `putChunk` or abort the active transaction, mark this regression blocked. Keep the normal outage result as a separate test.

### Browser and deployment checks

- Run the smoke tests in current Chrome or Edge. Repeat capture and playback in each browser the team supports. Record the browser and version.
- Check desktop layout and mobile layout. Check keyboard access to the main controls.
- In staging, use separate finalize, general, and export workers if production uses them. Verify each queue with a real test job.
- In staging, confirm that an idle worker can wake where the platform uses on-demand workers.
- In staging, check provider webhook delivery in the provider dashboard and the API logs. Use test provider resources.
- In staging, use two accounts to check data access and verify that revocation takes effect on a fresh request.
- For web changes, check direct page loads and link previews on the built site.

## 5. Record results and stop

Record a row for every test you run. Use **Pass**, **Fail**, or **Blocked**. For a failure, record the first broken step. For a blocked test, record its missing prerequisite.

| Date and UTC time | Revision and environment | Browser | Test ID | Result | Notes |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

Keep a session ID or job ID when it helps the maintainer trace the problem. Remove keys, public link tokens, and personal data from logs and screenshots before you share them.

| Symptom | Check first |
| --- | --- |
| Database connection or migration fails | Check the test username, password, host, and database name. Use `psql` to verify access first. |
| Sign-in page shows an environment error | Check the web Clerk publishable key and restart Vite. |
| Sign-in completes, but the API returns 401 | Check that the two Clerk keys use the same project and that the API lists the correct origin. |
| Media upload is blocked | Check the exact browser origin, R2 permission, CORS request headers, and signed URL expiration. |
| A recording remains in processing | Check the worker terminal and verify that the worker and API use the same Redis and database. Check whether all chunks reached storage. |
| Recording or export finishes without audio | Check browser microphone permissions and the selected device. Check the source file for audio before you inspect the export. |
| LiveKit or Polar webhook never arrives | Check the provider delivery log. Use the public test API URL and the correct webhook path. |
| Browser works in Vite but direct links fail after build | Run the Cloudflare preview test and inspect the Worker route rules. |

Stop the app tabs with `Ctrl+C`. Revoke test share and review links. Close test requests and stop any active test stream. Delete test media through Openside when you no longer need it.
