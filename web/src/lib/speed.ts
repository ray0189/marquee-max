// Connection speed: measured once on the home page (and re-measured every 20 minutes), then used to pick sources
// that won't stall, to size the buffer, and to start HLS at the right quality instead of guessing.
import { withSession } from "../api";

export interface Speed {
  mbps: number; // megabits per second, server -> this device
  at: number; // when measured (ms since epoch)
}

const KEY = "marquee.speed";
export const SPEED_TTL_MS = 20 * 60 * 1000;

// --- pure helpers (unit-tested) ---------------------------------------------------------------------------------

export const mbps = (bytes: number, ms: number) => (ms > 0 ? (bytes * 8) / (ms / 1000) / 1e6 : 0);

/** Average bitrate of a file in Mbps, from its size and running time. */
export const fileMbps = (sizeBytes: number, runtimeMin: number) => (sizeBytes > 0 && runtimeMin > 0 ? (sizeBytes * 8) / (runtimeMin * 60) / 1e6 : 0);

export type Fit = "ok" | "tight" | "too-heavy" | "unknown";

/** Will this file play smoothly on this connection? Averages hide peaks, so "ok" needs 30 % headroom. */
export function fit(sizeBytes: number, runtimeMin: number | null | undefined, linkMbps: number | null): Fit {
  const need = fileMbps(sizeBytes, runtimeMin ?? 0);
  if (!need || !linkMbps) return "unknown";
  if (need * 1.3 <= linkMbps) return "ok";
  if (need <= linkMbps) return "tight";
  return "too-heavy";
}

/**
 * Buffer multiplier for the in-browser remux (bufferPolicy.bufferTarget's squeeze). A connection barely faster
 * than the file needs the most buffer to ride out dips; one with lots of headroom refills in seconds, so it can
 * hold less and save memory.
 */
export function linkSqueeze(linkMbps: number | null, mediaBytesPerSecond: number): number {
  const media = (mediaBytesPerSecond * 8) / 1e6;
  if (!linkMbps || !(media > 0)) return 1;
  const r = linkMbps / media;
  if (r <= 1.5) return 1;
  if (r >= 5) return 0.6;
  return 1 - ((r - 1.5) / 3.5) * 0.4;
}

/** hls.js settings from the measured speed: start at the right quality, buffer more on a slow link. */
export function hlsTuning(linkMbps: number | null): { abrEwmaDefaultEstimate?: number; maxBufferLength: number } {
  if (!linkMbps) return { maxBufferLength: 120 };
  const maxBufferLength = linkMbps < 15 ? 180 : linkMbps > 100 ? 60 : 120;
  // hls.js's first-segment guess is 500 kbps; a measured figure (kept a little under, to be safe) starts sharper.
  return { abrEwmaDefaultEstimate: Math.round(linkMbps * 0.8 * 1e6), maxBufferLength };
}

/** Fresh enough to trust? */
export const fresh = (s: Speed | null, now: number) => !!s && now - s.at < SPEED_TTL_MS && s.mbps > 0;

// --- measurement --------------------------------------------------------------------------------------------------

export function lastSpeed(): Speed | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null") as Speed | null;
    return s && s.mbps > 0 ? s : null;
  } catch {
    return null;
  }
}

/** The measured speed, or the browser's own estimate (Network Information API) when there isn't one yet. */
export function currentMbps(): number | null {
  const s = lastSpeed();
  if (s) return s.mbps;
  const d = (navigator as Navigator & { connection?: { downlink?: number } }).connection?.downlink;
  return d && d > 0 ? d : null;
}

/** Time a download, counting from the first byte so the server's start-up time isn't mistaken for slowness. */
async function timed(bytes: number, signal: AbortSignal): Promise<number> {
  const r = await fetch(withSession(`/api/speedtest?bytes=${bytes}&t=${Date.now()}`), { cache: "no-store", credentials: "include", signal });
  if (!r.ok || !r.body) throw new Error(`speed test ${r.status}`);
  const reader = r.body.getReader();
  let got = 0;
  let first = 0;
  let firstBytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!first) {
      first = performance.now();
      firstBytes = value.length;
    }
    got += value.length;
  }
  return mbps(got - firstBytes, performance.now() - first);
}

let running: Promise<Speed | null> | null = null;

/** Measure unless a recent figure exists. Small probe first; a fast link gets a bigger one for an accurate figure. */
export function measureSpeed(force = false): Promise<Speed | null> {
  const now = Date.now();
  const prev = lastSpeed();
  if (!force && fresh(prev, now)) return Promise.resolve(prev);
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
  if (saveData) return Promise.resolve(prev);
  running ??= (async () => {
    const ctl = new AbortController();
    const stop = setTimeout(() => ctl.abort(), 12000);
    try {
      let m = await timed(512 * 1024, ctl.signal);
      if (m > 8) m = Math.max(m, await timed(m > 60 ? 8 * 1024 * 1024 : 3 * 1024 * 1024, ctl.signal));
      const s = { mbps: Math.round(m * 10) / 10, at: Date.now() };
      localStorage.setItem(KEY, JSON.stringify(s));
      return s;
    } catch {
      return prev;
    } finally {
      clearTimeout(stop);
      running = null;
    }
  })();
  return running;
}
