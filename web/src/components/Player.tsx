import { isHLSProvider, LocalMediaStorage, MediaPlayer, MediaProvider, Track, type MediaPlayerInstance, type PlayerSrc } from "@vidstack/react";
import "@vidstack/react/player/styles/default/theme.css";
import { AlertTriangle, ArrowLeft, Loader2, SkipForward, VolumeX, X, Zap } from "lucide-react";
import type { AudioTrack as VAudioTrack } from "@vidstack/react";
import { useCallback, useEffect, useRef, useState, type VideoHTMLAttributes } from "react";
import { api, ApiError, img, post, sessionHeaders, withSession } from "../api";
import { isWebKit, playPath } from "../lib/compat";
import { device, isManagedMse, lowMemory, probeHardware } from "../lib/device";
import { epLabel, fmtSize } from "../lib/format";
import { boostOn, boostState, disposeBoost, wakeBoost } from "../lib/boost";
import { HlsWarmer } from "../lib/hlsWarm";
import { classify, NET_RETRIES, nextStep, retryDelayMs, SourceUnreachable, type FailureKind } from "../lib/failure";
import { planFile, type Plan, type Stage } from "../lib/plan";
import { prefs, setPrefs } from "../lib/prefs";
import { currentMbps, hlsTuning } from "../lib/speed";
import { preloadLoader } from "../lib/preload";
import { fetchStart, joinRunning, takePrepared, usedPrepared, wantedHeight } from "../lib/prepare";
import { afterHlsFailure, afterHlsStartError, canTranscode, hlsRetriesFor, BUSY_RETRIES, hlsStartLimitMs, retryPiece, startRoute, type StartRoute } from "../lib/route";
import { audioScore, RemuxSession, remuxSupported, warmRemux } from "../lib/remux";
import { PlayerControls, type AudioOption } from "./PlayerControls";
import type { AudioTrack, MediaType, PlayResult, Release, SubtitleTrack } from "../types";

interface Props {
  type: MediaType;
  id: number;
  season: number | null;
  episode: number | null;
  hash: string;
  release: Release | null;
  waitForRelease: boolean;
  title: string;
  poster: string | null;
  backdrop: string | null;
  resume: number;
  /** Expected length in minutes (films only): a file far off this is probably a different film. */
  runtime: number | null;
  next: { season: number; episode: number } | null;
  onNext: () => void;
  /** Called once, about two minutes before the end. */
  onNearEnd?: () => void;
  onFail: (message: string) => void;
  onBack: () => void;
  actions?: React.ReactNode;
}

const prefLang = () => prefs().audioLang;
const fmtRuntime = (min: number) => (min >= 60 ? `${Math.floor(min / 60)}h ${Math.round(min % 60)}m` : `${Math.round(min)}m`);
const lang2 = (v?: string) => (v || "").toLowerCase().slice(0, 2);
const audioLabel = (a: AudioTrack, i: number) => a.title || a.name || (a.language ? a.language.toUpperCase() : `Track ${i + 1}`);

/**
 * A type no browser claims to play. The player library first draws a plain <source> tag, and Chrome (which now plays HLS
 * by itself) would start loading the film's opening from it, next to hls.js. The .m3u8 address still selects hls.js.
 */
const HLS_JS_ONLY = "application/x-hls-js";

/** Volume, speed and captions are remembered here. The position is not: the server knows it, for every device. */
class PlayerStorage extends LocalMediaStorage {
  constructor() {
    super();
    this.playerId = "marquee-player";
  }
  async getTime() {
    return null;
  }
  async setTime() {}
}
const storage = new PlayerStorage();

