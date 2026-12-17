# Marquee Max

The active Marquee project. The `main` branch is the preferred installation baseline and includes the Direct CDN HLS implementation tested on the NAS with physical iPhone and desktop Chromium playback.

## Current playback baseline

TorBox HLS output is played in the browser, with eligible CDN media segments delivered directly to the viewer while Marquee handles authentication and playlists. No NAS-side video transcoding is required. The current implementation forces HLS as an experimental diagnostic; automatic fallback, output quality/HDR, cross-device coverage and security validation remain outstanding. See [the experiment report](docs/DIRECT-CDN-HLS-EXPERIMENT.md) before production use.

```sh
git clone --branch main https://github.com/ray0189/marquee-max.git
cd marquee-max
```

Earlier Marquee and Nuvio variants are superseded as development targets; their history is retained.

- **Unified foundation:** catalogue, invites, device sessions, audio/subtitles, continue watching, administration, monitoring, encrypted backups and migration.
- **Fusion provider support:** TorBox, Real-Debrid, AllDebrid, Premiumize, Debrid-Link and Offcloud adapters, with their mocked HTTP tests. Optional providers require their own accounts and configuration.
- **Main browser audio selection:** shared language and commentary scoring extracted into a reusable module, with Unified’s device-side remux and AC-3/DTS/TrueHD decoding. Experimental MME/Movi engines are not enabled; their documented device/HDR gaps are not solved by combining them.
- **Max fixes:** compatible MP4 starts directly without forced index downloads; same-file remux recovery retains position; a changing hero list cannot select an out-of-range title.
- **Direct TorBox transport:** viewer-specific CDN resolution and cached URLs, with no speculative transcode. This installation enables `TORBOX_RELAY_FALLBACK=true` in `.env`: links containing the account key stay on the server and play through a signed relay URL. Safe links still stream directly. Relayed video uses NAS/VPS bandwidth. Restart the API and worker after changing this setting; installations without this override keep relay disabled by default.

## Playing in another app

Each viewer picks a player under **Settings** (the gear, or their initial on a computer). Phones and tablets are asked the first time Play is pressed; computers start in the browser. The choice is stored per device.

| Device | Players |
|---|---|
| iPhone, iPad | Infuse, VidHub, VLC, Outplayer, SenPlayer, nPlayer, Fileball, copy link |
| Android | VLC, MX Player, MX Player Pro, Just Player, Next Player, mpv, mpvKt, mpvEx, Nova, Kodi, Android's own chooser, copy link |
| Mac | Infuse, VidHub, IINA, copy link |
| Windows, Linux | copy link |

Infuse (8.4.7 or later) and VidHub return to Marquee and save the position. No other app can report it to a web page, so Marquee asks where you stopped when you come back. Link formats and their sources are in `web/src/lib/players.ts`.

Other apps get the original file, never TorBox HLS. If TorBox's link contains the account key, the file goes through the signed server relay, so `TORBOX_RELAY_FALLBACK=true` is needed and the server carries that traffic. Sources keep the admin's quality order; if a 4K remux is too heavy for a viewer's connection, pick a lighter one under Sources.

## Start

Open the app on this Mac at **http://localhost:8080**. Administration is at **http://localhost:8081/admin**. Start the app with `start-mac.command` first. These local URLs work only on this Mac; to share access, configure a public address and create a viewer invite in admin.

To check an existing installation, double-click `check-streaming.command`. It shows running services, checks the API, and reports the active TorBox relay setting without exposing keys or changing settings. Actual video playback still needs to be checked in your browser.

To apply saved streaming settings to an existing Mac installation, double-click `restart-streaming.command` with Docker Desktop running. It recreates the API and worker so they reload `.env`, waits for readiness, and keeps your saved data. Playback may briefly pause. Use `start-mac.command` for first-time installation.

### On this Mac — no coding needed

1. Open Docker Desktop and finish any first-time setup prompts.
2. In Finder, open this `app` folder and double-click `start-mac.command`. Keep the computer awake while the first build finishes.
3. When the admin page opens, choose an admin password, then add your TMDB and TorBox keys under **Keys**.
4. Under **Invite links**, create a link for yourself and open it to try browsing and playing a title.
5. To get help testing on this Mac, share the viewer invite and describe what happened. For testing from another computer, first follow the [online setup guide](docs/SETUP.md#3-put-it-online-with-a-cloudflare-tunnel) and set **Address friends use** to that public address. A `localhost` link only works on this Mac. Keep your admin password and API keys private.

If startup fails, the launcher keeps its error visible so you can copy the message for help. Leave Docker Desktop running while using Marquee Max.

On this Mac, open Docker Desktop and double-click `start-mac.command`. It builds and starts a separate `marquee-max` Docker stack, generates internal passwords on first use, preserves existing settings and data, and opens the admin page after startup. Docker Desktop must be running whenever you use the app. To stop it, run `docker compose -p marquee-max stop` from this folder; launch the script again to restart it. Share a viewer invite after configuring the public address in admin for browser testing.

Install Docker with Compose, then run `docker compose up -d --build` from this folder. Open `http://localhost:8081` for private administration, set keys, and create viewer invites. Public viewing uses port 8080. See [setup](docs/SETUP.md), [providers](docs/PROVIDERS.md) and `.env.example`.

## Build and verify

```
npm --prefix web ci
npm run build
npm test
python3 check_backend.py
cd api
python3.12 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/pytest
```

The production frontend is `web/dist`; the Docker web build uses the same source. Live TorBox playback, CDN CORS/range behavior and device compatibility require real-account browser checks. No deployment or credentials are included.
