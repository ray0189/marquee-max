# ADR 002: TorBox's transcode only for incompatible files, never for slow connections

**Status:** accepted (2026-12-07)

## Context
Production switched to TorBox's HLS transcode in three cases that had nothing to do with the file: no data for
15 s before the first frame, opening taking over 14 s on both the CDN and the relay, and any player error during
direct play or the browser remux, network errors included. The requirement is that the transcode is triggered
only by media incompatibility.

## Decision
`web/src/lib/failure.ts` classifies each failure as `media` or `network` and decides the next step.

- **Media** (decode error, unsupported codec or format, a file the remux can't read): direct play, then the browser
  remux, then the transcode. This is unchanged from production.
- **Network** (timeouts, dropped or refused connections, HTTP 408/429/5xx, no data arriving, a full buffer): direct
  play may move to the browser remux of the same file through the relay. Otherwise the same file is retried with
  the same method up to 3 times (after 2, 5 and 10 s, with a fresh link), then the viewer gets a clear error. It
  never moves to the transcode, another source or a lower quality.
- The retry count resets once playback progresses again.

## Consequences
- A viewer on a poor connection sees "Connection trouble. Trying again…" and keeps the original quality, instead
  of silently getting a transcoded copy.
- Dolby Vision outside Safari, unreadable files and audio the device can't play still go to the transcode
  (decision Q1).
- The rule has unit tests (`web/src/lib/__tests__/failure.test.ts`). Real-network behaviour still has to be
  checked in the device benchmarks.
