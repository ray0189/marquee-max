# iPhone Simulator follow-up — 7 December 2026

Scope: existing source at `~/Documents/all 3/app`, Docker Compose project `marquee-max`, viewer port 8080 and localhost admin port 8081. Read the preceding `AUDIT-2026-12.md`. User narrowed device testing to the installed iPhone simulator: iPhone 17 Pro, iOS 26.3, Mobile Safari. No iPad, production server, push, volume deletion or credential change.

## Changes

1. **UHD byte budget:** removed the 60-second minimum (and the 20-second quota-recovery floor) which overrode the 80 MiB mobile buffer target. At 100 Mb/s the old target allowed 750 MB of video ahead; the new estimate is 6.71 seconds / 80 MiB. At 200 Mb/s it is 3.36 seconds. This is a policy calculation, not measured process memory. GOP size, changing bitrate, read cache, audio buffers, decoder surfaces and temporary allocations still add overhead. A two-second lower bound remains for usable buffering.
2. **Conversion bursts:** limit each audio/conversion step to the remaining buffer headroom and one quarter of the target, avoiding a whole 20-second conversion burst when almost full. The separate video pipeline continues copying compressed packets unchanged; no software video decoder or additional playback engine was added.
3. **Audio default:** when language/commentary scores tie, prefer a track accepted unchanged by the native audio pipeline. The real UHD file offered English TrueHD 7.1 and English AC-3 5.1. Previously the first track forced TrueHD → AAC stereo conversion; now AC-3 can remain 5.1 with no audio conversion. Explicit track switching still works. A foreign-language or commentary track does not win merely because it can be copied.
4. **Append listener lifetime:** remove both SourceBuffer listeners on success, asynchronous error and synchronous append rejection. Previously every successful append retained its error listener; quota errors also retained updateend listeners. Regression coverage exercises 100 appends and both failure modes.
5. **Safari resume startup:** the actual player and a minimal Vidstack reproduction stayed at readyState 0 when the first ManagedMediaSource fragment started at the saved 1:08:44 position. Initial remux now bootstraps at zero and seeks to the saved position on `canplay`; native direct/HLS resume behavior is retained. Remote playback is disabled on the native element from creation for MMS, and the bind handler uses the actual video element. The minimal reproduction then reached readyState 4 and advanced from 4,124 to 4,140.4 s in its 20-second observation window.
6. Added a loopback-only live-source benchmark harness. Private signed source inputs are excluded from Git and Docker build context. Committed results redact signed media paths.

## Measured real TorBox playback

The test used the supplied temporary invite. Sources were already cached. No torrent upload was needed. Initial direct playback was observed in the actual viewer; detailed remux runs used the same application `RemuxSession` in a local Safari test page. Times include local API/media relay and CDN work. Warm CDN/cache timings must not be treated as controlled before/after speedups.

| Source | Route/audio | First frame | Seek to 10 min / 50 min / 1 min |
|---|---|---|---|
| 2.6 GB H.264/AAC MP4 | Viewer direct play | 3.8 s (viewer info) | Resume from saved position observed; timed seeks covered below |
| 71.14 GB 2160p HEVC Main10 MKV, hybrid DV/HDR release | Remux, English AC-3 5.1 copied | 0.683 s warm | 2.415 / 2.425 / 2.309 s |
| 79.90 GB 2160p HEVC MKV, DTS-HD/TrueHD release | Remux, forced DTS → AAC stereo | 6.697 s | 2.217 / 3.114 / 3.314 s |
| 71.14 GB MKV above | Remux, forced **real TrueHD 7.1** → AAC stereo | 0.824 s warm | 2.321 / 2.816 / 0.803 s |
| 24.59 GB HEVC Main10 HDR/E-AC-3 MKV | Probe accepted; **no first frame in 30 s**, twice | Failed | Not reached |
| 35.63 GB UHD HDR/DTS-HD/TrueHD release | Relay returned **502** during probe | Failed | Not reached |
| 7.6 GB UHD HDR AV1/Opus release | Native AV1 gated; TorBox HLS fallback requested | 2.013 s warm | 3.821 s to 10 min / 21.714 s back to 1 min |

DTS playback advanced **13.97 seconds in 15 wall-clock seconds**; TrueHD playback advanced **14.64 seconds**. These are short windows, not a sustained-throughput benchmark. Browser frame-quality snapshots reported zero dropped frames but unusually low total-frame counts, so they do not establish full-rate 4K playback or a reliable FPS measurement. Audio conversion/passthrough was established from track routing and successful playback, not a subjective listening test or receiver channel/Atmos verification. Test pages were muted.

For the HDR web release failure, the timeout snapshot showed currentTime 0, readyState 0, 49.15 seconds of audio buffered, and **no buffered video**. The video muxer had emitted only 28 bytes and read to timestamp 9.551 s. Root cause remains unresolved (source/GOP/mux/network interaction); do not describe this release as compatible based solely on codec probes. The normal viewer has its existing longer startup watchdog and fallback; that recovery was not proved for this file in the isolated 30-second test.

### Native HLS follow-up

The AV1 source returned a usable TorBox HLS playlist (HTTP 200, 1,563 segments, VOD ENDLIST). Native Safari video was visibly rendered. The first bare-video test reached its first frame in 4.531 s but timed out after 60 s on the immediate 10-minute seek. A retest using the application's existing HLS scrub warmer and one Safari seek retry passed: first frame 2.013 s, forward seek 3.821 s, backward seek 21.714 s, duration 7,815 s. Cache state changed between tests; this is not proof that warm-up alone fixed the timeout. The backward seek remains slow and on-demand TorBox HLS should not be presented as instant. No additional HLS engine was installed.

