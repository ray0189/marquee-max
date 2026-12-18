import { describe, expect, it } from "vitest";
import { fileMbps, fit, fresh, hlsTuning, linkSqueeze, mbps, SPEED_TTL_MS } from "../speed";

const GB = 1e9;

describe("mbps and fileMbps", () => {
  it("converts bytes and time to megabits per second", () => {
    expect(mbps(1_250_000, 1000)).toBeCloseTo(10);
    expect(mbps(100, 0)).toBe(0);
  });
  it("gives a file's average bitrate", () => {
    expect(fileMbps(9 * GB, 120)).toBeCloseTo(10); // 9 GB over 2 h = 10 Mbps
    expect(fileMbps(9 * GB, 0)).toBe(0);
  });
});

describe("fit", () => {
  it("needs 30 % headroom to call a file ok", () => {
    expect(fit(9 * GB, 120, 13)).toBe("ok");
    expect(fit(9 * GB, 120, 11)).toBe("tight");
    expect(fit(9 * GB, 120, 8)).toBe("too-heavy");
  });
  it("is unknown without a speed or a running time", () => {
    expect(fit(9 * GB, 120, null)).toBe("unknown");
    expect(fit(9 * GB, null, 50)).toBe("unknown");
  });
});

describe("linkSqueeze", () => {
  const tenMbps = (10 * 1e6) / 8; // media bytes per second
  it("keeps the full buffer on a tight link and trims it with headroom", () => {
    expect(linkSqueeze(12, tenMbps)).toBe(1);
    expect(linkSqueeze(100, tenMbps)).toBe(0.6);
    const mid = linkSqueeze(30, tenMbps);
    expect(mid).toBeGreaterThan(0.6);
    expect(mid).toBeLessThan(1);
  });
  it("changes nothing when the speed or bitrate is unknown", () => {
    expect(linkSqueeze(null, tenMbps)).toBe(1);
    expect(linkSqueeze(50, 0)).toBe(1);
  });
});

describe("hlsTuning", () => {
  it("buffers more on a slow link and less on a very fast one", () => {
    expect(hlsTuning(8).maxBufferLength).toBe(180);
    expect(hlsTuning(50).maxBufferLength).toBe(120);
    expect(hlsTuning(300).maxBufferLength).toBe(60);
  });
  it("starts hls.js at the measured speed, a little under", () => {
    expect(hlsTuning(50).abrEwmaDefaultEstimate).toBe(40_000_000);
    expect(hlsTuning(null)).toEqual({ maxBufferLength: 120 });
  });
});

describe("fresh", () => {
  it("trusts a measurement for 20 minutes", () => {
    expect(fresh({ mbps: 50, at: 0 }, SPEED_TTL_MS - 1)).toBe(true);
    expect(fresh({ mbps: 50, at: 0 }, SPEED_TTL_MS + 1)).toBe(false);
    expect(fresh(null, 0)).toBe(false);
  });
});
