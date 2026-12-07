import type { Release } from "../types";
import { device, supports } from "./device";
import { remuxSupported } from "./remux";

/**
 * Can THIS device play the file straight from the CDN? Anything it can't is repackaged in the browser
 * (remux.ts) or, as the last resort, transcoded by TorBox. The server never makes this call: only the
 * device knows what it can decode. These checks work from the release name (before any download starts);
 * the player then confirms them against the real tracks inside the file.
 */

const d = () => device();
/** WebKit (Safari, and every iPhone/iPad browser): native HLS, its own HDR/DV pipeline, no crossOrigin needed. */
export const isWebKit = () => d().webkit;

/**
 * Dolby Vision, by profile as far as the release name tells it:
 *  - "DV" together with "HDR"/"HDR10+" = a hybrid (profile 7 from Blu-ray, or 8.1): the base layer is plain HDR10,
 *    so any device that decodes HEVC Main10 plays it correctly (as HDR10) after a remux, which drops the DV
 *    signalling. DV-capable devices keep full Dolby Vision on direct play of MP4.
 *  - "DV" alone = usually profile 5 (streaming sources): no HDR10 base layer. Played as plain HEVC its colours are
 *    wrong (green/purple), so only a device that decodes Dolby Vision itself may play it, and only as-is (direct).
 */
/** AV1 playable here? WebKit can report AV1 through canPlayType and still refuse to play it without a hardware
 *  decoder (measured in the iOS Simulator), so on WebKit a "not supported" from MediaCapabilities wins. */
export function av1Ok(hdr: boolean): boolean {
  const dv = d();
  if (!(hdr ? dv.av1hdr : dv.av1)) return false;
  return !(dv.webkit && dv.hw?.av1 === false);
}

export type DvRoute = "none" | "native" | "base-layer" | "transcode";
export function dvRoute(r: Pick<Release, "hdr" | "container">): DvRoute {
  if (!r.hdr.includes("DV")) return "none";
  const dv = d();
  const hybrid = r.hdr.some((h) => h !== "DV");
  const mp4 = ["mp4", "m4v", "mov"].includes(r.container);
  if (dv.dolbyVision && mp4) return "native";
  if (hybrid && dv.hevc10) return "base-layer";
  return "transcode";
}
const chromiumEngine = () => ["chrome", "edge", "samsung"].includes(d().browser) && d().os !== "ios";

export interface Verdict {
  ok: boolean;
  reason?: string;
}

/** Is this container (as reported by mediabunny or the file name) playable natively here? */
export function containerNative(container: string): boolean {
  const c = container.toLowerCase();
  if (["mp4", "m4v", "mov", "m4a"].includes(c)) return true;
  if (c === "webm") return !d().webkit;
  if (["mkv", "matroska", ""].includes(c)) return chromiumEngine();
  return false;
}

/** Is an audio codec (mediabunny names) playable natively on this device inside MP4/MKV? */
export function nativeAudio(codec: string): boolean {
  const a = d().audio;
  switch (codec) {
    case "aac":
      return a.aac;
    case "mp3":
      return a.mp3;
    case "opus":
      return a.opus;
    case "flac":
      return a.flac;
    case "ac3":
      return a.ac3;
    case "eac3":
      return a.eac3;
    case "vorbis":
      return !d().webkit;
    default:
      return false;
  }
}

export function canDirectPlay(r: Release): Verdict {
  const dv = d();
  const c = r.container;
  if (["avi", "wmv", "ts", "m2ts", "mpg", "mpeg"].includes(c)) return { ok: false, reason: `${c.toUpperCase()} container` };
  if (!containerNative(c)) return { ok: false, reason: c === "webm" ? "WebM" : "Matroska isn't played natively here" };

  if (r.codec === "mpeg4" || r.codec === "vc1") return { ok: false, reason: "Old video codec" };
  if (r.codec === "hevc" && !dv.hevc) return { ok: false, reason: "HEVC unsupported" };
  if (r.codec === "hevc" && r.hdr.length && !dv.hevc10) return { ok: false, reason: "10-bit HEVC (HDR) unsupported" };
  if (r.codec === "av1" && !av1Ok(r.hdr.length > 0)) return { ok: false, reason: "AV1 unsupported" };
  // Direct play keeps the file's DV signalling, so only a device that decodes Dolby Vision may take it as-is.
  if (dvRoute(r) !== "none" && dvRoute(r) !== "native") return { ok: false, reason: "Dolby Vision" };

  if (r.audio.some((a) => ["dts", "dtshd", "dtsx", "truehd"].includes(a))) return { ok: false, reason: "DTS/TrueHD audio" };
  const only = r.audio.filter((a) => a !== "atmos");
  if (only.length && !only.some((a) => nativeAudio(a))) return { ok: false, reason: "This audio format isn't supported here" };
  // Several languages in one file: a plain <video> can't switch them (only Safari exposes the tracks), so the
  // browser-side remux takes over, which can.
  if (r.audio.length > 1 && !(dv.webkit && ["mp4", "m4v", "mov"].includes(c))) return { ok: false, reason: "Multiple audio tracks" };
  return { ok: true };
}

/**
 * Could the device repackage this file itself (see remux.ts)? That removes the container and audio limits
 * without any server work: video must be decodable as-is, and at least one audio track must be something we can
 * copy or convert (DTS and TrueHD included: they are decoded on the device).
 */
export function remuxLikely(r: Release): boolean {
  const dv = d();
  if (!remuxSupported()) return false;
  if (!["mkv", "mp4", "m4v", "mov", "webm", "ts", "m2ts", ""].includes(r.container)) return false;
  if (r.codec === "mpeg4" || r.codec === "vc1") return false;
  if (r.codec === "hevc" && !(r.hdr.length ? dv.hevc10 : dv.hevc)) return false;
  if (r.codec === "av1" && !av1Ok(r.hdr.length > 0)) return false;
  // The remux copies the HEVC base layer and drops DV signalling: right for hybrids, wrong colours for profile 5.
  if (dvRoute(r) === "transcode") return false;
  // DTS and TrueHD are decoded on the device now (see remux.ts), so they no longer rule the remux out.
  return true;
}

export type PlayPath = "direct" | "remux" | "hls";
export const playPath = (r: Release): PlayPath => (canDirectPlay(r).ok ? "direct" : remuxLikely(r) ? "remux" : "hls");

/** Video codec string playable here? (used on real codec strings from the file) */
export const videoPlayable = (codecString: string) => !!codecString && supports(`video/mp4; codecs="${codecString}"`);
