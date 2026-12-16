# Openside changelog

## [v1.2.0](https://github.com/rinkitadhana/openside/releases/tag/v1.2.0) — 2026-12-16

### New features

- feat: show recent releases on the homepage and simplify Self-host pricing (#36)

### Bug fixes

- fix(recording): allow live cameras during audio-only takes and preserve microphone settings (#39)
- fix: align Pro and Self-host feature lists across pricing cards (#37)
[All changes since v1.1.0](https://github.com/rinkitadhana/openside/compare/v1.1.0...5e544c54f491ca53e3edd70b4c41849e78574993)

## [v1.1.0](https://github.com/rinkitadhana/openside/releases/tag/v1.1.0) — 2026-12-13

### Self-host is included with Pro

Active Pro subscribers can now connect LiveKit and Cloudflare R2 in **Settings > Self-host** without a separate purchase. Switch back to managed recording whenever you like. Existing recordings stay in their original storage. (#35)

### What this means for you

- **One-time Self-host customers** keep all paid tools without a Pro subscription. If you own both plans, Self-host stays available even after Pro ends.
- **Using your own keys** removes Openside limits on recording time, participants and retention. Provider limits and charges still apply. Add a Groq key for AI transcripts and captions.
- **Running the whole app yourself** is free under the MIT license. Purchases on openside.pro do not activate separate installations. Pricing, settings and checkout now explain the difference.

No database migration is required.

[All changes since v1.0.1](https://github.com/rinkitadhana/openside/compare/v1.0.1...cdd4873e775055e95e55e5657fac90f9622b15a8)

## [v1.0.1](https://github.com/rinkitadhana/openside/releases/tag/v1.0.1) — 2026-12-12

### Bug fixes

- A one-time Self-host license now unlocks the same paid tools as Pro, including the editor, video uploads, guest recording requests, livestreaming, early Studio track previews and draft transcripts. Existing license holders get access automatically, even if a previous Pro subscription has expired. (#34)
- Pricing cards, settings and feature prompts now show both paid options.

### Recording limits

Pro includes 20 hours of managed recording per month. Self-host includes unlimited recording on your own LiveKit and R2 infrastructure. This patch requires no database migration.

[All changes since v1.0.0](https://github.com/rinkitadhana/openside/compare/v1.0.0...4ca6a4e3befb69b6673955c1feb27cb21d826ce3)

## [v1.0.0](https://github.com/rinkitadhana/openside/releases/tag/v1.0.0) — 2026-12-12

Openside brings recording, editing, and sharing into one workspace. Record a conversation with separate tracks for each participant, or capture your screen and share the result with a link.

### New features

- Organize recordings in projects, add timestamped comments, and export video or audio.
- Edit by transcript, remove pauses, add captions, and switch between landscape, square, and vertical layouts in the Pro editor.
- Collect guest recordings through a request link or livestream a Space to YouTube or Twitch with Pro.

### Improvements

- Play a screen recording as soon as capture stops, while the upload continues.
- Studio prepares tracks faster after a call. Pro hosts can also opt into draft transcripts during recording.

### Bug fixes

- A blocked camera no longer switches off the microphone during setup, and vice versa.
- Hosts get a warning when a participant's audio or video stops uploading during a recording.
