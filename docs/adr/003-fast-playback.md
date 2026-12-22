# ADR 003: fast playback without sending video through the server

Setting: Admin -> Advanced -> Video delivery -> "Fast playback: never send video through this server"
(`delivery.no_server_video`, off by default).

## Why

Measured on a real install (December 2026): TorBox's file links always carry the account key and don't work without
it, so the original file can only reach a viewer through this server. TorBox's HLS segments carry no key and allow
cross-origin reads. Starting a film took 13.6 s, because four waits ran one after another: the file link (1-2 s), the
stream (3-5 s), the playlist (3-4 s, on every request) and the first segment (2-5 s).

## What it does

- `/api/play` with `mode: "auto"` answers with TorBox's HLS at once. Segments come from TorBox's CDN.
- `/api/media`, `/api/pmedia` and HLS segments through this server are refused. Only playlists are served, and a
  playlist with a segment that isn't direct is refused too.
- The rewritten playlist is kept for an hour (it is complete from the start).
- `/api/prepare` does all of that before Play is pressed; the browser also fetches the first two pieces at the resume
  point and hands them to hls.js (`web/src/lib/preload.ts`).
- Phones, small screens and slow links ask for 1080p, which TorBox also makes faster than 4K.
- A stream with no picture is retried once at 1080p, then the next cached source starts at the same second.

## Limits (`api/app/prepare.py`)

Cached films only, one at a time per link, 20 per link in 10 minutes, 30 library additions an hour for everyone, and a
full stop for as long as TorBox's `Retry-After` says. Cached films are added with `add_only_if_cached`, which TorBox
doesn't count against its 60-an-hour limit. Films added for preparing and not played within 48 hours are removed from
the TorBox library again, only when id, hash and creation time all match what was recorded.

## Trade-offs

The picture is TorBox's H.264 conversion (8-bit, also for HDR) with stereo sound. External apps get that stream too. A
revoked link or removed device can keep loading a stream it already opened, because segments skip this server.
