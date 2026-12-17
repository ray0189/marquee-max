import { describe, expect, it } from "vitest";
import { afterHlsFailure, afterHlsStartError, HLS_RETRIES, startRoute } from "../route";

describe("startRoute", () => {
  it("plays the file when the direct link is safe (proxied false or absent)", () => {
    expect(startRoute({})).toBe("file");
    expect(startRoute({ proxied: false })).toBe("file");
    expect(startRoute({ provider: "torbox", proxied: false })).toBe("file");
  });
  it("starts on HLS for a TorBox link the server would have to relay", () => {
    expect(startRoute({ proxied: true })).toBe("hls-first");
    expect(startRoute({ provider: "torbox", proxied: true })).toBe("hls-first");
  });
  it("never starts on HLS for providers that can't (or needn't) transcode", () => {
    for (const provider of ["premiumize", "alldebrid", "debridlink", "offcloud", "realdebrid"]) {
      expect(startRoute({ provider, proxied: true })).toBe("file");
      expect(startRoute({ provider, proxied: false })).toBe("file");
      expect(startRoute({ provider })).toBe("file");
    }
  });
});

describe("afterHlsFailure", () => {
  const base = { route: "hls-first" as const, hasDirect: true, fellBack: false };
  it("retries HLS first", () => {
    for (let r = 0; r < HLS_RETRIES; r++) expect(afterHlsFailure({ ...base, retries: r })).toBe("retry");
  });
  it("then falls back to the file once", () => {
    expect(afterHlsFailure({ ...base, retries: HLS_RETRIES })).toBe("file");
  });
  it("does not loop: after one fallback it gives up", () => {
    expect(afterHlsFailure({ ...base, retries: HLS_RETRIES, fellBack: true })).toBe("give-up");
  });
  it("gives up when HLS was the only option (old browser, or no direct link)", () => {
    expect(afterHlsFailure({ ...base, route: "file", retries: HLS_RETRIES })).toBe("give-up");
    expect(afterHlsFailure({ ...base, route: null, retries: HLS_RETRIES })).toBe("give-up");
    expect(afterHlsFailure({ ...base, hasDirect: false, retries: HLS_RETRIES })).toBe("give-up");
  });
});

describe("afterHlsStartError", () => {
  it("falls back to the file when HLS was chosen and a direct link exists", () => {
    expect(afterHlsStartError("hls-first", true)).toBe("file");
  });
  it("reports the error otherwise", () => {
    expect(afterHlsStartError("hls-first", false)).toBe("fail");
    expect(afterHlsStartError("file", true)).toBe("fail");
  });
});

import { canTranscode } from "../route";
describe("canTranscode", () => {
  it("allows TorBox and providers that say they transcode", () => {
    expect(canTranscode({})).toBe(true);
    expect(canTranscode({ provider: "torbox" })).toBe(true);
    expect(canTranscode({ provider: "realdebrid", transcodes: true })).toBe(true);
  });
  it("refuses providers that can't, or don't say", () => {
    for (const provider of ["premiumize", "alldebrid", "debridlink", "offcloud"]) {
      expect(canTranscode({ provider, transcodes: false })).toBe(false);
      expect(canTranscode({ provider })).toBe(false);
    }
  });
});
