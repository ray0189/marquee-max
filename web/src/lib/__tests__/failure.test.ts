import { describe, expect, it } from "vitest";
import { classify, NET_RETRIES, nextStep, SourceUnreachable } from "../failure";

const none = new Set<string>();

describe("classify", () => {
  it("treats connection problems as network", () => {
    expect(classify(new SourceUnreachable("x"))).toBe("network");
    expect(classify({ code: 2, message: "MEDIA_ERR_NETWORK" })).toBe("network");
    expect(classify(new TypeError("Failed to fetch"))).toBe("network");
    expect(classify(new Error("Request timed out"))).toBe("network");
    expect(classify(new Error("HTTP status 503"))).toBe("network");
    expect(classify(Object.assign(new Error("full"), { name: "QuotaExceededError" }))).toBe("network");
  });
  it("treats decode and format problems as media", () => {
    expect(classify({ code: 3, message: "PIPELINE_ERROR_DECODE" })).toBe("media");
    expect(classify({ code: 4, message: "MEDIA_ERR_SRC_NOT_SUPPORTED" })).toBe("media");
    expect(classify(new Error("Unsupported codec hev1"))).toBe("media");
  });
});

describe("nextStep: the transcode is never a response to the network", () => {
  it("retries the same file on network trouble, then gives up without transcoding", () => {
    for (const from of ["direct", "remux"] as const) {
      const tried = new Set<string>(["direct", "remux"]);
      for (let n = 0; n < NET_RETRIES; n++) expect(nextStep(from, "network", tried, n, true).do).toBe("retry");
      expect(nextStep(from, "network", tried, NET_RETRIES, true).do).toBe("give-up");
    }
  });
  it("lets direct play on a bad connection move to the remux of the same file", () => {
    expect(nextStep("direct", "network", none, 0, true)).toEqual({ do: "remux" });
    expect(nextStep("direct", "network", none, 0, false).do).toBe("retry");
  });
  it("uses the transcode only for an incompatible file", () => {
    expect(nextStep("direct", "media", none, 0, true)).toEqual({ do: "remux" });
    expect(nextStep("remux", "media", new Set(["remux"]), 0, true)).toEqual({ do: "hls" });
    expect(nextStep("remux", "media", new Set(["remux", "hls"]), 0, true).do).toBe("give-up");
  });
});
