import React from "react";
import { createRoot } from "react-dom/client";
import { MediaPlayer, MediaProvider } from "@vidstack/react";
import { RemuxSession } from "../../../web/src/lib/remux";
const result: Record<string, unknown> = {engine: "iphone-provider"};
const c = (await (await fetch("/live-config.json")).json())[0];
const s = await RemuxSession.open(c.src, 0, "en");
let v: HTMLVideoElement | undefined;
const out = document.querySelector("pre")!;
const report = async () => { out.textContent = JSON.stringify(result, null, 1); await fetch("/result", {method:"POST", headers:{"content-type":"application/json"},body:JSON.stringify(result)}); };
createRoot(document.querySelector("#root")!).render(<MediaPlayer src={{src:s.url,type:"video/mp4"}} autoPlay muted playsInline preload="auto" onProviderSetup={p => { v = (p as {video?: HTMLVideoElement}).video; result.setup = !!v; if(v) s.bind(v); }} onCanPlay={() => {if (!result.canPlay && v) v.currentTime = 4124; result.canPlay = true; void report();}}><MediaProvider mediaProps={{disableRemotePlayback:true} as React.VideoHTMLAttributes<HTMLVideoElement>} /></MediaPlayer>);
setTimeout(async () => {
 result.state = {time:v?.currentTime,ready:v?.readyState,paused:v?.paused,remote:v?.disableRemotePlayback,src: v?.currentSrc.startsWith("blob:"),appended:s.appended};
 result.mse = (s as unknown as {mse: MediaSource}).mse.readyState;
 await report(); v?.pause(); s.destroy();
}, 20000);
