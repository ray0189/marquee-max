// Get a film ready before Play is pressed: ask the server to make TorBox's stream (POST /api/prepare), then fetch the
// first pieces at the place it will start. Play then uses the answer instead of asking again. The server decides
// whether to do it at all (its setting, TorBox's limits); a "no" simply means Play does the work itself.
import { post } from "../api";
import type { MediaType, PlayResult, StreamItem } from "../types";
import { isWebKit, playPath } from "./compat";
import { converted, easy } from "./converted";
import { device } from "./device";
import { dropPreload, preloadHls, releasePreload } from "./preload";
import { currentMbps } from "./speed";

export interface Target {
  type: MediaType;
  id: number;
  season?: number | null;
  episode?: number | null;
}

const PREPARED_TTL_MS = 45 * 60 * 1000; // the server keeps a stream for an hour

/**
 * Tallest picture to ask TorBox for: undefined is the original size. A phone can't show more than 1080p, and a slow
 * connection can't carry TorBox's 4K (it peaks around 30 Mbps). Pure, so it is unit-tested.
 */
export function heightFor(kind: string, maxRes: number, linkMbps: number | null, saveData = false): 720 | 1080 | undefined {
  if (saveData || (linkMbps !== null && linkMbps < 6)) return 720;
  if (kind === "phone" || maxRes <= 1080 || (linkMbps !== null && linkMbps < 35)) return 1080;
  return undefined;
}

export const wantedHeight = () => {
  const d = device();
  return heightFor(d.kind, d.maxRes, currentMbps(), d.saveData);
};

export const keyOf = (t: Target) => `${t.type}:${t.id}:${t.season ?? 0}:${t.episode ?? 0}`;

interface Entry {
  hash: string;
  at: number;
  result: Promise<PlayResult | null>;
}
const ready = new Map<string, Entry>();
let current: string | null = null; // whose first pieces are being kept

const live = (e: Entry | undefined) => (e && Date.now() - e.at < PREPARED_TTL_MS ? e : undefined);

/** The source prepared for this title, if any: the watch page plays that one instead of choosing again. */
export const preparedHash = (t: Target): string | null => live(ready.get(keyOf(t)))?.hash ?? null;

const asking = new Map<string, Promise<string | null>>();

/**
 * Ask whether the server already has this title standing by (api/app/standby.py): one quick request, no source list
 * needed. `at` is where it will start, to fetch the first pieces too; null when that isn't known yet.
 * Resolves to the source it uses, or null.
 */
export function askReady(t: Target, at: number | null): Promise<string | null> {
  if (t.type === "tv" && (t.season == null || t.episode == null)) return Promise.resolve(null);
  const key = keyOf(t);
  const have = live(ready.get(key));
  if (have) {
    if (at !== null && current !== key) void have.result.then((r) => r && load(key, r, at));
    return have.result.then((r) => (r ? have.hash : null));
  }
  const pending = asking.get(key);
  if (pending) return at === null ? pending : pending.then((h) => (h ? askReady(t, at) : null));
  const p = post<{ hash: string | null; result: PlayResult | null }>("/api/ready", {
    media_type: t.type, tmdb_id: t.id, season: t.season ?? undefined, episode: t.episode ?? undefined, max_height: wantedHeight(),
  })
    .then(({ hash, result }) => {
      if (!hash || !result) return null;
      if (!live(ready.get(key))) ready.set(key, { hash, at: Date.now(), result: Promise.resolve(result) });
      if (at !== null) load(key, result, at);
      return hash;
    })
    .catch(() => null)
    .finally(() => asking.delete(key));
  asking.set(key, p);
  return p;
}

/**
 * How long to wait before preparing the best source so far. The whole search can take 10 seconds or more; one that is
 * cached and plays anywhere is good enough after a moment, as it is when Play is pressed (pages/Watch.tsx).
 */
export function prepareDelay(top: StreamItem, final: boolean): number {
  if (final) return 100;
  if (converted()) return easy(top) ? 100 : 2500;
  return top.cached && playPath(top.release) !== "hls" ? 300 : 2500;
}

/**
 * Prepare the best source; if TorBox can't stream that one, the next cached one, so a bad source is found before Play
 * rather than after. `at` is where it will start, in seconds. Only cached sources are worth asking about.
 */
export function prepareSource(t: Target, items: StreamItem[], at: number): void {
  const [item, ...rest] = items.filter((i) => i.cached).slice(0, 2);
  if (!item || device().saveData) return;
  const key = keyOf(t);
  const pending = asking.get(key);
  if (pending) return void pending.then((h) => h || prepareSource(t, items, at)); // it may be standing by already
  const have = live(ready.get(key));
  if (have?.hash === item.hash) {
    if (current !== key) void have.result.then((r) => r && load(key, r, at));
    return;
  }
  const result = post<{ result: PlayResult | null }>("/api/prepare", {
    media_type: t.type, tmdb_id: t.id, hash: item.hash, season: t.season ?? undefined, episode: t.episode ?? undefined, mode: "auto", max_height: wantedHeight(), start: Math.floor(at),
  })
    .then((r) => r.result)
    .catch(() => null);
  const entry: Entry = { hash: item.hash, at: Date.now(), result };
  ready.set(key, entry);
  void result.then((r) => {
    if (ready.get(key) !== entry) return;
    if (r) void load(key, r, at);
    else {
      ready.delete(key);
      if (rest.length) prepareSource(t, rest, at);
    }
  });
}

function load(key: string, r: PlayResult, at: number) {
  if (r.mode !== "hls") return;
  current = key;
  void preloadHls(r.url, at, !isWebKit());
}

/**
 * For the player: the prepared answer for exactly this source, or null. It stays available until `usedPrepared`, so a
 * start that is interrupted and run again still finds it.
 */
export async function takePrepared(t: Target, hash: string): Promise<PlayResult | null> {
  const e = live(ready.get(keyOf(t)));
  if (e?.hash !== hash) {
    dropPreload(); // something else is starting: don't compete with it for the connection
    return null;
  }
  return await e.result;
}

/** Nothing was prepared and the answer just came: fetch the start while the player is still being built. */
export function fetchStart(r: PlayResult, at: number): void {
  current = null;
  void preloadHls(r.url, at, !isWebKit());
  releasePreload(60_000);
}

/** The player loaded it: count the play. A later start (after an error, or another day) asks for its own stream. */
export function usedPrepared(t: Target, hash: string): void {
  const key = keyOf(t);
  if (ready.get(key)?.hash !== hash) return;
  ready.delete(key);
  current = null;
  releasePreload(60_000);
  void post("/api/prepare/used", { hash }).catch(() => undefined);
}

const running = new Map<string, Promise<PlayResult>>();

/**
 * Join a request for the same stream that is still running. The player starts over whenever the source search brings
 * new details; asking TorBox again each time made it convert the same film several times at once, all of them slower.
 */
export function joinRunning(key: string, ask: () => Promise<PlayResult>): Promise<PlayResult> {
  const have = running.get(key);
  if (have) return have;
  const p = ask().finally(() => running.delete(key));
  running.set(key, p);
  return p;
}
