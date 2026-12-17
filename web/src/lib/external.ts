/**
 * Keeping the viewer's place when a film plays in another app.
 *
 * What was opened is remembered here rather than in the address the app returns to, so a crafted link can't write to
 * someone's history. Apps that don't report a position are covered by asking the viewer (ExternalPlayer.tsx).
 */
import { put } from "../api";
import type { MediaType } from "../types";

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
  /** Position it was opened at, in seconds. */
  start: number;
  /** When the app was opened (ms), or 0 if it hasn't been yet. */
  openedAt: number;
}

/** A file name apps can identify ("Inception-2010.mkv", "Mad-Men-S01-E02.mkv"). */
export function fileName(p: Pick<Pending, "title" | "season" | "episode">, year: number | null, file: string): string {
  const base = p.title.normalize("NFKD").replace(/\p{M}/gu, "").replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "Video";
  const n2 = (n: number) => String(n).padStart(2, "0");
  const tail = p.season != null && p.episode != null ? `-S${n2(p.season)}-E${n2(p.episode)}` : year ? `-${year}` : "";
  const ext = /\.([a-z0-9]{2,4})$/i.exec(file)?.[1]?.toLowerCase() ?? "mkv";
  return `${base}${tail}.${ext}`;
}

/** What to store for a reported position, or null to leave the history alone. TMDB lengths are rounded and often
 *  include adverts, so the last tenth counts as finished. */
export function finalPosition(raw: string | null, duration: number): number | null {
  const pos = raw ? Number(raw) : NaN;
  if (!Number.isFinite(pos) || pos <= 0) return null;
  return duration > 0 && pos >= duration * 0.9 ? duration : pos;
}

const ASK_AFTER = 60_000; // back sooner than this: it probably didn't open
const ASK_WITHIN = 24 * 3600_000;

/** Where the viewer probably stopped, judging by the clock: null when there's nothing to ask about. */
export function guessPosition(p: Pending, now: number): number | null {
  const away = now - p.openedAt;
  if (!p.openedAt || away < ASK_AFTER || away > ASK_WITHIN) return null;
  const pos = p.start + away / 1000;
  return p.duration > 0 ? Math.min(pos, p.duration) : pos;
}

export const samePlay = (a: Pending, b: Pick<Pending, "type" | "id" | "season" | "episode">) =>
  a.type === b.type && a.id === b.id && a.season === b.season && a.episode === b.episode;

/** Saves the position; "finished" also works when the length is unknown. */
export async function savePlace(p: Pending, position: number | "finished", length = p.duration): Promise<void> {
  const duration = position === "finished" ? length || 1 : length;
  await put("/api/history", {
    media_type: p.type, tmdb_id: p.id, season: p.season, episode: p.episode,
    position: position === "finished" ? duration : position, duration,
    title: p.title, poster: p.poster, backdrop: p.backdrop,
  });
  clearPending();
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
