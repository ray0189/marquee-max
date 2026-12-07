# ADR 000: Production playback is the baseline; MME is removed

**Status:** accepted (2026-12-07)

## Context
Production (`main` at a198707) plays reliably. Marquee Next made the experimental MME engine the default and
added stacked buffer layers (OPFS disk cache, in-memory read cache and reserve). Marquee Fusion moved TrueHD/DTS
files to a software decoder (Movi). Both play worse in real use. On `main`, MME was already off for everyone except
one hard-coded profile, yet its diagnostics overlay and SDK imports were loaded for every viewer.

## Decision
- One engine: the legacy `RemuxSession` (mediabunny → MSE, hardware video decode, on-device audio conversion only
  where needed), native direct play on Safari, and TorBox's own HLS transcode as an automatic last resort.
- Remove MME completely (the SDK, Rust core, libav WASM, benchmark page, diagnostics overlay and profile flag).
- Keep the remux tuning that shipped in a198707 and runs in production today: desktop budget of 120 MB, about
  15 MB kept behind the playhead, and paused time not counting towards giving up. Also keep the player fix that
  restarts a cancelled start.

## Consequences
- A smaller bundle, no WASM shipped, and nothing extra loads at startup.
- Any change to playback must show a benchmark win over this baseline before it is merged (see the plan, section 6).
