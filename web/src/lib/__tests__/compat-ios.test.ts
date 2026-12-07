import { beforeEach, describe, expect, it, vi } from "vitest";

// A mutable device profile, so the same rules can be checked as an iPhone, an iPad, desktop Chrome and Firefox.
const dev = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../device", () => ({
  device: () => dev.current,
  supports: () => false,
  lowMemory: () => dev.current.kind !== "desktop",
  isManagedMse: () => false,
  msConstructor: () => undefined,
}));
vi.mock("../remux", () => ({ remuxSupported: () => true }));

import { canDirectPlay, dvRoute, remuxLikely, playPath } from "../compat";
import type { Release } from "../../types";

const audio = { aac: true, ac3: false, eac3: false, opus: true, flac: true, mp3: true };
const PROFILES = {
  // iPhone 15 Pro, iOS 18 (any browser there is WebKit): HEVC Main10, DV, AV1 hardware, E-AC-3.
  iphone: { os: "ios", kind: "phone", browser: "chrome", webkit: true, hevc: true, hevc10: true, av1: true, av1hdr: true, dolbyVision: true, audio: { ...audio, ac3: true, eac3: true } },
  // iPad on iPadOS (reports a Mac user agent; detected as tablet by touch points).
  ipad: { os: "ios", kind: "tablet", browser: "safari", webkit: true, hevc: true, hevc10: true, av1: false, av1hdr: false, dolbyVision: true, audio: { ...audio, ac3: true, eac3: true } },
  chrome: { os: "windows", kind: "desktop", browser: "chrome", webkit: false, hevc: true, hevc10: true, av1: true, av1hdr: true, dolbyVision: false, audio },
  firefox: { os: "linux", kind: "desktop", browser: "firefox", webkit: false, hevc: false, hevc10: false, av1: true, av1hdr: true, dolbyVision: false, audio },
} as const;
const rel = (r: Partial<Release>): Release => ({ container: "mkv", codec: "hevc", audio: [], hdr: [], resolution: 2160, ...r }) as unknown as Release;

describe("Dolby Vision routing", () => {
  beforeEach(() => void (dev.current = PROFILES.chrome));

  it("plays the HDR10 base layer of hybrid DV files instead of transcoding", () => {
    expect(dvRoute(rel({ hdr: ["DV", "HDR"] }))).toBe("base-layer");
    expect(playPath(rel({ hdr: ["DV", "HDR"], audio: ["eac3"] }))).toBe("remux");
  });

  it("transcodes DV-only (profile 5) files on devices without Dolby Vision: no green/purple picture", () => {
    expect(dvRoute(rel({ hdr: ["DV"] }))).toBe("transcode");
    expect(playPath(rel({ hdr: ["DV"] }))).toBe("hls");
  });

  it("keeps full Dolby Vision on iPhone and iPad for MP4, whatever the browser", () => {
    for (const p of [PROFILES.iphone, PROFILES.ipad]) {
      dev.current = p;
      expect(dvRoute(rel({ hdr: ["DV"], container: "mp4" }))).toBe("native");
      expect(canDirectPlay(rel({ hdr: ["DV"], container: "mp4", audio: ["eac3"] })).ok).toBe(true);
    }
  });

  it("DV-only MKV on iPhone is not remuxed into wrong colours", () => {
    dev.current = PROFILES.iphone;
    expect(remuxLikely(rel({ hdr: ["DV"] }))).toBe(false);
    expect(remuxLikely(rel({ hdr: ["DV", "HDR"] }))).toBe(true);
  });
});

describe("HDR and codecs", () => {
  it("requires Main10 for HDR HEVC", () => {
    dev.current = { ...PROFILES.chrome, hevc10: false };
    expect(canDirectPlay(rel({ container: "mp4", hdr: ["HDR"] })).ok).toBe(false);
    expect(canDirectPlay(rel({ container: "mp4" })).ok).toBe(true);
  });

  it("Firefox without HEVC transcodes HEVC, but plays AV1 HDR in MKV via remux", () => {
    dev.current = PROFILES.firefox;
    expect(playPath(rel({}))).toBe("hls");
    expect(playPath(rel({ codec: "av1", hdr: ["HDR"], audio: ["opus"] }))).not.toBe("hls");
  });

  it("iPhone: MKV is never direct (WebKit has no Matroska) but remuxes; E-AC-3 MP4 plays direct", () => {
    dev.current = PROFILES.iphone;
    expect(playPath(rel({ audio: ["truehd"] }))).toBe("remux");
    expect(playPath(rel({ container: "mp4", audio: ["eac3"] }))).toBe("direct");
  });

  it("AV1 on WebKit needs MediaCapabilities to agree (canPlayType can claim it and still fail to play)", () => {
    dev.current = { ...PROFILES.iphone, hw: { av1: false } };
    expect(playPath(rel({ codec: "av1", container: "mp4", audio: ["aac"] }))).toBe("hls");
    dev.current = { ...PROFILES.iphone, hw: { av1: true } };
    expect(playPath(rel({ codec: "av1", container: "mp4", audio: ["aac"] }))).toBe("direct");
  });

  it("WebM is never direct on iOS browsers", () => {
    dev.current = PROFILES.iphone;
    expect(canDirectPlay(rel({ container: "webm", codec: "av1", audio: ["opus"] })).ok).toBe(false);
  });
});
