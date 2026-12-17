# Direct CDN HLS experiment — 7 December 2026

Status: experimental, not production-ready. Base: 2eab3255d92182e5c7ca6d2bab2c5825e9476e8b.

## Problem and findings

Original TorBox download and HLS manifest URLs contained the permanent account API key. Marquee correctly relayed those URLs rather than exposing the key. NAS relay traffic reached hundreds of MB and API CPU briefly exceeded 100% (one logical core). Browser remux describes decoding/repackaging, not the network delivery path.

A NAS-side probe of an Iron Man 4K HEVC remux found that the HLS media playlist contained 1,521 segment references without the account key or query parameters. Sampled first, middle and last segments returned HTTP 206 with permissive CORS. Sample bytes confirmed MPEG-TS; one response had an unusual MIME type. Replacing the account key with the stream presigned token did not authenticate the original download or manifest. No credentials or live capability URLs are recorded here.

## Changes

- Backend: rewrite eligible same-origin HTTPS TorBox CDN .ts segment references as absolute direct URLs; retain the authenticated Marquee manifest endpoint and existing relay handling for other references.
- Frontend: initial Apple WebKit HLS preference did not activate HLS reliably. A temporary forced-HLS diagnostic exposed the HLS path instead of silently falling back. This branch reproduces that successful diagnostic, not a final adaptive engine.
- The initial TypeScript build failed because PlayResult has no proxied field; a URL-based check compiled, then was superseded by the forced-HLS diagnostic.

## Observations on the NAS test deployment

Both backend and frontend rebuilt successfully locally. Redis HLS and HLS proxy cache counts rose from zero to two. Across the final two samples, API network counters remained at 311 MB received / 245 MB sent (rounded), while web traffic increased only about 191 kB received / 190 kB sent. API CPU was 0.30% and memory 76.37 MiB in the final sample; earlier relay snapshots reached 102.81% and 244.3 MiB. These are snapshots, not a controlled benchmark.

The user confirmed playback on a physical iPhone seemed fine, with minor seeking delay of approximately 1–3 seconds, considered acceptable. Together with the traffic samples this supports direct segment delivery, but browser network traces and long-duration measurements remain outstanding.

## Release blockers

- ~~Replace forced HLS with capability- and delivery-aware selection~~ **Done** (`fix/hls-provider-fallback`, `web/src/lib/route.ts`): a safe direct link plays the file; a TorBox link the server would relay starts on HLS and falls back to the file once (request failure, or 2 failed recoveries), keeping position and audio language; HLS is only requested from TorBox or a provider whose play response says `transcodes: true`.
- ~~Add explicit opt-in configuration for direct segment delivery~~ **Done**: Admin → Advanced → Video delivery → "Direct TorBox segment delivery", off by default. Only `https` `.ts` references on the playlist's own `*.tb-cdn.io`/`*.tb-cdn.st` host, inside the stream's folder, with no query, fragment, userinfo, `%` or `..`, and no embedded secret, are emitted directly (tests: `api/tests/test_delivery_settings.py`). References that carried a query are never sent direct.
- Verify capability URL expiry, cross-network access, revocation behavior, redirects, host validation, encoded secret handling and credential leakage. Direct segment requests bypass Marquee's per-request invite/device checks; do not claim equivalent revocation guarantees. **Still open:** expiry, cross-network and revocation behaviour of TorBox's segment URLs have not been measured against the real CDN; keep the setting off where revocation matters.
- Test nested playlists, encryption/init references, MIME handling, CSP, audio/dialogue, subtitles, HDR/SDR, long playback, seeking, and desktop/Android compatibility. Verify actual output codecs and battery use.
- Add automated rewrite/security and playback fallback tests; run CI before merging. No production deployment or main-branch change was performed.

## Rollback

The NAS test used local backups of api/app/routes/watch.py and web/src/components/Player.tsx. Restore those files and rebuild only the API and web services of the marquee-max Compose project. Do not modify production or unrelated NAS services.
