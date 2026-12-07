/**
 * Channel folding for audio converted in the browser (remux.ts).
 *
 * mediabunny's built-in remix only has proper rules for 1, 2, 4 and 6 channels. Anything else falls back to a
 * "discrete" mapping that keeps the first N channels and drops the rest. For 7.1 (TrueHD/Atmos, DTS-HD MA) going to
 * stereo that keeps front left/right only and drops the centre: dialogue disappears. These folds keep every channel
 * (ITU-R BS.775 style coefficients, normalised so nothing clips).
 *
 * Input channel order is FFmpeg's (which the WASM TrueHD/DTS/AC-3 decoders use):
 *   3.0  FL FR FC
 *   5.0  FL FR FC SL SR
 *   6.1  FL FR FC LFE BC SL SR
 *   7.1  FL FR FC LFE BL BR SL SR
 * Output is 5.1 (FL FR FC LFE SL SR) or stereo (FL FR).
 */

const K = Math.SQRT1_2; // -3 dB

type Role = "L" | "R" | "C" | "LFE" | "SL" | "SR" | "BL" | "BR" | "BC";
const LAYOUTS: Record<number, Role[]> = {
  3: ["L", "R", "C"],
  5: ["L", "R", "C", "SL", "SR"],
  7: ["L", "R", "C", "LFE", "BC", "SL", "SR"],
  8: ["L", "R", "C", "LFE", "BL", "BR", "SL", "SR"],
};

/** Source layouts mediabunny would remix wrongly, so we fold them ourselves. */
export const needsFold = (channels: number) => channels in LAYOUTS;

/**
 * Fold planar float channels (one Float32Array per input channel) to `target` channels (2 or 6).
 * Returns one Float32Array per output channel.
 */
export function foldPlanar(input: Float32Array[], target: 2 | 6): Float32Array[] {
  const layout = LAYOUTS[input.length];
  if (!layout) throw new Error(`No fold for ${input.length} channels`);
  const n = input[0]?.length ?? 0;
  const zero = new Float32Array(n);
  const ch = (r: Role) => {
    const i = layout.indexOf(r);
    return i >= 0 ? input[i] : zero;
  };
  const L = ch("L"), R = ch("R"), C = ch("C"), LFE = ch("LFE");
  const SL = ch("SL"), SR = ch("SR"), BL = ch("BL"), BR = ch("BR"), BC = ch("BC");
  const hasBack = layout.includes("BL");
  // 5.1 surrounds: sides plus backs (7.1), or sides plus the single back centre (6.1).
  const sl = new Float32Array(n);
  const sr = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    sl[i] = hasBack ? K * (SL[i] + BL[i]) : SL[i] + K * BC[i];
    sr[i] = hasBack ? K * (SR[i] + BR[i]) : SR[i] + K * BC[i];
  }
  if (target === 6) return [L.slice(), R.slice(), C.slice(), LFE.slice(), sl, sr];
  // Stereo (Lo/Ro): L + k*C + k*Ls, normalised by the largest possible sum for this layout (all channels at full
  // scale), so it can never clip. LFE is left out, as is standard.
  const maxSurround = hasBack ? 2 * K : layout.includes("BC") ? 1 + K : layout.includes("SL") ? 1 : 0;
  const norm = 1 / (1 + (layout.includes("C") ? K : 0) + K * maxSurround);
  const lo = new Float32Array(n);
  const ro = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lo[i] = (L[i] + K * C[i] + K * sl[i]) * norm;
    ro[i] = (R[i] + K * C[i] + K * sr[i]) * norm;
  }
  return [lo, ro];
}

/** A mediabunny `process` hook that folds each decoded sample to `target` channels. */
export function foldProcess(mb: typeof import("mediabunny"), target: 2 | 6) {
  return (sample: import("mediabunny").AudioSample) => {
    const frames = sample.numberOfFrames;
    const planes = Array.from({ length: sample.numberOfChannels }, (_, c) => {
      const p = new Float32Array(frames);
      sample.copyTo(p, { planeIndex: c, format: "f32-planar" });
      return p;
    });
    const out = foldPlanar(planes, target);
    const data = new Float32Array(frames * target);
    out.forEach((p, c) => data.set(p, c * frames));
    const res = new mb.AudioSample({ data, format: "f32-planar", numberOfChannels: target, sampleRate: sample.sampleRate, timestamp: sample.timestamp });
    sample.close();
    return res;
  };
}
