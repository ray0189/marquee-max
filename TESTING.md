# Marquee Max validation

Run `npm run build` and `npm test` here. `python3 check_backend.py` validates this app’s Python syntax and actual direct-stream routing with isolated upstreams. Run the full API suite from `api/` using Python 3.12 and `requirements-dev.txt`; tests use SQLite and fake Redis.

These checks do not establish real-provider compatibility. Confirm authorized browser playback, repeated seeks, link renewal and sustained high-bitrate playback while measuring NAS/VPS traffic before deployment. Craft Anything’s rebuild checker may not understand the Docker/API layout; a skipped check is not validation.

Shaka integration and browser regression commands, results and device-validation limits are documented in [docs/shaka-player.md](docs/shaka-player.md).
