// How a browser play starts, and what happens when a TorBox HLS stream fails. Pure, so it is unit-tested.
//
// - A direct link that is safe to hand to the browser (not proxied) plays the file: planFile (direct, then remux,
//   then HLS only for a media failure, never for the network: ADR 002).
// - A TorBox link that the server has to relay (proxied: the link carries the account key) starts on TorBox's HLS
//   instead, so a whole film is not relayed through the server. If HLS fails, it falls back to the file once.
// - Any other provider plays the file. HLS is never requested from a provider first.

export type StartRoute = "hls-first" | "file";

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

export type HlsRecovery = "retry" | "file" | "give-up";

/**
 * After an HLS stream stops: retry it up to HLS_RETRIES times, then fall back to the file once if this play
 * started on HLS by choice (hls-first) and a direct link exists. Never loops back to HLS from the file.
 */
export function afterHlsFailure(s: { retries: number; route: StartRoute | null; hasDirect: boolean; fellBack: boolean }): HlsRecovery {
  if (s.retries < HLS_RETRIES) return "retry";
  if (s.route === "hls-first" && s.hasDirect && !s.fellBack) return "file";
  return "give-up";
}

/** The HLS request itself failed at start (no stream at all): go straight to the file when there is one. */
export function afterHlsStartError(route: StartRoute, hasDirect: boolean): "file" | "fail" {
  return route === "hls-first" && hasDirect ? "file" : "fail";
}
