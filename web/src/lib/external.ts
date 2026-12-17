/**
 * Playing in a separate app (Infuse) instead of the in-page player.
 *
 * Infuse decodes MKV, HEVC, Dolby Vision, DTS and TrueHD itself, so it always gets the original file: no browser remux
 * and no TorBox transcode. URL format: https://support.firecore.com/hc/en-us/articles/215090997
 *
 * When the viewer closes the video, Infuse opens x-success with the position. What was playing is remembered here
 * rather than in that URL, so a crafted link can't write to someone's history.
 */
import { device } from "./device";
import { prefs } from "./prefs";
import type { MediaType } from "../types";

export type PlayerChoice = "browser" | "infuse";

/** Infuse exists only on Apple devices. */
export const infuseAvailable = (): boolean => ["ios", "mac"].includes(device().os);

/** The player to use here: the viewer's own choice, otherwise Infuse wherever it exists. */
export const playerChoice = (): PlayerChoice => (infuseAvailable() ? (prefs().player ?? "infuse") : "browser");

export interface Pending {
  type: MediaType;
  id: number;
  season: number | null;
  episode: number | null;
  hash: string;
  title: string;
  poster: string | null;
  backdrop: string | null;
  /** Expected length in seconds (TMDB), or 0 when unknown. */
  duration: number;
}

/** A file name Infuse can identify ("Inception-2010.mkv", "Mad-Men-S01-E02.mkv"). */
export function infuseName(p: Pick<Pending, "title" | "season" | "episode">, year: number | null, file: string): string {
  const base = p.title.normalize("NFKD").replace(/\p{M}/gu, "").replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "Video";
  const n2 = (n: number) => String(n).padStart(2, "0");
  const tail = p.season != null && p.episode != null ? `-S${n2(p.season)}-E${n2(p.episode)}` : year ? `-${year}` : "";
  const ext = /\.([a-z0-9]{2,4})$/i.exec(file)?.[1]?.toLowerCase() ?? "mkv";
  return `${base}${tail}.${ext}`;
}

/** `src` may be relative (the server's relay); another app needs the full address. */
export function infuseUrl(src: string, filename: string, position: number, origin: string): string {
  const q: [string, string][] = [["url", new URL(src, origin).href]];
  if (position > 5) q.push(["position", String(Math.floor(position))]);
  q.push(["filename", filename], ["x-success", `${origin}/played`], ["x-error", `${origin}/played/failed`]);
  return "infuse://x-callback-url/play?" + q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
}

/** What to store after Infuse closes, or null to leave the history alone (no usable position). TMDB lengths are
 *  rounded and often include adverts, so the last tenth counts as finished. */
export function finalPosition(raw: string | null, duration: number): number | null {
  const pos = raw ? Number(raw) : NaN;
  if (!Number.isFinite(pos) || pos <= 0) return null;
  return duration > 0 && pos >= duration * 0.9 ? duration : pos;
}

const KEY = "mq_external_v1";
export function setPending(p: Pending): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* private mode: it still plays, but the position isn't saved */
  }
}
export function getPending(): Pending | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") as Pending | null;
  } catch {
    return null;
  }
}
export function clearPending(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing to clear */
  }
}
