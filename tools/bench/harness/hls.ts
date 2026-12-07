import { HlsWarmer } from "../../../web/src/lib/hlsWarm";
const v = document.querySelector("video")!;
const out = document.querySelector("pre")!;
const r: Record<string, unknown> = {engine: "iphone-native-hls", seeks: []};
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
async function wait(check: () => boolean) { const t = performance.now(); while (!check()) { if (performance.now() - t > 60000) throw new Error("60 s playback timeout"); if (v.error) throw new Error("Media error " + v.error.code); await sleep(100); } }
try {
 const configs = await (await fetch("/live-config.json")).json();
 let frames = 0; const frame = () => {frames++; v.requestVideoFrameCallback(frame);}; v.requestVideoFrameCallback(frame);
 const warmer = new HlsWarmer(configs[4].src);
 v.muted = true; v.src = configs[4].src;
 const t = performance.now(); void v.play(); await wait(() => frames > 0); r.firstFrameMs = Math.round(performance.now() - t);
 for (const at of [600, 60]) { const t = performance.now(); const f = frames; await warmer.warm(at); v.currentTime = at; await sleep(1000); if (!v.seeking && v.currentTime < at - 10) v.currentTime = at; await wait(() => frames > f + 1 && !v.seeking && Math.abs(v.currentTime - at) < 10); (r.seeks as unknown[]).push({at, ms: Math.round(performance.now() - t)}); await sleep(3000); }
 r.duration = v.duration; r.time = v.currentTime;
} catch (e) {r.error = String(e); r.state = {time: v.currentTime, duration: v.duration, paused: v.paused, seeking: v.seeking, ready: v.readyState, seekable: Array.from({length: v.seekable.length}, (_, i) => [v.seekable.start(i), v.seekable.end(i)]), buffered: Array.from({length: v.buffered.length}, (_, i) => [v.buffered.start(i), v.buffered.end(i)])};}
finally { const safe = JSON.stringify(r, null, 1).replace(/\/api\/(?:pmedia|media|hls)\/[^\s"\\]+/g, "/api/media/[redacted]"); out.textContent = safe; await fetch("/result", {method: "POST", headers: {"content-type":"application/json"}, body: safe}); v.pause(); }
