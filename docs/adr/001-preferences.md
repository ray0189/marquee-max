# ADR 001: One small preference store; no engine or recovery settings

**Status:** accepted (2026-12-07)

## Context
Next added a 630-line player settings menu (engine, quality, buffering, transcode preference, automatic
switching, manual source) and four overlapping preference stores. Most of those settings control behaviour the
unified app deliberately leaves out: one engine, no automatic source switching or quality reduction (ADR 000).
Main's player already has panels for audio, subtitles (with sync), speed, info, Cast, AirPlay, picture in
picture and volume boost.

## Decision
- Don't port Next's settings menu.
- `web/src/lib/prefs.ts` is the only place playback choices are stored (`mq_prefs_v1`): the audio language and the
  subtitle language last turned on. The old `mq_audio_lang_v2` value is read once as the starting audio language.
- Server-side defaults stay in the admin Advanced tab (`api/app/advanced.py`). They are not a second client store.

## Consequences
- Viewers keep their audio choice. A chosen subtitle language now carries over to the next title.
- New preferences are added to `Prefs`, not as new storage keys.
- 2026-12-17: the player to open films in (browser or an installed app) is a third preference, with a Settings page.
  It picks where a film opens, not how the in-page engine behaves, so the decision above still stands.