### Subtitles

Native WebVTT text cues became active in all three successful large-file tests, including after seeks. This validates Safari's native text-track path; it does **not** validate external subtitle discovery/download, synchronization against a particular release, ASS styling, or embedded MKV text/PGS extraction. The remux still discards embedded subtitle tracks. Prefer an existing external SRT/WebVTT track or an alternate release. Image subtitles require server burn-in or another renderer; none was added.

### Memory, buffering and battery

Ten samples over approximately 50 seconds of simulator playback showed combined simulator WebKit WebContent/GPU/Networking RSS peaking at **707.7 MiB** and CPU at **120.3%** (100% = one Mac core). Other existing simulator Safari tabs were open. This is process RSS, not JS heap or MSE occupancy; it is not an isolated per-file A/B benchmark. Raw aggregate samples are included. `appendedBytes` in playback JSON is cumulative traffic, **not resident buffer memory**.

The byte-policy regression test checks 50, 100, 150 and 200 Mb/s sources. Memory remains approximate because frame surfaces, native decoders and GOP-sized fragments are outside that budget. No iPhone battery, temperature, jetsam threshold, real-device decode or HDR/Dolby Vision display claim can be made from this simulator. The simulated display reported SDR. The video remained compressed HEVC through remux; native OS decode is used, but this does not prove a particular physical iPhone's hardware path.

## Unsupported formats and recommended routes

- Keep native `<video>` / ManagedMediaSource for supported H.264/HEVC and copy AC-3/E-AC-3 when accepted. Select an equal-language compatible audio track before converting TrueHD/DTS. This reduces conversion work without adding an engine.
- Keep existing browser **audio-only** conversion for DTS/TrueHD on Safari versions with a working AAC encoder; the real 7.1 source was exercised here. DTS-HD extension fidelity and TrueHD Atmos/object preservation were not verified; stereo AAC does not preserve Atmos.
- For unsupported AV1, DV-only profiles, or platforms without the required audio encoder, use the existing TorBox HLS route or choose a compatible source. No WASM software video decoder or synchronized WebAudio engine is justified by this run.
- Retain the AV1 capability gate, but do not use this simulator to blacklist real iPhone AV1 hardware. WebKit has documented MediaCapabilities AV1 reporting bugs; validate affected real OS/device combinations separately.
- Preserve MMS OS streaming hints. Native HLS is also the existing route for incompatible remote playback targets; remux AirPlay remains limited by MMS remote-playback requirements.

References: [WebKit MMS on iPhone](https://webkit.org/blog/14735/webkit-features-in-safari-17-1/), [MMS memory/remote-playback behavior](https://developer.mozilla.org/en-US/docs/Web/API/ManagedMediaSource), [WebKit AV1 capability reporting issue](https://bugs.webkit.org/show_bug.cgi?id=311593), [Apple simulator hardware differences](https://developer.apple.com/documentation/metal/developing-metal-apps-that-run-in-simulator).

## Local deployment and preservation

- Database backup: `backups/pre-iphone-compat-2026-12-07.sql.gz`, mode 600. Existing backups retained.
- Rebuilt the existing `marquee-max-web` image and recreated only its web service (`up -d --no-deps web`). Data services and named volumes were not recreated.
- Before/after checks: 1 link, 3 settings rows, 2 history rows. Settings-content digest and session-secret digest unchanged. Playback naturally updates activity/history positions and play counts.
- All configured service health checks passed after restart. Admin remains localhost-bound. No new dependencies.
- Frontend validation: **28 tests passed**, TypeScript and Vite production build passed, Docker production build passed, `git diff --check` passed. Existing Vite chunk-size and static/dynamic-import warnings remain. Backend source unchanged; no new backend test claim.

## Reproduction

The synthetic harness remains unchanged at `/`; new live checks are `live.html` and `hls.html`. Start the Range/result server on 8099 and Vite harness on an unused loopback port, e.g. 5200. `live-config.json` is private, local and ignored: entries contain `{title, size, release, src}` returned by the authorized local `/api/play` flow. Never commit invites, session values or signed source URLs. Test configuration used entries 0=71 GB hybrid, 1=79.9 GB DTS, 2=HDR web, 3=AV1 metadata, 4=resolved AV1 HLS URL. Case 4 in `live.html` explicitly reuses source 0 and forces TrueHD. Case 1 forces the DTS track; all other cases use automatic track choice. `?case=0&all=1&auto=1` runs the sequence. `hls.html` exercises native Safari HLS and the app's scrub warmer.

Sanitized results: `tools/bench/results-2026-12-07-iphone/`. This run does not cover long sessions, native fullscreen/PiP/AirPlay gestures, iPad, physical device battery/HDR output, or induced network-loss recovery. Earlier synthetic benchmarks in the preceding audit are historical evidence, not rerun results.

## Final installed-viewer retest

After the final rebuild and a fresh page load, the actual viewer played the 71 GB UHD MKV in **Browser remux** mode, resumed at **1:08:44**, and advanced visibly to 1:08:51. Playback info reported **Started in 0.8 s** (decoder bootstrap, not a separately timed complete resume seek). Playback was paused after verification. The minimal provider reproduction and final viewer checks establish the resume fix; the separate HDR web-release and 35 GB relay failures above remain limitations.
