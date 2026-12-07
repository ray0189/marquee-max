/** Estimated media seconds within the byte budget. GOPs and bitrate bursts can still overshoot. */
export function bufferTarget(bytesPerSecond: number, budget: number, squeeze = 1): number {
  if (!(bytesPerSecond > 0)) return 60;
  // A time floor of 60 (or even 20) seconds defeated the byte budget on UHD remuxes.
  return Math.max(2, Math.min(600, budget / bytesPerSecond) * squeeze);
}

/** Limit each conversion burst to remaining headroom and a quarter of the target. */
export function conversionStep(next: number, target: number, ahead: number): number {
  return Math.max(0.25, Math.min(next, target / 4, target - ahead));
}
