import { Play } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { img } from "../api";
import type { Card } from "../types";
import { fadeIn } from "../lib/fade";
import { connectAhead } from "../lib/preload";
import { askReady } from "../lib/prepare";
import { warmStreams } from "../lib/warm";

export function PosterCard({ item, className = "" }: { item: Card; className?: string }) {
  const src = img(item.poster, "w342");
  const [bad, setBad] = useState(false);
  // Pointing at a film (or touching it) is a strong hint: start finding its sources before the page even opens.
  const timer = useRef(0);
  const soon = () => {
    connectAhead();
    if (item.type === "movie") void askReady({ type: "movie", id: item.id }, 0).then((h) => h || warmStreams("movie", item.id, null, null, undefined, true));
  };
  return (
    <Link
      onPointerEnter={(e) => e.pointerType === "mouse" && (timer.current = window.setTimeout(soon, 200))}
      onPointerLeave={() => window.clearTimeout(timer.current)}
      onClick={soon}
      to={`/title/${item.type}/${item.id}`} className={`poster group block shrink-0 snap-start outline-none ${className}`} title={item.title}>
      <div className="poster-frame relative aspect-[2/3] overflow-hidden rounded-2xl bg-ink-800 ring-1 ring-white/[0.07]">
        {src && !bad ? (
          <img data-fade onLoad={fadeIn} src={src} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-ink-700 to-ink-900 p-3 text-center">
            <span className="text-sm font-bold leading-tight text-bone-dim">{item.title}</span>
            {item.year && <span className="text-xs text-bone-mute">{item.year}</span>}
          </div>
        )}
        <div className="poster-shade pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
        <span className="poster-play pointer-events-none absolute bottom-3 left-1/2 flex h-10 w-10 items-center justify-center rounded-full bg-white text-black shadow-lift">
          <Play size={16} className="fill-current" />
        </span>
        {item.rating > 0 && (
          <span className="absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 text-[10.5px] font-bold tabular-nums text-bone">{item.rating.toFixed(1)}</span>
        )}
      </div>
      <div className="mt-2 px-0.5">
        <div className="truncate text-[13px] font-semibold text-bone/95">{item.title}</div>
        <div className="text-xs text-bone-mute">{[item.year, item.type === "tv" ? "Series" : ""].filter(Boolean).join(" · ")}</div>
      </div>
    </Link>
  );
}

export function PosterSkeleton({ className = "" }: { className?: string }) {
  return (
    <div className={`shrink-0 ${className}`}>
      <div className="skeleton aspect-[2/3] rounded-2xl" />
      <div className="skeleton mt-2 h-3 w-3/4 rounded" />
    </div>
  );
}
