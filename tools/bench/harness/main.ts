import { RemuxSession } from "../../../web/src/lib/remux";
import { device } from "../../../web/src/lib/device";
const CLIPS = ["h264_ac3_51.mkv", "hevc10_hdr10_eac3_51.mp4", "h264_dts_51.mkv", "hevc10_truehd_71.mkv"];
const v = document.getElementById("v") as HTMLVideoElement;
const out = document.getElementById("out")!;
const st = document.getElementById("st")!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mem = () => ((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6;
async function run(clip: string) {
  const r: Record<string, unknown> = { clip };
  const t0 = performance.now();
  let s: RemuxSession;
  try {
    s = await RemuxSession.open(location.origin + "/media/" + clip, 0, "en");
  } catch (e) { return { ...r, error: "open: " + (e as Error).message }; }
  r.openMs = Math.round(performance.now() - t0);
  r.container = s.container; r.video = s.videoCodecString;
  r.audio = s.audios.map((a) => ({ codec: a.codec, copy: a.copy, out: a.out, ch: a.channels, outCh: a.outChannels }));
  r.hidden = s.allAudio.filter((a) => !a.decodable).map((a) => a.codec);
  let err: unknown = null; s.onError = (e) => (err = e);
  let first = 0;
  v.requestVideoFrameCallback?.(() => (first = performance.now()));
  v.src = s.url; s.bind(v); v.muted = false; v.volume = 0.01;
  await v.play().catch(() => { v.muted = true; return v.play().catch(() => undefined); });
  for (let i = 0; i < 60 && !first && !err; i++) await sleep(100);
  r.firstFrameMs = first ? Math.round(first - t0) : null;
  await sleep(2500);
  const t1 = performance.now();
  v.currentTime = 6.5;
  await new Promise<void>((res) => { const done = () => res(); v.addEventListener("playing", done, { once: true }); v.addEventListener("seeked", () => setTimeout(done, 50), { once: true }); setTimeout(done, 5000); });
  r.seekMs = Math.round(performance.now() - t1);
  await sleep(1200);
  const q = v.getVideoPlaybackQuality?.();
  r.dropped = q?.droppedVideoFrames; r.total = q?.totalVideoFrames;
  r.audioDecodedBytes = (v as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount ?? null;
  r.size = v.videoWidth + "x" + v.videoHeight; r.t = +v.currentTime.toFixed(1); r.heapMB = +mem().toFixed(1);
  if (err) r.error = String((err as Error)?.message ?? err);
  if (v.error) r.mediaError = v.error.code + " " + (v.error.message || "");
  v.pause(); s.destroy(); v.removeAttribute("src"); v.load();
  return r;
}
(async () => {
  const d = device();
  const res = { engine: new URLSearchParams(location.search).get("engine") || "unknown", device: { label: d.label, kind: d.kind, webkit: d.webkit, hevc10: d.hevc10, dv: d.dolbyVision, av1: d.av1, audio: d.audio }, rows: [] as unknown[] };
  for (const c of CLIPS) { st.textContent = "Remuxing " + c; const r = await run(c); res.rows.push(r); out.textContent = JSON.stringify(res, null, 1); }
  await sleep(1500); (res.device as Record<string, unknown>).hw = d.hw;
  await fetch("/result", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...res, engine: "remux-" + res.engine }) });
  st.textContent = "Done";
})();