export function Player(p: Props) {
  const player = useRef<MediaPlayerInstance>(null);
  const directRef = useRef<PlayResult | null>(null); // the plain file URL, for casting while the browser remuxes
  const [ready, setReady] = useState<PlayResult | null>(null);
  const [status, setStatus] = useState("Finding the fastest route…");
  const [error, setError] = useState<string | null>(null);
  const [subs, setSubs] = useState<SubtitleTrack[]>([]);
  const warmer = useRef<HlsWarmer | null>(null);
  // The browser refused to start with sound (the tap on Play was too long ago by the time the video was ready):
  // play muted instead of sitting paused, and offer one tap for sound.
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [subShift, setSubShift] = useState(0); // seconds; positive shows subtitles later
  const [subPick, setSubPick] = useState<string | null>(null); // label of the chosen track, kept across shifts
  const [audio, setAudio] = useState<number | null>(null);
  const [showNext, setShowNext] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [native, setNative] = useState<{ label: string; lang: string; selected: boolean }[]>([]);
  const [waited, setWaited] = useState(0);
  const [mismatch, setMismatch] = useState<string | null>(null);
  const autoLang = useRef(false);
  const remux = useRef<RemuxSession | null>(null);
  const [remuxAudios, setRemuxAudios] = useState<{ label: string; lang: string; copy: boolean }[]>([]);
  const dev = device();
  const dropRemux = () => {
    remux.current?.destroy();
    remux.current = null;
    setRemuxAudios([]);
  };

  useEffect(() => {
    warmRemux();
    void probeHardware();
  }, []);
  // The <video> actually playing (from the provider, never a document-wide lookup that can find a stale one).
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const readyRef = useRef<PlayResult | null>(null);
  readyRef.current = ready;
  const falling = useRef(false); // a fallback is in progress: later triggers for the same failure are ignored
  const hlsRetries = useRef(0);
  const route = useRef<StartRoute | null>(null); // how this play started (lib/route.ts)
  const hlsFellBack = useRef(false); // already moved from TorBox HLS to the file once: never again
  const t0 = useRef(Date.now());
  const [startMs, setStartMs] = useState<number | null>(null);
  const resumeAt = useRef(p.resume);
  // Last position actually reached while playing. On a switch (direct -> remux -> TorBox transcode) the failing
  // element's currentTime can read ~0 (a session that had only just started, or one that reset itself), which
  // made the transcode start from the beginning; this one only moves on real progress.
  const lastPos = useRef(0);
  const jumpRetried = useRef(false);
  const progressed = useRef(false); // this element has really played (not just loaded)
  const audioChecked = useRef(false);
  const stallTimer = useRef<number>();
  const stallStart = useRef(0);
  const stallInfo = useRef<{ ahead: number; ready: number; net: number } | null>(null);
  const nudges = useRef(0);
  const startedAtPos = useRef(0);
  // Before the first picture there is no "now" but the place this start was aiming for.
  const placeNow = () => (startedFor.current !== null && !playing.current && resumeAt.current > 5 ? resumeAt.current : 0) || (lastPos.current > 1 ? lastPos.current : 0) || player.current?.currentTime || resumeAt.current;
  const resumed = useRef(false);
  const playing = useRef(false); // has this source produced a frame yet?
  const tried = useRef<Set<Stage>>(new Set());
  const directRes = useRef<PlayResult | null>(null);
  const netRetries = useRef(0); // network retries for this file (reset once it plays again)
  const startedFor = useRef<string | null>(null);
  const pieceTries = useRef(0); // how often a piece that fails is asked for again (429 aside)
  const busyAt = useRef(0); // when TorBox last said it was busy (429)
  const nearEnd = useRef<string | null>(null); // the play whose "nearly over" was already reported

  const playReq = useCallback(
    (mode: "direct" | "hls" | "auto", audioIndex?: number | null, again = false) =>
      post<PlayResult>("/api/play", { media_type: p.type, tmdb_id: p.id, hash: p.hash, season: p.season, episode: p.episode, mode, audio_index: audioIndex ?? undefined, max_height: again ? 1080 : wantedHeight(), fresh: again || undefined, start: Math.floor(resumeAt.current) }),
    [p.type, p.id, p.hash, p.season, p.episode],
  );

  /** The first picture is there. */
  const started = () => {
    if (playing.current) return;
    playing.current = true;
    setStartMs(Date.now() - t0.current);
    console.info("[marquee] started", readyRef.current?.mode, `${Date.now() - t0.current}ms`);
    // Before the first picture a piece that won't load means a bad stream: move on quickly. From here on it means a
    // shaky connection: be patient.
    pieceTries.current = 6;
  };

  /** HLS is only requested from TorBox or a provider that says it can transcode; others get a clear message. */
  const noTranscode = (d: PlayResult | null) =>
    new ApiError(409, "NO_TRANSCODE", `This file can't play in this browser, and ${d?.provider ?? "this provider"} can't convert it. Try another source or an installed player.`);

  const fail = useCallback(
    (e: unknown) => {
      const msg = e instanceof ApiError ? e.message
        : e instanceof SourceUnreachable ? "The connection to this file is too slow or keeps dropping. Check your connection and press play again."
        : "Playback failed. Try another source.";
      setError(msg);
      p.onFail(msg);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p.onFail],
  );

  /** Turn a plan into something the player can load. */
  const realise = useCallback(
    async (direct: PlayResult, plan: Plan, isCancelled: () => boolean): Promise<PlayResult | null> => {
      directRef.current = direct;
      if (plan.stage === "direct") {
        tried.current.add("direct");
        return { ...direct, mode: "direct", url: plan.src ?? direct.url, note: plan.note };
      }
      if (plan.stage === "remux" && plan.session) {
        const session = plan.session;
        if (isCancelled()) {
          session.destroy();
          return null;
        }
        tried.current.add("remux");
        session.onError = (e) => void fallbackRef.current("remux", (e as Error)?.message || String(e), classify(e));
        remux.current = session;
        setRemuxAudios(session.audios.map((a) => ({ label: a.label, lang: a.lang, copy: a.copy })));
        setAudio(session.audioIndex);
        resumed.current = false; // bootstrap first, then seek once the native decoder is ready
        return { ...direct, mode: "remux", url: session.url, mime: "video/mp4", note: plan.note };
      }
      if (!canTranscode(direct)) throw noTranscode(direct);
      tried.current.add("hls");
      setStatus("Preparing a stream your device can play…");
      return { ...(await playReq("hls")), note: plan.note };
    },
    [playReq],
  );

  // Pick the method for THIS device, ask the server for a link, hand it to the player.
  useEffect(() => {
    if (p.waitForRelease) return;
    const key = `${p.type}:${p.id}:${p.season}:${p.episode}:${p.hash}`;
    if (startedFor.current === key) return;
    if (startedFor.current !== null) resumeAt.current = placeNow(); // switching source mid-film
    startedFor.current = key;
    t0.current = Date.now();
    setStartMs(null);

    let cancelled = false;
    let settled = false; // this run handed the player a source (or failed)
    setReady(null);
    setError(null);
    setShowNext(false);
    setMismatch(null);
    resumed.current = false;
    playing.current = false;
    lastPos.current = 0;
    jumpRetried.current = false;
    progressed.current = false;
    audioChecked.current = false;
    tried.current = new Set();
    netRetries.current = 0;
    hlsRetries.current = 0;
    route.current = null;
    hlsFellBack.current = false;
    falling.current = false;
    directRes.current = null;
    autoLang.current = false;
    setNative([]);
    setAudio(null);
    (async () => {
      try {
        dropRemux();
        let res: PlayResult | null;
        setStatus("Preparing the stream…");
        const target = { type: p.type, id: p.id, season: p.season, episode: p.episode };
        const made = await takePrepared(target, p.hash);
        const first = made ?? (await joinRunning(`${p.type}:${p.id}:${p.season}:${p.episode}:${p.hash}`, () => playReq("auto")));
        if (cancelled) return;
        if (first.mode === "hls") {
          // The server keeps video off itself: TorBox's stream it is, straight from TorBox.
          route.current = "hls-only";
          tried.current.add("hls");
          if (made) usedPrepared(target, p.hash);
          else fetchStart(first, resumeAt.current);
          return void setReady(first);
        }
        if (p.release && !remuxSupported() && playPath(p.release) === "hls") {
          // Old browser that can neither play nor repackage this file: straight to the transcode.
          setStatus("Preparing a transcoded stream…");
          const direct = first;
          directRes.current = direct;
          if (!canTranscode(direct)) throw noTranscode(direct);
          tried.current.add("hls");
          res = await playReq("hls");
        } else {
          const direct = first;
          directRes.current = direct;

          // A TorBox link the server would have to relay (it carries the account key) starts on TorBox's HLS, so a
          // whole film isn't relayed through the server. If that fails, play the file instead (lib/route.ts).
          route.current = startRoute(direct);
          if (route.current === "hls-first") {
            try {
              const hls = await playReq("hls");
              if (cancelled) return;
              if (hls.url) {
                tried.current.add("hls");
                directRef.current = direct;
                setReady(hls);
                return;
              }
            } catch (e) {
              if (cancelled) return;
              if (afterHlsStartError(route.current, true) === "fail") throw e;
              console.warn("[marquee] hls start failed; playing the file", e);
            }
            hlsFellBack.current = true;
          }

          setStatus("Opening the film…");
          let plan: Plan | null = null;
          // A connection too slow to open the file retries the same file; it never switches to the transcode.
          for (let n = 0; !plan; n++) {
            try {
              // Safari can stay at HAVE_NOTHING when its first MSE fragment starts mid-film.
              // Bootstrap at zero; onCanPlay applies the saved seek after decoder initialization.
              plan = await planFile(direct, 0, prefLang());
            } catch (e) {
              if (!(e instanceof SourceUnreachable) || n >= NET_RETRIES || cancelled) throw e;
              setStatus(`Connection trouble. Trying again (${n + 1} of ${NET_RETRIES})…`);
              await new Promise((r) => setTimeout(r, retryDelayMs(n + 1)));
              if (cancelled) return;
            }
          }
          if (cancelled) {
            plan.session?.destroy();
            return;
          }
          res = await realise(direct, plan, () => cancelled);
        }
        if (res && !cancelled) setReady(res);
      } catch (e) {
        if (!cancelled) fail(e);
      } finally {
        settled = !cancelled;
      }
    })();
    return () => {
      cancelled = true;
      // Cancelled before it finished (the source list updated mid-start, or React re-ran the effect): let the next
      // run start again instead of returning early on "already started", which left "Preparing the stream…" up.
      if (!settled && startedFor.current === key) startedFor.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.type, p.id, p.season, p.episode, p.hash, p.waitForRelease, p.release, playReq, fail, realise]);
  useEffect(
    () => () => {
      dropRemux();
      window.clearTimeout(stallTimer.current);
      disposeBoost(videoRef.current);
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Elapsed seconds while preparing, so a slow transcode doesn't look like a hang.
  useEffect(() => {
    if (ready || error) return setWaited(0);
    const t0 = Date.now();
    const t = setInterval(() => setWaited(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(t);
  }, [ready, error]);

  // Something didn't work. An incompatible file steps down one rung (direct -> browser remux -> TorBox transcode);
  // a slow or dropped connection retries the same file and never transcodes (lib/failure.ts, ADR 002).
  // The position is kept either way.
  const fallback = useCallback(
    async (from: Stage, reason = "", kind: FailureKind = "media", internal = false) => {
      if (from === "hls") return;
      // onError, the remux session and the watchdog can all report the same failure within milliseconds; only the
      // first one acts, and only for the source that is actually loaded (not one already replaced).
      if (!internal && (falling.current || readyRef.current?.mode !== from)) return;
      console.warn("[marquee] playback stopped", { from, kind, reason });
      falling.current = true;
      try {
        await fallbackStep(from, reason, kind);
      } finally {
        if (!internal) falling.current = false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [playReq, realise, audio, fail, p],
  );
  const fallbackStep = async (from: Exclude<Stage, "hls">, reason: string, kind: FailureKind) => {
    {
      const step = nextStep(from, kind, tried.current, netRetries.current, remuxSupported() && !!directRes.current);
      tried.current.add(from);
      resumeAt.current = Math.max(placeNow(), resumeAt.current > 5 && lastPos.current < 1 ? resumeAt.current : 0);
      resumed.current = false;
      lastPos.current = 0;
      jumpRetried.current = false;
      progressed.current = false;
      audioChecked.current = false;
      dropRemux();
      setReady(null);
      try {
        const d = directRes.current;
        if (step.do === "give-up") {
          setError(step.message);
          return void p.onFail("Playback failed");
        }
        if (step.do === "retry") {
          netRetries.current += 1;
          setStatus(`Connection trouble. Trying again (${netRetries.current} of ${NET_RETRIES})…`);
          await new Promise((r) => setTimeout(r, step.delayMs));
          if (from === "direct" || !d) {
            const fresh = await playReq("direct"); // a fresh link: the old one may have expired
            directRes.current = fresh;
            return void setReady({ ...fresh, mode: "direct", note: "" });
          }
        } else if (step.do === "remux") {
          setStatus(reason === "reading every audio track" ? "Reading the file's audio tracks…" : kind === "network" ? "Slow connection. Repackaging in your browser with a bigger buffer…" : "Direct playback didn't work. Repackaging in your browser…");
        }
        if ((step.do === "remux" || step.do === "retry") && d) {
          tried.current.add("remux");
          let plan: Plan;
          try {
            plan = await planFile(d, resumeAt.current, prefLang(), { preferProxy: true, forceRemux: true });
          } catch (e) {
            if (e instanceof SourceUnreachable) return await fallbackRef.current("remux", e.message, "network", true);
            throw e;
          }
          if (plan.stage === "remux") {
            const res = await realise(d, plan, () => false);
            if (res) return void setReady(res);
          }
          plan.session?.destroy();
          if (plan.stage !== "hls") return await fallbackRef.current("remux", "couldn't repackage this file", "media", true);
          // the file itself can't be repackaged here: fall through to the transcode
        }
        if (!tried.current.has("hls")) {
          if (d && !canTranscode(d)) throw noTranscode(d);
          tried.current.add("hls");
          setStatus("This file can't play on this device. Switching to a transcoded stream…");
          const res = await playReq("hls", audio);
          return void setReady({ ...res, note: `${from === "remux" ? "Browser remux" : "Direct play"} can't play this file${reason ? ` (${reason.slice(0, 120)})` : ""}, so TorBox converts it` });
        }
        setError("This file won't play on this device, even transcoded. Try another source.");
        p.onFail("Playback failed");
      } catch (e) {
        fail(e);
      }
    }
  };
  const fallbackRef = useRef<(s: Stage, reason?: string, kind?: FailureKind, internal?: boolean) => Promise<void>>(async () => undefined);
  fallbackRef.current = fallback;

  // TorBox HLS hiccups (a dropped segment, a decoder reset, a stream that never starts): reload the same stream
  // at the same second, twice at most. This is already the transcode; nothing here ever *starts* a transcode.
  const recoverHls = useCallback(
    async (why: string) => {
      if (route.current === "hls-only" && !navigator.onLine) {
        // No connection at all: no source would do better. Wait for it, then go on with this one.
        setStatus("You're offline. The film goes on when the connection is back…");
        resumeAt.current = placeNow();
        setReady(null);
        await new Promise((r) => window.addEventListener("online", r, { once: true }));
        hlsRetries.current = 0;
      }
      const next = afterHlsFailure({ retries: hlsRetries.current, route: route.current, hasDirect: !!directRes.current, fellBack: hlsFellBack.current });
      if (next === "file") {
        // TorBox's stream keeps failing: play the file from the same second, in the same language (prefs.audioLang
        // follows the viewer's audio choice). Once only: a failure after this never returns to HLS.
        hlsFellBack.current = true;
        console.warn("[marquee] hls failed; playing the file", why);
        resumeAt.current = placeNow();
        resumed.current = false;
        playing.current = false;
        setReady(null);
        setStatus("The stream stopped. Playing the file instead…");
        try {
          const d = await playReq("direct"); // fresh: the first link may have expired
          directRes.current = d;
          const plan = await planFile(d, 0, prefLang());
          const res = await realise(d, plan, () => false);
          if (res) setReady(res);
        } catch (e) {
          fail(e);
        }
        return;
      }
      if (next === "give-up") {
        const msg = `The stream stopped working${why ? ` (${why})` : ""}.`;
        setError(msg);
        return void p.onFail(msg);
      }
      hlsRetries.current += 1;
      console.warn("[marquee] hls recovery", hlsRetries.current, why);
      resumeAt.current = placeNow();
      resumed.current = false;
      playing.current = false;
      setReady(null);
      setStatus(`Reconnecting to the stream (${hlsRetries.current} of ${hlsRetriesFor(route.current)})…`);
      try {
        const only = route.current === "hls-only";
        await new Promise((r) => setTimeout(r, only ? 300 : 1500 * hlsRetries.current));
        setReady(await playReq("hls", audio, only)); // hls-only: a new, lighter stream; the old one just failed
      } catch (e) {
        fail(e);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [playReq, audio, fail, realise, p.onFail],
  );
  useEffect(() => {
    if (ready?.mode !== "hls") return;
    // TorBox can take a while to produce the first segments of a 4K transcode (lib/route.ts has the limits).
    let left = hlsStartLimitMs(route.current) / 1000;
    const t = window.setInterval(() => {
      if (playing.current) return window.clearInterval(t);
      // Paused before the first picture (a phone that wants a tap to start): nothing is wrong, don't count it.
      if (player.current?.state.paused && player.current.state.canPlay) return;
      if (Date.now() - busyAt.current < 2500) return; // waiting for its turn, not broken
      if (--left <= 0) {
        window.clearInterval(t);
        void recoverHls("it didn't start");
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [ready, recoverHls]);

  // Never started? Don't leave the viewer staring at a spinner. A remux that keeps receiving data is slow, not
  // stuck (a 4K file over a modest link), so it gets more time as long as bytes keep arriving.
  useEffect(() => {
    if (!ready || ready.mode === "hls") return;
    const mode = ready.mode as Stage;
    let last = -1;
    let stalls = 0;
    const t = setInterval(() => {
      if (playing.current) return clearInterval(t);
      const got = remux.current?.appended ?? 0;
      stalls = mode === "remux" && got > last ? 0 : stalls + 1;
      last = got;
      if (stalls >= 3) {
        clearInterval(t);
        void fallbackRef.current(mode, "no data arrived for 15 s", "network");
      }
    }, 5000);
    return () => clearInterval(t);
  }, [ready]);

  // Audio switching. Browser remux: instant, in place. HLS: the manifest carries every language where TorBox
  // makes one, otherwise a new stream is built while the current one KEEPS PLAYING, then swapped at the same second.
  const rememberLang = (lang?: string) => {
    if (lang) setPrefs({ audioLang: lang2(lang) });
  };
  const changeAudio = async (index: number) => {
    const pl = player.current;
    const meta = (ready?.audios ?? []).find((a, i) => (a.index ?? i) === index);
    rememberLang(meta?.language);
    if (remux.current) {
      const rs = remux.current;
      rememberLang(rs.audios[index]?.lang);
      setAudio(index);
      setSwitching("Switching audio…");
      try {
        await rs.switchAudio(index);
      } finally {
        setSwitching(null);
      }
      return;
    }
    if (native.length > 1 && pl?.audioTracks[index]) {
      pl.audioTracks[index].selected = true; // instant
      return;
    }
    const at = pl?.currentTime || resumeAt.current;
    const was = audio;
    setAudio(index);
    setSwitching("Switching audio. TorBox is preparing it, the film keeps playing meanwhile…");
    try {
      const res = await playReq("hls", index);
      resumeAt.current = Math.max(0, (player.current?.currentTime ?? at) - 1);
      resumed.current = false;
      tried.current.add("hls");
      setReady(res);
    } catch (e) {
      setAudio(was);
      setToast(e instanceof ApiError ? e.message : "Couldn't switch audio.");
      setTimeout(() => setToast(null), 5000);
    } finally {
      setSwitching(null);
    }
  };

  // Use the viewer's usual language automatically (once per source) when it exists and isn't already selected.
  const applyPreferredAudio = (tracks: { lang: string; selected: boolean }[]) => {
    if (autoLang.current || tracks.length < 2) return;
    autoLang.current = true;
    const want = prefLang();
    const cur = tracks.findIndex((t) => t.selected);
    const i = tracks.findIndex((t) => lang2(t.lang) === want);
    if (i >= 0 && i !== cur && player.current?.audioTracks[i]) player.current.audioTracks[i].selected = true;
  };

  // Transcoded streams: warm TorBox up at the scrub position before the seek happens (see hlsWarm.ts)
  const hlsUrl = ready?.mode === "hls" ? ready.url : null;
  useEffect(() => {
    warmer.current = hlsUrl ? new HlsWarmer(hlsUrl) : null;
    return () => warmer.current?.dispose();
  }, [hlsUrl]);

  // External subtitles, ranked for the file actually playing (same release group/source/cut stay in sync)
  const fileName = ready?.file?.name ?? "";
  useEffect(() => {
    setSubs([]);
    setSubShift(0);
    const qs = new URLSearchParams(p.type === "tv" ? { season: String(p.season), episode: String(p.episode) } : {});
    if (fileName) qs.set("file", fileName);
    api<SubtitleTrack[]>(`/api/subtitles/${p.type}/${p.id}?${qs}`)
      .then((list) => {
        setSubs(list);
        // Turn on the language the viewer had on last time (the best-matched track comes first).
        const want = prefs().subLang;
        const hit = want ? list.find((t) => lang2(t.lang) === want) : undefined;
        if (hit) setSubPick((cur) => cur ?? hit.label);
      })
      .catch(() => undefined);
  }, [p.type, p.id, p.season, p.episode, fileName]);

  // Save position every 15s, when hidden, and on exit.
  const save = useCallback(() => {
    const pl = player.current;
    if (!pl || !playing.current) return;
    const duration = pl.duration;
    if (!isFinite(duration) || duration <= 0) return;
    void fetch("/api/history", {
      method: "PUT",
      keepalive: true,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...sessionHeaders() },
      body: JSON.stringify({ media_type: p.type, tmdb_id: p.id, season: p.season, episode: p.episode, position: pl.currentTime, duration, title: p.title, poster: p.poster, backdrop: p.backdrop }),
    });
  }, [p.type, p.id, p.season, p.episode, p.title, p.poster, p.backdrop]);

  useEffect(() => {
    const t = setInterval(save, 15000);
    const onHide = () => document.visibilityState === "hidden" && save();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", save);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [save]);

  const bg = img(p.backdrop, "w780");
  const audios = ready?.audios ?? [];
  // One audio list for the panel, whichever method is playing.
  const nativeSel = native.findIndex((n) => n.selected);
  const audioOptions: AudioOption[] = !ready
    ? []
    : ready.mode === "remux"
    ? remuxAudios
        .map((a, i) => ({ value: i, label: a.label, selected: (audio ?? 0) === i, score: audioScore(a, prefLang()) }))
        .sort((x, y) => y.score - x.score || x.value - y.value) // the viewer's language first, file order otherwise
    : native.length > 1
    ? native.map((n, i) => ({ value: i, label: n.label || (n.lang ? n.lang.toUpperCase() : `Track ${i + 1}`), selected: (nativeSel < 0 ? 0 : nativeSel) === i }))
    : ready.mode === "hls"
    ? audios.map((a, i) => ({ value: a.index ?? i, label: audioLabel(a, i), selected: (audio ?? audios[0]?.index ?? 0) === (a.index ?? i) }))
    : [];
  const methodLabel = ready ? (ready.mode === "direct" ? "Direct play" : ready.mode === "remux" ? "Browser remux" : "Transcoded by TorBox") : "";

  return (
    <div className="h-full w-full">
      <div className="player relative h-full w-full overflow-hidden bg-black">
        {ready && !error && (
          <MediaPlayer
            ref={player}
            key={p.hash + ":" + ready.mode + ":" + ready.url.slice(-24)}
            storage={storage}
            // Where to start: the player applies this once the film can play, and without it re-applied 0:00 over
            // our resume jump, so every resumed film showed its opening seconds first.
            currentTime={ready.mode !== "remux" && resumeAt.current > 5 ? resumeAt.current : 0}
            poster={bg}
            keyTarget="document"
            className="h-full w-full"
            title={p.title}
            src={{ src: ready.url, type: ready.mode === "hls" && !isWebKit() ? HLS_JS_ONLY : ready.mime } as PlayerSrc}
            crossOrigin={ready.mode === "hls" && !isWebKit() ? "anonymous" : undefined}
            playsInline
            preload="auto" // let the browser buffer as far ahead as it allows (it held only ~10-25 s on "metadata")
            autoPlay
            onAutoPlayFail={(detail) => {
              const pl = player.current;
              if (!pl || detail.muted) return;
              pl.muted = true;
              void pl.play().then(() => setSoundBlocked(true)).catch(() => undefined);
            }}
            onWaiting={() => {
              // Stuck "loading" with video already buffered right ahead: wake a suspended audio engine (volume
              // boost) and nudge the playhead past whatever boundary the decoder is stuck on.
              window.clearTimeout(stallTimer.current);
              const vw = videoRef.current;
              if (vw && !stallStart.current) {
                stallStart.current = performance.now();
                let ahead = 0;
                for (let i = 0; i < vw.buffered.length; i++) if (vw.currentTime >= vw.buffered.start(i) - 0.1 && vw.currentTime <= vw.buffered.end(i)) ahead = vw.buffered.end(i) - vw.currentTime;
                stallInfo.current = { ahead, ready: vw.readyState, net: vw.networkState };
              }
              stallTimer.current = window.setTimeout(() => {
                const v = videoRef.current;
                if (!v || v.paused || v.seeking) return;
                let ahead = 0;
                for (let i = 0; i < v.buffered.length; i++) if (v.currentTime >= v.buffered.start(i) - 0.1 && v.currentTime <= v.buffered.end(i)) ahead = v.buffered.end(i) - v.currentTime;
                if (ahead > 3 && v.readyState < 3) {
                  nudges.current++;
                  console.warn("[marquee] stalled with", ahead.toFixed(0), "s buffered: nudging");
                  wakeBoost(v);
                  v.currentTime = v.currentTime + 0.05;
                }
              }, 3000);
            }}
            onPlaying={() => {
              window.clearTimeout(stallTimer.current);
              // Report freezes over 1.5 s (mode, buffer state, boost) so their cause can be found in the server log.
              const secs = stallStart.current ? (performance.now() - stallStart.current) / 1000 : 0;
              stallStart.current = 0;
              const v = videoRef.current;
              if (secs > 1.5 && v && stallInfo.current && progressed.current) {
                const body = JSON.stringify({
                  mode: ready.mode, secs: +secs.toFixed(1), at: +v.currentTime.toFixed(1), ahead: +stallInfo.current.ahead.toFixed(1),
                  ready: stallInfo.current.ready, net: stallInfo.current.net, boost: boostOn(v), ctx: boostState(v), nudged: nudges.current,
                  ua: device().label.slice(0, 40),
                });
                nudges.current = 0;
                void fetch("/api/diag/stall", { method: "POST", headers: { "content-type": "application/json", ...sessionHeaders() }, body, keepalive: true }).catch(() => undefined);
              }
            }}
            onVolumeChange={(detail) => {
              if (!detail.muted) setSoundBlocked(false);
            }}
            onProviderSetup={(provider) => {
              const v = (provider as { video?: unknown }).video;
              if (v instanceof HTMLVideoElement) {
                if (videoRef.current && videoRef.current !== v) disposeBoost(videoRef.current);
                videoRef.current = v;
                if (remux.current) remux.current.bind(v);
              }
            }}
            onProviderChange={(provider) => {
              if (isHLSProvider(provider)) {
                provider.library = async () => {
                  const lib = await import("hls.js");
                  // Pieces fetched before Play was pressed are used instead of downloaded again (lib/preload.ts).
                  provider.config = { ...provider.config, loader: preloadLoader(lib.default.DefaultConfig.loader) };
                  return lib;
                };
                provider.onInstance((hls) => {
                  const rule = hls.config.fragLoadPolicy.default.errorRetry;
                  if (!rule) return;
                  pieceTries.current = playing.current ? 6 : rule.maxNumRetry;
                  rule.shouldRetry = (cfg, count, _timeout, res, usual) => {
                    const busy = res?.code === 429;
                    if (busy) busyAt.current = Date.now();
                    if (cfg) {
                      cfg.backoff = busy ? "linear" : "exponential"; // linear: the same second each time
                      cfg.maxNumRetry = busy ? BUSY_RETRIES : pieceTries.current;
                    }
                    return retryPiece(res?.code, count, usual, pieceTries.current);
                  };
                });
                // Buffer two minutes ahead (up to ten when the stream is light), capped in bytes so phones stay within
                // their memory; hls.js trims to fit by itself. Safari plays HLS natively and buffers on its own.
                provider.config = { ...(resumeAt.current > 5 ? { startPosition: resumeAt.current } : {}), ...hlsTuning(currentMbps()), maxMaxBufferLength: 600, maxBufferSize: (lowMemory() ? 60 : 200) * 1000 * 1000, backBufferLength: 30, enableWorker: true, capLevelToPlayerSize: true, startFragPrefetch: true, manifestLoadingMaxRetry: 4, levelLoadingMaxRetry: 4, fragLoadingMaxRetry: route.current === "hls-only" ? 1 : 6 /* raised once it plays: started() */, nudgeMaxRetry: 8 };
              }
            }}
            onLoadedMetadata={() => {
              // Jump to the resume point as soon as the length is known, before the first frame: applying it on
              // play showed (and fetched) the opening seconds first, then jumped, costing a second or two.
              const pl = player.current;
              if (pl && ready.mode !== "remux" && !resumed.current && resumeAt.current > 5) {
                pl.currentTime = resumeAt.current;
                resumed.current = true;
              }
            }}
            onCanPlay={() => {
              if (!playing.current) {
                // Only a known, full length can say "wrong film": TorBox's transcode reports just the part
                // converted so far (or no length at all), and longer cuts (extended, director's) are fine.
                const d = player.current?.duration ?? 0;
                if (ready.mode !== "hls" && p.runtime && isFinite(d) && d > 60 && d / 60 < p.runtime * 0.7) {
                  setMismatch(`This file runs ${fmtRuntime(d / 60)}, but the film is ${fmtRuntime(p.runtime)}. It may be a different film with the same name.`);
                }
              }
              // For HLS "can play" only means the playlist arrived: it has started once there is a picture (onLoadedData).
              if (ready.mode !== "hls") started();
              const pl = player.current;
              if (pl && !resumed.current && resumeAt.current > 5) pl.currentTime = resumeAt.current;
              resumed.current = true;
            }}
            onLoadedData={() => ready.mode === "hls" && started()}
            onSeeking={(t) => {
              if (t > 1) lastPos.current = t; // a deliberate jump is where the viewer is, even before data arrives
            }}
            onTimeUpdate={({ currentTime }) => {
              const pl = player.current;
              // The clock can run on an HLS stream none of whose pieces load: that isn't progress.
              if (ready.mode === "hls" && !playing.current) {
                if (!videoRef.current?.videoWidth || videoRef.current.readyState < 2) return;
                started();
              }
              // Direct play of a file whose audio this browser can't decode plays silently with no error.
              // Chromium counts decoded audio bytes: none after a few seconds means switch to the remux, which
              // converts the audio, at the same second.
              if (ready.mode === "direct" && !audioChecked.current && progressed.current && currentTime - startedAtPos.current > 4) {
                audioChecked.current = true;
                const v = videoRef.current as (HTMLVideoElement & { webkitAudioDecodedByteCount?: number; mozHasAudio?: boolean }) | null;
                // WebKit and Chromium count decoded audio bytes; Firefox says whether it has audio at all.
                const silent = !!v && ((typeof v.webkitAudioDecodedByteCount === "number" && v.webkitAudioDecodedByteCount === 0) || v.mozHasAudio === false);
                if (v && silent && !v.muted && remuxSupported() && !tried.current.has("remux")) {
                  void fallbackRef.current("direct", "no sound from this file's audio here");
                  return;
                }
              }
              if (pl && !pl.state.seeking && !pl.state.waiting && currentTime > 0.5) {
                // A player that ignored the resume jump (Safari's own HLS can, when it comes too early) and started
                // near 0: jump again, once.
                if (resumeAt.current > 15 && !jumpRetried.current && !progressed.current && currentTime < resumeAt.current - 10) {
                  jumpRetried.current = true;
                  pl.currentTime = resumeAt.current;
                  return;
                }
                if (!progressed.current) startedAtPos.current = currentTime;
                progressed.current = true;
                netRetries.current = 0;
                if (currentTime - startedAtPos.current > 30) hlsRetries.current = 0;
                lastPos.current = currentTime;
              }
              const d = player.current?.duration ?? 0;
              if (p.next && d > 300) setShowNext(d - currentTime < 40);
              if (p.next && d > 300 && d - currentTime < 120 && nearEnd.current !== startedFor.current) {
                nearEnd.current = startedFor.current;
                p.onNearEnd?.();
              }
            }}
            onAudioTracksChange={() => {
              const list = (player.current?.audioTracks ? Array.from(player.current.audioTracks as Iterable<VAudioTrack>) : []).map((t) => ({ label: t.label, lang: t.language ?? "", selected: t.selected }));
              setNative(list);
              if (list.length > 1) {
                const sel = list.findIndex((t) => t.selected);
                if (sel >= 0) setAudio(sel);
                applyPreferredAudio(list);
              }
            }}
            onEnded={() => p.next && p.onNext()}
            onError={(detail) => {
              if (ready.mode !== "hls") return void fallback(ready.mode as Stage, detail?.message ?? "", classify(detail));
              console.error("[marquee] playback error", detail);
              void recoverHls([detail?.code, detail?.message].filter(Boolean).join(" "));
            }}
          >
            <MediaProvider mediaProps={ready.mode === "remux" && isManagedMse()
              ? ({ disableRemotePlayback: true } as VideoHTMLAttributes<HTMLVideoElement>)
              : undefined}>
              {subs.map((s) => {
                const src = withSession(subShift ? `${s.url}&shift=${subShift}` : s.url);
                // Keyed without the session token: a token refresh must not reload every track and lose the choice.
                return <Track key={`${s.id}:${subShift}`} src={src} kind="subtitles" label={s.label} lang={s.lang} default={s.label === subPick} />;
              })}
            </MediaProvider>
            <PlayerControls
              subShift={subShift}
              onSubShift={setSubShift}
              onScrubAt={hlsUrl ? (t) => void warmer.current?.warm(t) : undefined}
              onSubPick={(label) => {
                setSubPick(label);
                setPrefs({ subLang: label ? lang2(subs.find((t) => t.label === label)?.lang) || null : null });
              }}
              player={player}
              title={p.title}
              subtitle={p.type === "tv" && p.season != null && p.episode != null ? epLabel(p.season, p.episode) : undefined}
              audio={audioOptions}
              audioBusy={!!switching}
              onAudio={(v) => void changeAudio(v)}
              onScanAudio={
                ready.mode === "direct" && remuxSupported() && audioOptions.length <= 1
                  ? () => void fallbackRef.current("direct", "reading every audio track")
                  : undefined
              }
              onBack={p.onBack}
              actions={p.actions}
              cast={
                ready.mode === "hls"
                  ? { url: ready.url, mime: "application/x-mpegURL", title: p.title, poster: bg }
                  : (ready.mode === "direct" ? ready.url : directRef.current?.url)
                    ? { url: (ready.mode === "direct" ? ready.url : directRef.current!.url), mime: "video/mp4", title: p.title, poster: bg }
                    : null
              }
              notice={
                mismatch ? (
                  <div className="flex max-w-full items-center gap-3 rounded-full bg-black/55 py-1.5 pl-4 pr-1.5 text-xs text-bone-dim ring-1 ring-white/10 backdrop-blur-md animate-fade">
                    <AlertTriangle size={14} className="shrink-0 text-amber-glow" />
                    <span className="truncate">{mismatch}</span>
                    <button className="shrink-0 rounded-full bg-white px-3 py-1 font-semibold text-black hover:bg-bone-dim" onClick={() => (player.current?.pause(), p.onFail("That file looked like a different film. Pick another source."))}>
                      Switch
                    </button>
                    <button aria-label="Dismiss" className="shrink-0 rounded-full p-1 text-bone-mute hover:text-bone" onClick={() => setMismatch(null)}>
                      <X size={14} />
                    </button>
                  </div>
                ) : null
              }
              info={
                <>
                  <p>
                    <span className={`chip ${ready.mode === "hls" ? "chip-amber" : "border-moss/40 bg-moss/10 text-moss"}`}>
                      {ready.mode !== "hls" && <Zap size={10} className="mr-1 fill-current" />}
                      {methodLabel}
                    </span>
                  </p>
                  {ready.note && <p className="text-bone">{ready.note}</p>}
                  <p className="break-all">{ready.file.name}{ready.file.size > 0 && <> · {fmtSize(ready.file.size)}</>}</p>
                  {startMs !== null && <p>Started in {(startMs / 1000).toFixed(1)}s</p>}
                  <p>
                    {dev.label} · screen up to {dev.maxRes >= 2160 ? "4K" : `${dev.maxRes}p`} · {dev.hevc ? "HEVC" : "no HEVC"} · {dev.mse ? "browser remux available" : "no browser remux"} · {[dev.audio.ac3 && "AC-3", dev.audio.eac3 && "E-AC-3"].filter(Boolean).join(" + ") || "no Dolby audio"} · {dev.hdr ? "HDR display" : "SDR display"}
                  </p>
                </>
              }
              extra={
                showNext && p.next ? (
                  <div className="mb-3 flex justify-end">
                    <button onClick={p.onNext} className="btn-primary animate-rise shadow-lift">
                      <SkipForward size={16} className="fill-current" /> Next episode · E{p.next.episode}
                    </button>
                  </div>
                ) : null
              }
            />
          </MediaPlayer>
        )}

        {switching && (
          <div className="pointer-events-none absolute inset-x-0 top-4 z-30 mx-auto flex w-fit max-w-[92%] items-center gap-2.5 rounded-full border border-white/10 bg-black/70 px-4 py-2 text-xs text-bone backdrop-blur-md animate-rise">
            <Loader2 className="animate-spin" size={14} /> {switching}
          </div>
        )}
        {soundBlocked && (
          <button
            onClick={() => {
              if (player.current) player.current.muted = false;
              setSoundBlocked(false);
            }}
            className="absolute inset-x-0 top-20 z-40 mx-auto flex w-fit items-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-black shadow-lift animate-pop active:scale-95"
          >
            <VolumeX size={17} /> Tap for sound
          </button>
        )}
        {toast && <div className="absolute left-1/2 top-4 z-30 -translate-x-1/2 rounded-full border border-ember/40 bg-black/80 px-4 py-2 text-xs text-ember backdrop-blur-md">{toast}</div>}

        {(!ready || error) && (
          <div className="safe-t absolute inset-x-0 top-0 z-20 flex items-center justify-between p-[clamp(10px,2vw,22px)]">
            <button aria-label="Back" onClick={p.onBack} className="grid size-10 place-items-center rounded-full text-bone hover:bg-white/10">
              <ArrowLeft size={22} />
            </button>
            {p.actions}
          </div>
        )}
        {!ready && !error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 text-center">
            {bg && <img src={bg} alt="" className="absolute inset-0 -z-10 h-full w-full scale-110 object-cover opacity-30 blur-xl" />}
            <Loader2 className="animate-spin text-bone" size={34} />
            <p className="max-w-sm px-6 text-sm text-bone-dim">{status}</p>
            {waited >= 6 && <p className="max-w-sm px-6 text-xs text-bone-mute">{waited}s. Big 4K and HDR files take longer to prepare.</p>}
            {waited >= 16 && (
              <button className="btn-ghost !py-2 text-xs" onClick={() => p.onFail("Pick a lighter (1080p) source for a faster start.")}>
                Try a lighter source
              </button>
            )}
          </div>
        )}

        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-ink-950/90 px-6 text-center">
            <AlertTriangle className="text-ember" size={34} />
            <p className="max-w-md text-sm text-bone">{error}</p>
          </div>
        )}

      </div>

    </div>
  );
}
