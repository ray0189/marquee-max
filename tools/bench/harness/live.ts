import { RemuxSession } from "../../../web/src/lib/remux";
import { device, probeHardware } from "../../../web/src/lib/device";
import { playPath } from "../../../web/src/lib/compat";
import type { Release } from "../../../web/src/types";
const v = document.querySelector("video")!;
const st = document.querySelector("#st")!;
const out = document.querySelector("#out")!;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const params = new URLSearchParams(location.search);
const engine = "iphone-live-" + (params.get("case") || "0");
const result: Record<string, unknown> = { engine, seeks: [] };
async function report() {
  const safe = JSON.stringify(result, null, 1).replace(/\/api\/(?:pmedia|media|hls)\/[^\s"\\]+/g, "/api/media/[redacted]");
  out.textContent = safe;
  await fetch("/result", { method: "POST", headers: { "content-type": "application/json" }, body: safe });
}
async function waitFor(check: () => boolean, ms = 30000) {
  const start = performance.now();
  while (!check()) { if (performance.now() - start > ms) throw new Error("Timed out waiting for playback"); if (v.error) throw new Error("Media error " + v.error.code); await sleep(100); }
}
document.querySelector<HTMLButtonElement>("#go")!.onclick = async () => {
  document.querySelector<HTMLButtonElement>("#go")!.disabled = true;
  let s: RemuxSession | undefined;
  try {
    v.muted = true;
    const configs = await (await fetch("/live-config.json")).json() as {title: string; size: number; release: Release; src: string}[];
    const caseIndex = Number(params.get("case") || 0);
    const c = configs[caseIndex === 4 ? 0 : caseIndex];
    result.title = c.title; result.size = c.size; result.device = device().label;
    // Allow asynchronous MediaCapabilities probes to complete before routing AV1.
    await probeHardware();
    result.route = playPath(c.release);
    if (result.route === "hls") { result.skipped = "Requires TorBox transcode; no software video decoder added"; await report(); st.textContent = "Done (unsupported native codec)"; return; }
    st.textContent = "Opening real CDN source";
    await report();
    const start = performance.now();
    s = await RemuxSession.open(c.src, Number(params.get("start") || 0), "en");
    result.openMs = Math.round(performance.now() - start);
    result.video = s.videoCodecString;
    result.audio = s.audios; result.selectedAudio = s.audioIndex;
    const forcedAudio = caseIndex === 4 ? String(s.audios.findIndex(a => a.codec === "truehd")) : caseIndex === 1 ? String(s.audios.findIndex(a => a.codec === "dts")) : params.get("audio");
    if (forcedAudio !== null) { s.audioIndex = Number(forcedAudio); result.selectedAudio = s.audioIndex; }
    result.container = s.container;
    s.onError = e => { result.remuxError = String(e); void report(); };
    v.src = s.url; s.bind(v);
    let frames = 0;
    const frame = () => { frames++; v.requestVideoFrameCallback(frame); };
    v.requestVideoFrameCallback(frame);
    void v.play().catch(e => { result.playError = String(e); });
    await waitFor(() => frames > 0);
    result.firstFrameMs = Math.round(performance.now() - start);
    const atFirstFrame = v.currentTime;
    await sleep(15000);
    result.playedSecondsIn15s = +(v.currentTime - atFirstFrame).toFixed(2);
    result.bufferAhead = v.buffered.length ? +(v.buffered.end(v.buffered.length - 1) - v.currentTime).toFixed(2) : 0;
    result.appendedBytes = s.appended;
    result.quality = { dropped: v.getVideoPlaybackQuality?.().droppedVideoFrames, total: v.getVideoPlaybackQuality?.().totalVideoFrames };
    await report();
    for (const time of [600, 3000, 60]) {
      st.textContent = "Seeking to " + time;
      const before = frames; const t = performance.now();
      v.currentTime = time;
      await waitFor(() => frames > before + 1 && Math.abs(v.currentTime - time) < 10 && !v.seeking);
      (result.seeks as unknown[]).push({ time, ms: Math.round(performance.now() - t) }); await report(); await sleep(3000);
    }
    // Native text track rendering, independent of embedded MKV subtitle support.
    const track = v.addTextTrack("subtitles", "Benchmark", "en");
    track.addCue(new VTTCue(v.currentTime, v.currentTime + 20, "Subtitle test line")); track.mode = "showing";
    await sleep(2000); result.subtitleActive = (track.activeCues?.length || 0) > 0;
    result.finalTime = v.currentTime; result.hw = device().hw;
    st.textContent = "Done";
  } catch (e) { result.error = String(e);
    result.state = { time: v.currentTime, ready: v.readyState, paused: v.paused, buffered: Array.from({length: v.buffered.length}, (_, i) => [v.buffered.start(i), v.buffered.end(i)]) };
    if (s) result.lanes = (s as unknown as {lanes: {kind: string; rate: number; appended: number; until: number; sb: SourceBuffer}[]}).lanes.map(l => ({kind: l.kind, rate: l.rate, appended: l.appended, until: l.until, buffered: Array.from({length: l.sb.buffered.length}, (_, i) => [l.sb.buffered.start(i), l.sb.buffered.end(i)])}));
    st.textContent = "Failed"; }
  finally { await report(); v.pause(); s?.destroy(); v.removeAttribute("src"); v.load();
    const next = Number(params.get("case") || 0) + 1;
    if (params.has("all") && next <= 4) location.href = `live.html?case=${next}&all=1&auto=1`;
  }
};

if (params.has("auto")) document.querySelector<HTMLButtonElement>("#go")!.click();
