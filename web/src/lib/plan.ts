import type { PlayResult } from "../types";
import { canDirectPlay, containerNative, dvRoute, nativeAudio } from "./compat";
import { device } from "./device";
import { RemuxSession, RemuxUnsupported, remuxSupported } from "./remux";
import { classify, SourceUnreachable } from "./failure";

/**
 * Decide HOW this device plays a file, from what is really inside it (not the release name):
 *
 *   direct  the browser plays the CDN file as-is (container, video and the audio track are all native here)
 *   remux   the browser repackages it live (video copied, audio copied or converted, any language switchable)
 *   hls     TorBox transcodes it (last resort: Dolby Vision on non-Apple, video the device cannot decode, unreadable files)
 */

export type Stage = "direct" | "remux" | "hls";
export interface Plan {
  stage: Stage;
  src?: string;
  session?: RemuxSession;
  /** Short human reason, shown under the player. */
  note: string;
}

const shortContainer = (mime: string) => (mime.includes("matroska") ? "mkv" : mime.includes("webm") ? "webm" : mime.includes("quicktime") ? "mov" : mime.includes("mp4") ? "mp4" : mime.includes("mp2t") ? "ts" : "");
const upper = (c: string) => ({ eac3: "E-AC-3", ac3: "AC-3", dtshd: "DTS-HD", truehd: "TrueHD" }[c] ?? c.toUpperCase());

/** null: the file was read but isn't something the remux can take. Throws SourceUnreachable when no URL answered
 *  in time (a connection problem, not a reason to transcode). */
async function openSession(sources: string[], startAt: number, lang: string): Promise<RemuxSession | null> {
  let reached = false; // some URL answered with an error about the file itself
  for (const src of sources) {
    const opening = RemuxSession.open(src, startAt, lang);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), 14000)));
    try {
      const s = await Promise.race([opening, late]);
      if (s) return s;
      opening.then((x) => x.destroy()).catch(() => undefined); // answered after the deadline: discard
    } catch (e) {
      if (e instanceof RemuxUnsupported) throw e; // the file itself is the problem, another URL won't help
      if (classify(e) === "media") reached = true; // read, but not readable: try the next URL, then report it
      // network or CORS trouble on this URL: try the same-origin proxy next
    } finally {
      clearTimeout(timer);
    }
  }
  if (!reached) throw new SourceUnreachable("Couldn't reach this file in time");
  return null;
}

export interface PlanOpts {
  /** Try the same-origin proxy before the CDN (used after the CDN failed). */
  preferProxy?: boolean;
  /** Skip "play as-is": it already failed at runtime. */
  forceRemux?: boolean;
}

function obviouslyDirect(h: PlayResult["hints"], dv: ReturnType<typeof device>): boolean {
  if (!["mp4", "m4v", "mov"].includes(h.container)) return false;
  if (!(h.codec === "avc" || (h.codec === "hevc" && dv.hevc))) return false;
  if (h.hdr.length) return false;
  const audio = h.audio.filter((a) => a !== "atmos");
  return audio.length === 0 || (audio.length === 1 && audio[0] === "aac");
}

export async function planFile(res: PlayResult, startAt: number, lang: string, opts: PlanOpts = {}): Promise<Plan> {
  const { preferProxy = false } = opts;
  const dv = device();
  const forceRemux = opts.forceRemux ?? false;
  const hints = res.hints;
  const dvr = dvRoute(hints);
  if (dvr === "transcode") return { stage: "hls", note: "This Dolby Vision file has no HDR10 layer this device can show, so TorBox converts it" };
  // Native DV (Apple, MP4): play as-is. Anything else in the file (audio) is checked by the runtime fallbacks.
  if (dvr === "native" && !forceRemux && !preferProxy) return { stage: "direct", src: res.url, note: "Dolby Vision" };

  // Fast path: a file whose name says it plays natively here (MP4 + H.264/HEVC-with-decoder, AAC or unnamed
  // audio, one track) starts at once. Reading the file first cost seconds (a 7.7 MB index through the tunnel)
  // only to conclude "direct". If the guess is wrong (silent audio, or an error) the player falls back to the
  // remux at the same second.
  if (!forceRemux && !preferProxy && obviouslyDirect(hints, dv)) return { stage: "direct", src: res.url, note: "" };

  const urls = [res.url, res.proxy].filter((u, i, a): u is string => !!u && a.indexOf(u) === i);
  const sources = preferProxy ? [...urls].reverse() : urls;

  if (!remuxSupported()) {
    const v = canDirectPlay(hints);
    return v.ok ? { stage: "direct", src: res.url, note: "" } : { stage: "hls", note: `${v.reason ?? "Not playable here"}, so TorBox converts it` };
  }

  let session: RemuxSession | null = null;
  try {
    session = await openSession(sources, startAt, lang);
  } catch (e) {
    if (e instanceof SourceUnreachable) throw e; // slow or dropped connection: the caller retries, never transcodes
    return { stage: "hls", note: `${(e as Error).message}, so TorBox converts it` };
  }
  if (!session) {
    const v = canDirectPlay(hints);
    return v.ok ? { stage: "direct", src: res.url, note: "" } : { stage: "hls", note: "This file couldn't be read in the browser, so TorBox converts it" };
  }

  const cont = shortContainer(session.container);
  const aud = session.allAudio;
  const directOk =
    !forceRemux &&
    containerNative(cont) &&
    (aud.length === 0 ||
      (aud.length === 1
        ? nativeAudio(aud[0].codec)
        : dv.webkit && ["mp4", "mov"].includes(cont) && aud.every((a) => nativeAudio(a.codec))));
  if (directOk) {
    session.destroy();
    return { stage: "direct", src: res.url, note: "" };
  }

  if (aud.length === 0 || session.audios.length > 0) {
    const cur = session.audios[session.audioIndex];
    const skipped = aud.filter((a) => !a.decodable).length;
    const bits = [cur && !cur.copy ? `${upper(cur.codec)} audio converted for ${dv.label.split(" · ")[0]}` : "", skipped ? `${skipped} unsupported audio track${skipped > 1 ? "s" : ""} hidden` : ""].filter(Boolean);
    return { stage: "remux", session, src: session.src, note: bits.join(" · ") };
  }

  session.destroy();
  return { stage: "hls", note: `${aud.map((a) => upper(a.codec)).join(" / ")} audio can't play on ${dv.label.split(" · ")[0]}, so TorBox converts it` };
}
