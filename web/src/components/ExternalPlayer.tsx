import { ArrowLeft, ExternalLink, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError, img, post } from "../api";
import { infuseName, infuseUrl, setPending, type Pending } from "../lib/external";
import { epLabel, fmtTime } from "../lib/format";
import type { Episode, PlayResult } from "../types";

interface Props {
  item: Omit<Pending, "duration">;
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

/** Hands the original file to Infuse. Opens by itself once; if the browser blocks that, the button does it. */
export function ExternalPlayer({ item, year, runtime, resume, onFail, onBrowser, onBack, actions }: Props) {
  const { type, id, season, episode, hash, title, poster, backdrop } = item;
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const madeAt = useRef(0);
  const failRef = useRef(onFail);
  failRef.current = onFail;

  const prepare = useCallback(async (): Promise<string> => {
    const [res, minutes] = await Promise.all([
      post<PlayResult>("/api/play", { media_type: type, tmdb_id: id, hash, season, episode, mode: "direct" }),
      type === "tv"
        ? api<{ episodes: Episode[] }>(`/api/meta/tv/${id}/season/${season}`).then((r) => r.episodes.find((e) => e.number === episode)?.runtime ?? runtime).catch(() => runtime)
        : runtime,
    ]);
    setPending({ type, id, season, episode, hash, title, poster, backdrop, duration: (minutes ?? 0) * 60 });
    madeAt.current = Date.now();
    return infuseUrl(res.url, infuseName({ title, season, episode }, year, res.file.name), resume, location.origin);
  }, [type, id, season, episode, hash, title, poster, backdrop, year, runtime, resume]);

  const failed = useCallback((e: unknown) => {
    const msg = e instanceof ApiError ? e.message : "Couldn't prepare this file. Try another source.";
    setError(msg);
    failRef.current(msg);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLink(null);
    setError(null);
    prepare()
      .then((url) => {
        if (cancelled) return;
        setLink(url);
        window.location.href = url;
      })
      .catch((e) => !cancelled && failed(e));
    return () => {
      cancelled = true;
    };
  }, [prepare, failed]);

  const open = (e: React.MouseEvent) => {
    if (Date.now() - madeAt.current < FRESH_MS) return; // a plain link: the tap itself opens the app
    e.preventDefault();
    prepare()
      .then((url) => {
        setLink(url);
        window.location.href = url;
      })
      .catch(failed);
  };

  return (
    <div className="relative isolate flex h-full w-full items-center justify-center overflow-hidden">
      {backdrop && <img src={img(backdrop, "w780")} alt="" className="absolute inset-0 -z-10 h-full w-full object-cover opacity-25" />}
      <div className="safe-t absolute inset-x-0 top-0 flex items-center justify-between p-[clamp(10px,2vw,22px)]">
        <button aria-label="Back" onClick={onBack} className="grid size-10 place-items-center rounded-full text-bone hover:bg-white/10">
          <ArrowLeft size={22} />
        </button>
        {actions}
      </div>
      <div className="max-w-md px-6 text-center">
        <h1 className="font-display text-2xl font-bold text-bone">{title}</h1>
        {type === "tv" && <p className="mt-1 text-sm text-bone-dim">{epLabel(season, episode)}</p>}
        <div className="mt-8 flex flex-col items-center gap-4">
          {error ? (
            <p className="text-sm text-ember">{error}</p>
          ) : link ? (
            <a href={link} onClick={open} className="btn-primary !px-8 !py-3.5 text-base">
              <ExternalLink size={18} /> {resume > 5 ? `Resume in Infuse at ${fmtTime(resume)}` : "Open in Infuse"}
            </a>
          ) : (
            <p className="flex items-center gap-2 text-sm text-bone-dim">
              <Loader2 size={16} className="animate-spin" /> Preparing the file…
            </p>
          )}
          <button onClick={onBrowser} className="text-sm text-bone-dim underline underline-offset-4 hover:text-bone">
            Always play in the browser on this device
          </button>
          <a href="https://apps.apple.com/app/id1136220934" target="_blank" rel="noreferrer" className="text-xs text-bone-mute hover:text-bone">
            Don't have Infuse? Get it from the App Store
          </a>
        </div>
      </div>
    </div>
  );
}
