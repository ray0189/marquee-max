import { describe, expect, it } from "vitest";
import { bufferTarget, conversionStep } from "../bufferPolicy";

describe("UHD buffering memory regression", () => {
  const budget = 80 * 1024 * 1024;
  it("keeps 50–200 Mb/s files within the estimated mobile budget", () => {
    for (const mbps of [50, 100, 150, 200]) {
      const rate = mbps * 1e6 / 8;
      expect(bufferTarget(rate, budget) * rate).toBeLessThanOrEqual(budget);
      expect(bufferTarget(rate, budget, 0.5)).toBeLessThan(bufferTarget(rate, budget));
    }
  });
  it("does not append a twenty-second UHD burst over a nearly full buffer", () => {
    const target = bufferTarget(100e6 / 8, budget);
    expect(conversionStep(20, target, target - 0.5)).toBe(0.5);
    expect(conversionStep(20, target, 0)).toBeLessThanOrEqual(target / 4);
  });
  it("bounds low bitrate prefetch and starts cautiously before a rate is known", () => {
    expect(bufferTarget(1000, budget)).toBe(600);
    expect(bufferTarget(0, budget)).toBe(60);
    expect(conversionStep(2, 60, 0)).toBe(2);
  });
});
