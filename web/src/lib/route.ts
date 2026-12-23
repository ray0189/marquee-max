// How a browser play starts, and what happens when a TorBox HLS stream fails. Pure, so it is unit-tested.
//
// - A direct link that is safe to hand to the browser (not proxied) plays the file: planFile (direct, then remux,
//   then HLS only for a media failure, never for the network: ADR 002).
// - A TorBox link that the server has to relay (proxied: the link carries the account key) starts on TorBox's HLS
//   instead, so a whole film is not relayed through the server. If HLS fails, it falls back to the file once.
// - With "never send video through this server" on, the server answers with TorBox's HLS at once (hls-only). There is
//   no file to fall back to: a stream that keeps failing gives up quickly, and the watch page takes the next source.
// - Any other provider plays the file. HLS is never requested from a provider first.

export type StartRoute = "hls-first" | "hls-only" | "file";

export interface DirectInfo {
  /** Set by the API for every provider except TorBox (whose responses predate the provider layer). */
  provider?: string;
  proxied?: boolean;
  transcodes?: boolean;
}

export const isTorBox = (d: DirectInfo) => !d.provider || d.provider === "torbox";

/** HLS may only be requested from TorBox or a provider the server says can transcode. */
export const canTranscode = (d: DirectInfo) => isTorBox(d) || d.transcodes === true;

export function startRoute(d: DirectInfo): StartRoute {
  return d.proxied === true && isTorBox(d) ? "hls-first" : "file";
}

export const HLS_RETRIES = 2;

/** One fresh, lighter stream is enough when another source can take over. */
export const hlsRetriesFor = (route: StartRoute | null) => (route === "hls-only" ? 1 : HLS_RETRIES);

/**
 * Whether to ask for a piece again. TorBox converts about two films at once and answers 429 beyond that: that isn't a
 * broken source, and taking another one would only make it busier, so wait for a turn (hls.js itself never retries a
 * 429). `usual` is hls.js's own answer, `limit` how often any other error is retried. hls.js only pauses between tries
 * while the count is under its own maxNumRetry, and repeats a 404 up to it too: the player sets it for each answer.
 */
export const BUSY_RETRIES = 60; // a second apart
export const retryPiece = (status: number | undefined, count: number, usual: boolean, limit: number) =>
  status === 429 ? count < BUSY_RETRIES : usual && count < limit;

/** How long a stream may take to show its first picture. */
export const hlsStartLimitMs = (route: StartRoute | null) => (route === "hls-only" ? 25000 : 60000);

/** After a source fails: the next cached one not tried yet, up to `max` changes. */
export function nextSource<T extends { hash: string; cached: boolean }>(items: T[], tried: ReadonlySet<string>, max = 3): T | null {
  if (tried.size > max) return null;
  return items.find((i) => i.cached && !tried.has(i.hash)) ?? null;
}

export type HlsRecovery = "retry" | "file" | "give-up";

/**
 * After an HLS stream stops: retry it up to HLS_RETRIES times, then fall back to the file once if this play
 * started on HLS by choice (hls-first) and a direct link exists. Never loops back to HLS from the file.
 */
export function afterHlsFailure(s: { retries: number; route: StartRoute | null; hasDirect: boolean; fellBack: boolean }): HlsRecovery {
  if (s.retries < hlsRetriesFor(s.route)) return "retry";
  if (s.route === "hls-first" && s.hasDirect && !s.fellBack) return "file";
  return "give-up";
}

/** The HLS request itself failed at start (no stream at all): go straight to the file when there is one. */
export function afterHlsStartError(route: StartRoute, hasDirect: boolean): "file" | "fail" {
  return route === "hls-first" && hasDirect ? "file" : "fail";
}
