import { beforeEach, describe, expect, it, vi } from "vitest";

const dev = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../device", () => ({
  device: () => dev.current,
  lowMemory: () => dev.current.kind !== "desktop",
  isManagedMse: () => false,
  msConstructor: () => undefined,
}));

import { foldPlanar, needsFold } from "../downmix";
import { COPY_OK, outputChannels } from "../remux";

const tone = (n: number, v: number) => new Float32Array(n).fill(v);

describe("7.1 / odd layouts fold without losing channels", () => {
  it("only folds layouts mediabunny would drop channels from", () => {
    expect([3, 5, 7, 8].every(needsFold)).toBe(true);
    expect([1, 2, 4, 6].some(needsFold)).toBe(false);
  });

  it("7.1 -> stereo keeps the centre (dialogue) in both speakers and never clips", () => {
    // FL FR FC LFE BL BR SL SR, dialogue only in the centre
    const src = [0, 0, 1, 0, 0, 0, 0, 0].map((v) => tone(4, v));
    const [l, r] = foldPlanar(src, 2);
    expect(l[0]).toBeGreaterThan(0.25);
    expect(r[0]).toBeCloseTo(l[0]);
    const loud = [1, 1, 1, 1, 1, 1, 1, 1].map((v) => tone(4, v));
    const [ll] = foldPlanar(loud, 2);
    expect(Math.abs(ll[0])).toBeLessThanOrEqual(1.0001);
  });

  it("7.1 -> 5.1 folds back and side surrounds together and keeps LFE", () => {
    const src = [0, 0, 0, 0.5, 1, 0, 1, 0].map((v) => tone(2, v)); // LFE, BL, SL
    const out = foldPlanar(src, 6);
    expect(out).toHaveLength(6);
    expect(out[3][0]).toBe(0.5); // LFE kept
    expect(out[4][0]).toBeCloseTo(Math.SQRT2); // SL = k*(SL+BL)
    expect(out[5][0]).toBe(0);
  });
});

describe("multichannel policy", () => {
  beforeEach(() => void (dev.current = { kind: "desktop", webkit: false }));

  it("copies AC-3/E-AC-3 untouched wherever MSE accepts them (Atmos/5.1 passthrough)", () => {
    expect(COPY_OK.has("eac3") && COPY_OK.has("ac3")).toBe(true);
  });

  it("keeps up to 7.1 with FLAC on desktop", async () => {
    expect(await outputChannels(8, "flac")).toBe(8);
  });

  it("keeps 5.1 AAC on desktop only when the encoder supports it", async () => {
    vi.stubGlobal("AudioEncoder", { isConfigSupported: async () => ({ supported: true }) });
    expect(await outputChannels(8, "aac")).toBe(6);
    vi.stubGlobal("AudioEncoder", { isConfigSupported: async () => ({ supported: false }) });
    expect(await outputChannels(6, "aac")).toBe(2);
    vi.unstubAllGlobals();
  });

  it("converts to stereo on iPhone/iPad (WebKit encoder bug) and on phones (battery)", async () => {
    dev.current = { kind: "phone", webkit: true };
    expect(await outputChannels(8, "flac")).toBe(2);
    dev.current = { kind: "tablet", webkit: false };
    expect(await outputChannels(6, "aac")).toBe(2);
  });
});


describe("default audio saves conversion work", () => {
  it("prefers native passthrough only when language and commentary preference tie", async () => {
    const { remuxAudioScore } = await import("../audio");
    const original = { lang: "en", label: "TrueHD 7.1", copy: false };
    expect(remuxAudioScore({ lang: "en", label: "AC-3", copy: true }, "en")).toBeGreaterThan(remuxAudioScore(original, "en"));
    expect(remuxAudioScore({ lang: "es", label: "AC-3", copy: true }, "en")).toBeLessThan(remuxAudioScore(original, "en"));
    expect(remuxAudioScore({ lang: "en", label: "Commentary", copy: true }, "en")).toBeLessThan(remuxAudioScore(original, "en"));
  });
});
