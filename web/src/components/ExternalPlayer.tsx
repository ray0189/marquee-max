import { ArrowLeft, Check, Copy, ExternalLink, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError, img, post } from "../api";
import { clearPending, fileName, getPending, guessPosition, samePlay, savePlace, setPending, type Pending } from "../lib/external";
import { epLabel, fmtTime } from "../lib/format";
import type { ExternalApp } from "../lib/players";
import type { Episode, PlayResult } from "../types";

interface Props {
  app: ExternalApp;
  item: Omit<Pending, "duration" | "start" | "openedAt">;
  year: number | null;
  /** Length in minutes when known (films, and some series). */
  runtime: number | null;
  resume: number;
  onFail: (message: string) => void;
  onBrowser: () => void;
  onBack: () => void;
  actions?: ReactNode;
}

const FRESH_MS = 5 * 60_000; // the server caches a file link for 8 minutes

/** navigator.clipboard only exists over HTTPS, and Marquee is often used on a plain home-network address. */
async function copyText(text: string, field: HTMLInputElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    field?.focus();
    field?.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  }
}

/** Hands the original file to another app. Opens by itself once; if the browser blocks that, the button does it. */
export function ExternalPlayer({ app, item, year, runtime, resume, onFail, onBrowser, onBack, actions }: Props) {
  const { type, id, season, episode, hash, title, poster, backdrop } = item;
  const nav = useNavigate();
  const [target, setTarget] = useState<{ url: string; link: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const madeAt = useRef(0);
  const failRef = useRef(onFail);
  const pendingRef = useRef<Pending | null>(null);
  const opened = (p: Pending) => setPending({ ...p, duration: p.duration || (minutesRef.current ?? 0) * 60, openedAt: Date.now() });
  failRef.current = onFail;

  // Apps that can't report back: when the viewer returns, ask where they stopped.
  const toAsk = useCallback(() => {
    const p = getPending();
    const guess = p && !app.reports && samePlay(p, { type, id, season, episode }) ? guessPosition(p, Date.now()) : null;
    return p && guess !== null ? { p, guess } : null;
  }, [app, type, id, season, episode]);
  const [ask, setAsk] = useState(toAsk);
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === "visible") setAsk((cur) => cur ?? toAsk());
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [toAsk]);

  // The episode's length only matters later (to guess where the viewer stopped), so it never delays opening the
  // app: fetched alongside, and patched into the pending play when it arrives.
  const minutesRef = useRef<number | null>(type === "tv" ? null : runtime);
  useEffect(() => {
    minutesRef.current = type === "tv" ? null : runtime;
    if (type !== "tv") return;
    let live = true;
    api<{ episodes: Episode[] }>(`/api/meta/tv/${id}/season/${season}`)
      .then((r) => r.episodes.find((e) => e.number === episode)?.runtime ?? runtime)
      .catch(() => runtime)
      .then((m) => {
        if (!live) return;
        minutesRef.current = m;
        const dur = (m ?? 0) * 60;
        if (pendingRef.current) pendingRef.current = { ...pendingRef.current, duration: dur };
        const stored = getPending();
        if (stored && samePlay(stored, { type, id, season, episode }) && !stored.duration) setPending({ ...stored, duration: dur });
      });
    return () => {
      live = false;
    };
  }, [type, id, season, episode, runtime]);

  const prepare = useCallback(async () => {
    const res = await post<PlayResult>("/api/play", { media_type: type, tmdb_id: id, hash, season, episode, mode: "direct" });
    const minutes = minutesRef.current;
    const url = new URL(res.url, location.origin).href; // the server's relay link is relative
    const name = type === "tv" ? `${title} ${epLabel(season, episode)}` : title;
    const link = app.link?.({ url, title: name, filename: fileName({ title, season, episode }, year, res.file.name), position: resume, origin: location.origin }) ?? null;
    const start = app.resumes ? resume : 0;
    const t = { url, link, pending: { type, id, season, episode, hash, title, poster, backdrop, duration: (minutes ?? 0) * 60, start, openedAt: 0 } as Pending };
    madeAt.current = Date.now();
    return t;
  }, [app, type, id, season, episode, hash, title, poster, backdrop, year, runtime, resume]);


  const failed = useCallback((e: unknown) => {
    const msg = e instanceof ApiError ? e.message : "Couldn't prepare this file. Try another source.";
    setError(msg);
    failRef.current(msg);
  }, []);

  const go = useCallback(
    (isCancelled: () => boolean = () => false) => {
      setTarget(null);
      setError(null);
      prepare()
        .then((t) => {
          if (isCancelled()) return;
          pendingRef.current = t.pending;
          setTarget(t);
          if (!t.link) return;
          opened(t.pending);
          window.location.href = t.link;
        })
        .catch((e) => !isCancelled() && failed(e));
    },
    [prepare, failed],
  );

  const asking = ask !== null;
  useEffect(() => {
    if (asking) return;
    let cancelled = false;
    go(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [asking, go]);

  const onOpen = (e: React.MouseEvent) => {
    if (Date.now() - madeAt.current >= FRESH_MS) {
      e.preventDefault();
      return go();
    }
    if (pendingRef.current) opened(pendingRef.current); // a plain link: the tap itself opens the app
  };
  const onCopy = async () => {
    if (!target) return;
    if (await copyText(target.url, field.current)) setCopied(true);
    if (pendingRef.current) opened(pendingRef.current);
  };
  const answer = (position: number | "finished") => {
    if (!ask) return;
    savePlace(ask.p, position)
      .then(() => nav(`/title/${type}/${id}`, { replace: true }))
      .catch(() => setError("Your place wasn't saved. Check your connection and try again."));
  };

  const sub = "text-sm text-bone-dim underline underline-offset-4 hover:text-bone";
  return (
    <div className="relative isolate flex h-full w-full items-center justify-center overflow-hidden">
      {backdrop && <img src={img(backdrop, "w780")} alt="" className="absolute inset-0 -z-10 h-full w-full object-cover opacity-25" />}
      <div className="safe-t absolute inset-x-0 top-0 flex items-center justify-between p-[clamp(10px,2vw,22px)]">
        <button aria-label="Back" onClick={onBack} className="grid size-10 place-items-center rounded-full text-bone hover:bg-white/10">
          <ArrowLeft size={22} />
        </button>
        {actions}
      </div>
      <div className="w-full max-w-md px-6 text-center">
        <h1 className="font-display text-2xl font-bold text-bone">{title}</h1>
        {type === "tv" && <p className="mt-1 text-sm text-bone-dim">{epLabel(season, episode)}</p>}
        {ask ? (
          <div className="mt-8 flex flex-col items-center gap-3">
            <p className="text-sm text-bone-dim">How far did you get?</p>
            {(ask.p.duration <= 0 || ask.guess < ask.p.duration) && (
              <button onClick={() => answer(ask.guess)} className="btn-primary !px-6 !py-3">Stopped around {fmtTime(ask.guess)}</button>
            )}
            <button onClick={() => answer("finished")} className="btn-ghost !px-6 !py-3">Finished it</button>
            <button onClick={() => (clearPending(), setError(null), setAsk(null))} className={sub}>Neither, open it again</button>
            {error && <p className="text-sm text-ember">{error}</p>}
          </div>
        ) : (
          <div className="mt-8 flex flex-col items-center gap-4">
            {error ? (
              <p className="text-sm text-ember">{error}</p>
            ) : !target ? (
              <p className="flex items-center gap-2 text-sm text-bone-dim">
                <Loader2 size={16} className="animate-spin" /> Preparing the file…
              </p>
            ) : target.link ? (
              <a href={target.link} onClick={onOpen} className="btn-primary !px-8 !py-3.5 text-base">
                <ExternalLink size={18} /> {app.id === "choose" ? "Choose an app" : app.resumes && resume > 5 ? `Resume in ${app.name} at ${fmtTime(resume)}` : `Open in ${app.name}`}
              </a>
            ) : (
              <>
                <input ref={field} readOnly value={target.url} aria-label="File address" onFocus={(e) => e.target.select()} className="input text-xs" />
                <button onClick={() => void onCopy()} className="btn-primary !px-8 !py-3.5 text-base">
                  {copied ? <Check size={18} /> : <Copy size={18} />} {copied ? "Copied" : "Copy link"}
                </button>
                <p className="text-xs text-bone-mute">This private link stops working after a few hours. Don't share it.</p>
              </>
            )}
            {target && !app.resumes && resume > 5 && <p className="text-sm text-bone-dim">You were at {fmtTime(resume)}. You'll need to skip there yourself.</p>}
            <button onClick={onBrowser} className={sub}>Play in the browser instead</button>
            <Link to="/settings" className={sub}>Change player</Link>
            {app.install && (
              <a href={app.install} target="_blank" rel="noreferrer" className="text-xs text-bone-mute hover:text-bone">
                Nothing opened? Get {app.name}
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
