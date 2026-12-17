import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { put } from "../api";
import { clearPending, finalPosition, getPending } from "../lib/external";

/** Where Infuse returns to: /played?position=… after closing a video, /played/failed?errorMessage=… on an error. */
export default function Played() {
  const { outcome } = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const [p] = useState(getPending);
  const [unsaved, setUnsaved] = useState(false);
  const failed = outcome === "failed";
  const position = finalPosition(sp.get("position"), p?.duration ?? 0);
  const home = p ? `/title/${p.type}/${p.id}` : "/";

  useEffect(() => {
    if (failed) return;
    if (!p || position === null) {
      void nav(home, { replace: true });
      return;
    }
    const { type, id, season, episode, title, poster, backdrop, duration } = p;
    put("/api/history", { media_type: type, tmdb_id: id, season, episode, position, duration, title, poster, backdrop })
      .then(() => {
        clearPending();
        void nav(home, { replace: true });
      })
      .catch(() => setUnsaved(true));
  }, [failed, p, position, home, nav]);

  if (!failed && !unsaved) return null;
  return (
    <div className="mx-auto max-w-md px-6 pt-40 text-center">
      <h1 className="text-xl font-bold text-bone">{failed ? "Infuse couldn't play this file" : "Your place wasn't saved"}</h1>
      <p className="mt-2 text-sm text-bone-dim">{failed ? sp.get("errorMessage")?.slice(0, 200) || "Try another source." : "Marquee couldn't be reached. Reload this page to try again."}</p>
      <Link to={home} replace className="btn-primary mt-6 inline-flex">
        {failed ? "Choose another source" : "Back to the title"}
      </Link>
    </div>
  );
}
