# Marquee Max Shaka

Based on `main` at `cb88da8ba7fe6e8b95c1cacd3e0631ba9511528f` (the merged direct-CDN HLS change). Shaka Player **5.3.7** is pinned exactly in the npm lockfile. On 7 December 2026 this matched npm's stable `latest` and GitHub's latest non-prerelease: https://github.com/shaka-project/shaka-player/releases/tag/v5.3.7.

## Playback integration

`web/src/lib/shaka.ts` supplies a custom Vidstack provider loader, using Vidstack's native video adapter for the existing controls and media events. Shaka is lazy-loaded from the application bundle, not a third-party script CDN. The UI, API, session handling, history saves, external subtitles, casting URLs, audio preferences, TorBox link renewal and HLS seek warmer keep their existing contracts.

Vidstack evaluates built-in loaders before custom ones and recognizes file extensions even with a custom MIME type. Source selection therefore uses an internal encoded source identifier. Only the custom provider decodes it; Shaka receives the exact original URL. Tests cover HLS, DASH and MP4 loader precedence, including signed URLs. Casting continues to receive the original URL.

Shaka uses MSE on Chromium/Android and prefers native HLS on WebKit/iOS, preserving the platform's decoder, fullscreen, PiP and AirPlay paths. Manifest audio tracks use Shaka's audio APIs and the existing language menu. External subtitles remain owned by Vidstack, including timing adjustments and saved language preferences.

A critical Shaka error, unsupported browser, failed import or failed load remounts the existing playback engine at the saved position. Native playback and hls.js are retained. Mediabunny blob sources bypass Shaka entirely; direct-file failures retain the existing native → Mediabunny → TorBox fallback policy. Network and HLS recovery still use the existing retry limits. Shaka is disabled for the remainder of that playback selection after a failure, preventing an engine-switch loop.

The initial playback planning policy from `main` is unchanged, including its preference for TorBox CDN HLS. This change does not force raw remux files through a new transport or alter TorBox transcoding decisions.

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

Results on 7 December 2026:

- Production TypeScript/Vite build passed. Existing dynamic-import and large-chunk warnings remain; Shaka is a separate lazy chunk (about 294 kB gzip).
- 36 frontend unit tests passed, including loader routing, signed URL preservation, audio bridging, critical/recoverable errors and engine disposal during lazy loading.
- 12 browser tests passed: resume, repeated forward/backward seeks, play/pause, playback rate, history, teardown, failed Shaka import fallback, manifest audio switching without a new play request, external subtitle rendering and timing shifts.
- All 150 API tests passed on Python 3.12 with fake Redis/SQLite, including authentication, providers, backup/migration and media relay rules. Dependency deprecation warnings remain.
- `check_backend.py` passed: 90 Python files parsed and all 3 direct-routing/credential-isolation checks passed.
- npm audit reports 6 existing development-tool advisories (3 moderate, 1 high, 2 critical), involving Vite/Vitest and their dependencies. Their suggested fixes require major toolchain upgrades. They are not introduced by Shaka; a toolchain migration is outside this playback change.

Before any separately authorized deployment, test real iPhone/iPad, Android and desktop hardware against authorized TorBox content: high-bitrate 4K HEVC remuxes, long sessions, repeated long-distance seeks, URL expiry/reconnect, multiple audio codecs, HDR, subtitles, fullscreen/PiP and casting. Measure CPU/RAM, decoder use, CDN throughput and NAS/VPS network traffic. Live TorBox/NAS behavior and physical-device performance were not tested or changed here.
