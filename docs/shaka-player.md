# Marquee Max Shaka

Based on `main` at `cb88da8ba7fe6e8b95c1cacd3e0631ba9511528f` (the merged direct-CDN HLS change). Shaka Player **5.3.7** is pinned exactly in the npm lockfile. On 7 December 2026 this matched npm's stable `latest` and GitHub's latest non-prerelease: https://github.com/shaka-project/shaka-player/releases/tag/v5.3.7.

## Playback integration

`web/src/lib/shaka.ts` supplies a custom Vidstack provider loader, using Vidstack's native video adapter for the existing controls and media events. Shaka is lazy-loaded from the application bundle, not a third-party script CDN. The UI, API, session handling, history saves, external subtitles, casting URLs, audio preferences, TorBox link renewal and HLS seek warmer keep their existing contracts.

Vidstack evaluates built-in loaders before custom ones and recognizes file extensions even with a custom MIME type. Source selection therefore uses an internal encoded source identifier. Only the custom provider decodes it; Shaka receives the exact original URL. Tests cover HLS, DASH and MP4 loader precedence, including signed URLs. Casting continues to receive the original URL.

Shaka uses MSE on Chromium/Android and prefers native HLS on WebKit/iOS, preserving the platform's decoder, fullscreen, PiP and AirPlay paths. Manifest audio tracks use Shaka's audio APIs and the existing language menu. External subtitles remain owned by Vidstack, including timing adjustments and saved language preferences.

A critical Shaka error, unsupported browser, failed import or failed load remounts the existing playback engine at the saved position. Native playback and hls.js are retained. Mediabunny blob sources bypass Shaka entirely; direct-file failures retain the existing native → Mediabunny → TorBox fallback policy. Network and HLS recovery still use the existing retry limits. Shaka is disabled for the remainder of that playback selection after a failure, preventing an engine-switch loop.

Playback now restores the existing device-aware planner: original CDN file first when compatible, Mediabunny remux when needed, and TorBox HLS only when the device cannot handle the media. The unconditional diagnostic HLS request inherited from `main` has been removed. The working direct-CDN HLS delivery remains the fallback transport; no backend or proxy setting was changed.

## Delivery and credentials

No backend, authentication or media relay code was changed. Shaka loads the server-provided CDN URL directly. No networking filter adds TorBox API keys, application session headers or application URL tokens to media requests. Existing server-side key-bearing URL rejection and opt-in relay rules remain in force. The browser tests verify that application session headers and Authorization headers are absent from fixture media requests; backend tests verify actual direct routing and secret rejection with isolated upstreams.

No NAS/VPS deployment, production configuration change or main-branch update is part of this branch.

## Resource use and compatibility

Shaka's MSE target buffer is 15 seconds ahead / 5 seconds behind on low-memory devices, otherwise 30 / 10 seconds. Rebuffering target is 2 seconds, segment prefetch is disabled, and segment requests have bounded retries. Native HLS buffering is controlled by the browser and OS. These are time windows, not hard byte or process-memory limits; large segments and high bitrates can still require substantial memory.

Shaka and native playback use browser media decoders. This integration adds no software video decoder or server video relay. Hardware decoding, HEVC, HDR/Dolby Vision, surround audio and sustained 4K performance depend on browser, OS, hardware, source codecs and network throughput. Mediabunny remains available for supported format/audio conversion fallbacks and may use more CPU. No universal hardware decoding or 4K performance guarantee is implied by automated tests.

The default display name is Marquee Max Shaka in Vite, the manifest and container build defaults. Existing explicit `APP_NAME`/`VITE_APP_NAME` branding overrides still take precedence.

## Validation

Run from the repository root:

```sh
npm --prefix web ci
npm run build
npm test
python3 check_backend.py
# With a Python 3.12 environment containing api/requirements-dev.txt:
(cd api && python -m pytest -q)
```

Browser checks require ffmpeg with libx264/AAC and Playwright browsers:

```sh
cd web
npx playwright install chromium webkit
npm run test:media
npm run test:browser
```

