import { ArrowLeft, ListVideo, Settings, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { ExternalPlayer } from "../components/ExternalPlayer";
import { Player } from "../components/Player";
import { PlayerPicker } from "../components/PlayerPicker";
import { StreamList } from "../components/StreamList";
import { epLabel } from "../lib/format";
import { appFor, BROWSER, playerChoice } from "../lib/players";
import { setPrefs } from "../lib/prefs";
import { askReady, preparedHash, prepareSource } from "../lib/prepare";
import { converted, easy } from "../lib/converted";
import { rankForBrowser } from "../lib/rank";
import { nextSource } from "../lib/route";
import { warmStreams } from "../lib/warm";
import { useStreams } from "../lib/useStreams";
import type { HistoryItem, MediaType, Meta, StreamItem } from "../types";
import { useBack } from "../lib/back";
import { playPath } from "../lib/compat";

export default function Watch() {
  const { type, id } = useParams();
  const mt = (type === "tv" ? "tv" : "movie") as MediaType;
  const tid = Number(id);
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const hash = sp.get("h");
  const season = sp.get("s") != null ? Number(sp.get("s")) : null;
  const episode = sp.get("e") != null ? Number(sp.get("e")) : null;

  const [meta, setMeta] = useState<Meta | null>(null);
  const [resume, setResume] = useState<number | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [player, setPlayer] = useState(playerChoice);
  const app = appFor(player);
  const choosePlayer = (c: string) => {
    setPrefs({ player: c });
    setFailed(null);
    setPlayer(c);
  };

  const streams = useStreams(mt, tid, season, episode, mt === "movie" || (season != null && episode != null), mt === "movie" ? meta?.runtime : null);

  useEffect(() => {
    api<Meta>(`/api/meta/${mt}/${tid}`).then(setMeta).catch(() => nav("/", { replace: true }));
  }, [mt, tid, nav]);

  useEffect(() => {
    setResume(null);
    api<HistoryItem | null>(`/api/history/${mt}/${tid}`)
      .then((h) => setResume(h && (mt === "movie" || (h.season === season && h.episode === episode)) && (h.duration <= 0 || h.position / h.duration < 0.94) ? h.position : 0))
      .catch(() => setResume(0));
  }, [mt, tid, season, episode]);

  // No source chosen yet: take the best one once every indexer has answered. If the best so far is cached and
  // plays here without TorBox's transcode, start almost at once; otherwise give slower indexers up to 4 s, since
  // early results are often not the best ones.
  const target = { type: mt, id: tid, season, episode };
  const [asked, setAsked] = useState(false); // has the server said whether this title is standing by?
  useEffect(() => {
    // Made ready on the page before this one: play exactly that source, without waiting for the list.
    // Or kept ready by the server, which a quick question tells.
    if (hash || player === "ask" || app) return;
    let gone = false;
    const use = (h: string | null) => !gone && h && setSp((q) => (q.get("h") ? q : new URLSearchParams({ ...Object.fromEntries(q), h })), { replace: true });
    const known = preparedHash(target);
    if (known) return use(known), undefined;
    setAsked(false);
    const done = (h: string | null) => {
      use(h);
      if (!gone) setAsked(true);
    };
    const late = setTimeout(() => done(null), 1500); // never hold up the usual way for long
    void askReady(target, null).then(done);
    return () => {
      gone = true;
      clearTimeout(late);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash, mt, tid, season, episode, player, app]);
  useEffect(() => {
    if (hash || (!asked && !app) || !streams.items.length || player === "ask") return; // the best source depends on the player
    const top = streams.items[0];
    const sure = top.cached && (!!app || (converted() ? easy(top) : playPath(top.release) !== "hls"));
    // An installed app plays any container or codec, so a cached top result is as good as it gets: barely wait.
    const wait = streams.final ? 0 : sure ? (converted() && !app ? 100 : app && top.cached ? 300 : 600) : 4000;
    const t = setTimeout(() => setSp((q) => (q.get("h") ? q : new URLSearchParams({ ...Object.fromEntries(q), h: streams.items[0].hash })), { replace: true }), wait);
    return () => clearTimeout(t);
  }, [hash, asked, streams.items, streams.final, setSp, player, app]);

  const found = hash ? streams.items.find((i) => i.hash === hash) : undefined;
  const [grace, setGrace] = useState(true);
  useEffect(() => {
    setGrace(true);
    const t = setTimeout(() => setGrace(false), 1500);
    return () => clearTimeout(t);
  }, [hash]);
  const waitForRelease = !!hash && !found && !streams.final && grace && preparedHash(target) !== hash;

  const next = useMemo(() => {
    if (mt !== "tv" || !meta || season == null || episode == null) return null;
    const cur = meta.seasons.find((s) => s.number === season);
    const nxt = cur && episode < cur.episodes ? { season, episode: episode + 1 } : meta.seasons.some((s) => s.number === season + 1 && s.episodes > 0) ? { season: season + 1, episode: 1 } : null;
    // TMDB counts announced episodes too; never offer one that hasn't aired.
    const last = meta.last_aired;
    if (nxt && last && (nxt.season > last.season || (nxt.season === last.season && nxt.episode > last.episode))) return null;
    return nxt;
  }, [mt, meta, season, episode]);

  const goNext = useCallback(() => next && nav(`/watch/tv/${tid}?s=${next.season}&e=${next.episode}`, { replace: true }), [next, nav, tid]);
  // A source that fails hands over to the next good one by itself, at the same second (the player keeps its place).
  // Only for the browser player: another app's failure is for the viewer to see.
  const failedHere = useRef<{ key: string; hashes: Set<string> }>({ key: "", hashes: new Set() });
  const onFailRef = useRef<(m: string) => void>(() => undefined);
  const onFail = useCallback((m: string) => onFailRef.current(m), []); // stable: the player restarts when it changes
  onFailRef.current = (m: string) => {
    const key = `${mt}:${tid}:${season}:${episode}`;
    if (failedHere.current.key !== key) failedHere.current = { key, hashes: new Set() };
    if (hash) failedHere.current.hashes.add(hash);
    const nxt = hash && !app ? nextSource(streams.items, failedHere.current.hashes) : null;
    if (nxt) {
      console.warn("[marquee] source failed; trying the next one", m);
      return setSp((q) => new URLSearchParams({ ...Object.fromEntries(q), h: nxt.hash }), { replace: true });
    }
    setFailed(m);
    setDrawer(true);
  };
  // Near the end of an episode: find the next one's sources and get its stream ready.
  const onNearEnd = useCallback(() => {
    if (!next || app) return;
    warmStreams("tv", tid, next.season, next.episode, (items) => prepareSource({ type: "tv", id: tid, ...next }, rankForBrowser(items), 0));
  }, [next, app, tid]);

  const external = hash && meta ? { type: mt, id: tid, season, episode, hash, title: meta.title, poster: meta.poster, backdrop: meta.backdrop } : null;

  const pick = (it: StreamItem) => {
    setFailed(null);
    setDrawer(false);
    failedHere.current.hashes.clear(); // chosen by hand: start over
    setSp((q) => new URLSearchParams({ ...Object.fromEntries(q), h: it.hash }), { replace: true });
  };

  if (mt === "tv" && (season == null || episode == null)) return <Navigate to={`/title/tv/${tid}`} replace />;

  const title = meta?.title ?? "";
  const back = useBack(`/title/${mt}/${tid}`);
  const pill = "flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-sm font-medium text-bone ring-1 ring-white/10 backdrop-blur-md transition hover:bg-white/20";
  const sourcesBtn = (
    <div className="flex items-center gap-2">
      <Link to="/settings" aria-label="Choose a player" title="Choose a player" className={pill}>
        <Settings size={16} />
      </Link>
      <button onClick={() => setDrawer((d) => !d)} className={pill}>
        <ListVideo size={16} /> Sources
      </button>
    </div>
  );
  return (
    <div className="fixed inset-0 overflow-hidden bg-black">
      <main className="h-full w-full">
        {player === "ask" ? (
          <div className="h-full overflow-y-auto">
            <div className="mx-auto max-w-md px-5 pb-16 pt-20">
              <button aria-label="Back" onClick={back} className="safe-t absolute left-3 top-3 grid size-10 place-items-center rounded-full text-bone hover:bg-white/10">
                <ArrowLeft size={22} />
              </button>
              <h1 className="font-display text-2xl font-bold text-bone">How do you want to watch?</h1>
              <p className="mb-5 mt-1 text-sm text-bone-dim">Pick an app you have installed, or play here. You can change it any time in Settings.</p>
              <PlayerPicker value="" onPick={choosePlayer} />
            </div>
          </div>
        ) : app && external && resume !== null ? (
          <ExternalPlayer
            app={app}
            item={external}
            year={meta!.year}
            runtime={meta!.runtime}
            resume={resume}
            onFail={onFail}
            onBrowser={() => {
              setFailed(null);
              setPlayer(BROWSER); // this time only: the saved choice is changed in Settings
            }}
            onBack={back}
            actions={sourcesBtn}
          />
        ) : hash && meta && resume !== null ? (
          <Player
            type={mt}
            id={tid}
            season={season}
            episode={episode}
            hash={hash}
            release={found?.release ?? null}
            waitForRelease={waitForRelease}
            title={title}
            poster={meta.poster}
            backdrop={meta.backdrop}
            runtime={mt === "movie" ? meta.runtime : null}
            resume={resume}
            next={next}
            onNext={goNext}
            onNearEnd={onNearEnd}
            onFail={onFail}
            onBack={back}
            actions={sourcesBtn}
          />
        ) : (
          <div className="relative flex h-full w-full items-center justify-center">
            <div className="safe-t absolute inset-x-0 top-0 flex items-center justify-between p-[clamp(10px,2vw,22px)]">
              <button aria-label="Back" onClick={back} className="grid size-10 place-items-center rounded-full text-bone hover:bg-white/10">
                <ArrowLeft size={22} />
              </button>
              {sourcesBtn}
            </div>
            <div className="text-center text-sm text-bone-dim">
              <div className="mx-auto mb-4 h-9 w-9 animate-spin rounded-full border-2 border-bone border-t-transparent" />
              {streams.error ?? (streams.final && !streams.items.length ? "No playable sources found." : "Finding the best source…")}
            </div>
          </div>
        )}

        <aside
          className={`safe-t absolute inset-y-0 right-0 z-50 sheet flex w-[min(460px,100%)] flex-col bg-ink-950/95 shadow-lift ring-1 ring-white/5 backdrop-blur-xl transition-transform duration-500 ease-out-expo ${drawer ? "translate-x-0" : "pointer-events-none translate-x-full"}`}
        >
          <div className="flex items-center justify-between px-5 pb-3 pt-5">
            <div className="min-w-0">
              <h2 className="text-base font-bold">Sources</h2>
              <p className="truncate text-xs text-bone-mute">{title}{mt === "tv" && ` · ${epLabel(season, episode)}`}</p>
            </div>
            <button aria-label="Close sources" onClick={() => setDrawer(false)} className="rounded-full p-2 text-bone-dim hover:bg-white/10 hover:text-bone">
              <X size={18} />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-4 pb-8">
            {failed && <div className="mb-4 rounded-xl border border-ember/30 bg-ember/10 p-3 text-sm text-ember">{failed}</div>}
            <StreamList state={streams} onPick={pick} activeHash={hash} compact runtime={mt === "movie" ? meta?.runtime : null} />
          </div>
        </aside>
      </main>
    </div>
  );
}
