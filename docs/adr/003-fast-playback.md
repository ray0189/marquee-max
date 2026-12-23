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

## Titles standing by (`api/app/standby.py`)

Measured on an unseen film: finding a source 1.4-3.4 s, adding it 0.6-3.6 s, stream and playlist 4 s, first piece 1 s.
None of that can be made instant, so it is done before anyone asks. Every 10 minutes the worker makes sure that up to
20 titles (`delivery.standby_titles`, 0 turns it off) have a stream less than an hour old: what each person is in the
middle of, then the top of the home page. `/api/ready` answers for them in one request, without a source list. They
use one 1080p H.264 source, which suits every device. Any other title is prepared when its page opens, and its source
search starts when its poster is pointed at or pressed.

TorBox converts only about two films at once on a Pro account (measured by opening six): a further one gets 429 for
each piece that isn't converted yet, until another has been quiet for about 10 seconds. Converted pieces are always
served. So the worker converts one opening at a time, once per film, and never within four minutes of anyone using the site.
A player that gets 429 asks for the same piece again every second: another source would only make TorBox busier. With
more than two people watching at once, players take turns on the two minutes they have buffered.

A film nobody prepared: TorBox's cache check already lists the files (same ids), so the stream is asked for right after
adding, without waiting for TorBox to list the film. The first piece is asked for while TorBox writes the playlist.

Sources are picked for speed: 1080p H.264 under 15 GB first. A 60-90 GB 4K file took 6 to 7.5 s to set up, a normal
1080p one 4 to 5 s. TorBox re-encodes both. 4K can still be picked from the list by hand.

TorBox answers 404 for an item for a moment after adding it; adding and starting a stream both wait for that now.

## Limits (`api/app/prepare.py`)

Cached films only, one at a time per link, 20 per link in 10 minutes, 30 library additions an hour for everyone, and a
full stop for as long as TorBox's `Retry-After` says. Cached films are added with `add_only_if_cached`, which TorBox
doesn't count against its 60-an-hour limit. Films added for preparing and not played within 48 hours are removed from
the TorBox library again, only when id, hash and creation time all match what was recorded.

## Trade-offs

The picture is TorBox's H.264 conversion (8-bit, also for HDR) with stereo sound. External apps get that stream too. A
revoked link or removed device can keep loading a stream it already opened, because segments skip this server.