The browser harness mounts the real Player and its controls with mocked API responses and generated synthetic H.264/AAC HLS. A separate Vite config serves MPEG-TS as static media rather than treating `.ts` files as TypeScript. Generated media is ignored by Git and lives outside the production public directory. Chromium and WebKit run both desktop and mobile device profiles. These profiles emulate browser/device settings; they are not physical Android or iOS devices.

Initial integration results on 7 December 2026 (before the direct-first follow-up below):

- Production TypeScript/Vite build passed. Existing dynamic-import and large-chunk warnings remain; Shaka is a separate lazy chunk (about 294 kB gzip).
- 36 frontend unit tests passed, including loader routing, signed URL preservation, audio bridging, critical/recoverable errors and engine disposal during lazy loading.
- 12 browser tests passed: resume, repeated forward/backward seeks, play/pause, playback rate, history, teardown, failed Shaka import fallback, manifest audio switching without a new play request, external subtitle rendering and timing shifts.
- All 150 API tests passed on Python 3.12 with fake Redis/SQLite, including authentication, providers, backup/migration and media relay rules. Dependency deprecation warnings remain.
- `check_backend.py` passed: 90 Python files parsed and all 3 direct-routing/credential-isolation checks passed.
- npm audit reports 6 existing development-tool advisories (3 moderate, 1 high, 2 critical), involving Vite/Vitest and their dependencies. Their suggested fixes require major toolchain upgrades. They are not introduced by Shaka; a toolchain migration is outside this playback change.

Before any separately authorized deployment, test real iPhone/iPad, Android and desktop hardware against authorized TorBox content: high-bitrate 4K HEVC remuxes, long sessions, repeated long-distance seeks, URL expiry/reconnect, multiple audio codecs, HDR, subtitles, fullscreen/PiP and casting. Measure CPU/RAM, decoder use, CDN throughput and NAS/VPS network traffic. Live TorBox/NAS behavior and physical-device performance were not tested or changed here.


## Direct-first follow-up and Xcode iOS validation

The deployed integration still inherited a temporary `if (true)` diagnostic that fetched a direct link and then immediately requested TorBox HLS for every source. Removing it restores `planFile`: compatible MP4 begins on the original CDN file, supported incompatible containers/audio use browser remux, and genuinely incompatible media still requests TorBox HLS. Connection failures keep the existing retry policy rather than causing a transcode. Secret-bearing URL rejection, optional relay configuration and HLS/CDN routing are unchanged.

Regression coverage now includes compatible MP4 with resume and seeking and asserts exactly one `direct` play request and zero `hls` play requests. HLS browser fixtures explicitly describe incompatible Dolby Vision media, so those tests exercise the retained HLS fallback rather than depending on the removed override. Planner tests also cover audio/container remux, unreachable files and unsupported-media HLS fallback.

Xcode Simulator testing used **iPhone 17 Pro / iOS 26.3**, controlled through Safari's visible UI:

- The existing live test site authenticated and played the cached Big Buck Bunny 2160p source through Shaka/native HLS. Its info panel reported **2.5 seconds** to start; actual video frames were visible and the position advanced. This was the previously deployed build, not the new direct-first change.
- The revised local build played a generated H.264/AAC MP4 through **Shaka · Direct play**. Its info panel reported **0.6 seconds** to start; the video advanced, backward seeking and pause worked. The local fixture API has no TorBox credentials or connection. These timings are different workloads and are not a before/after performance comparison.
- The test-only Vite configuration now serves an isolated fixture API so the same real Player harness can be opened manually in Simulator at `http://127.0.0.1:5180/tests/browser/index.html?resume=8` after running `npm run dev -- --config vite.browser.config.ts --host 127.0.0.1 --port 5180` from `web/`. Generate test media first. This server is local only and never included in the production build.

This validates iOS Simulator Safari behavior, not physical iPhone hardware decoding, battery use or sustained 4K-remux performance. The updated direct-first branch still needs separately authorized rebuild/redeployment on the test NAS for real TorBox direct-file compatibility testing. No remote deployment was performed for this follow-up.

Follow-up validation: production build passed; **39 frontend unit tests**, **16 browser tests** and all **3 direct-routing checks** passed. The existing 150-test backend result above remains the baseline; backend source was not changed in this follow-up.
