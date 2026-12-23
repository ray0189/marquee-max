// Whether this server plays every film as TorBox's own stream (/api/me). TorBox then re-encodes whatever the file is, so
// a 90 GB 4K file mostly costs time: measured in December 2026, 6 to 7.5 s to set up against 4 to 5 s for a normal 1080p
// H.264 file, and slower pieces after that. The best source is the one TorBox starts fastest; the rest stay in the list.
import type { StreamItem } from "../types";

const KEY = "mq_converted";
let on: boolean | null = null;

export function setConverted(v: boolean): void {
  on = v;
  try {
    localStorage.setItem(KEY, v ? "1" : "0"); // known at once on the next visit
  } catch {
    /* storage unavailable */
  }
}

export function converted(): boolean {
  if (on === null) {
    try {
      on = localStorage.getItem(KEY) === "1";
    } catch {
      on = false;
    }
  }
  return on;
}

/** Same rule as api/app/standby.py choose(), so a title kept ready and one that isn't play alike. */
export function easyKey(it: StreamItem): number[] {
  const r = it.release;
  const height = r.resolution === 1080 ? 3 : r.resolution === 720 ? 2 : r.resolution > 1080 ? 1 : 0;
  const avc = ["avc", "h264", "x264"].includes(r.codec) ? 1 : 0;
  return [it.cached ? 1 : 0, height, avc, r.hdr.length ? 0 : 1, it.size < 15e9 ? 1 : 0, it.owned ? 1 : 0, it.score];
}

/** As good as it gets here: no reason to wait for the rest of the search. */
export function easy(it: StreamItem): boolean {
  const k = easyKey(it);
  return converted() && k[0] === 1 && k[1] === 3 && k[2] === 1 && k[3] === 1 && k[4] === 1;
}
