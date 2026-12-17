import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { finalPosition, getPending, savePlace } from "../lib/external";

/** Where Infuse and VidHub return to: /played?position=… after closing, /played/failed?errorMessage=… on an error. */
export default function Played() {
  const { outcome } = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const [p] = useState(getPending);
  const [unsaved, setUnsaved] = useState(false);
  const failed = outcome === "failed";
  const home = p ? `/title/${p.type}/${p.id}` : "/";

  useEffect(() => {
    if (failed) return;
    const length = p?.duration || Number(sp.get("duration")) || 0; // VidHub reports the length, Infuse doesn't
    const position = sp.get("status") === "finished" ? "finished" : finalPosition(sp.get("position"), length);
    if (!p || position === null) {
      void nav(home, { replace: true });
      return;
    }
    savePlace(p, position, length)
      .then(() => void nav(home, { replace: true }))
      .catch(() => setUnsaved(true));
  }, [failed, p, home, nav, sp]);

  if (!failed && !unsaved) return null;
  return (
    <div className="mx-auto max-w-md px-6 pt-40 text-center">
      <h1 className="text-xl font-bold text-bone">{failed ? "The app couldn't play this file" : "Your place wasn't saved"}</h1>
      <p className="mt-2 text-sm text-bone-dim">{failed ? sp.get("errorMessage")?.slice(0, 200) || "Try another source." : "Marquee couldn't be reached. Reload this page to try again."}</p>
      <Link to={home} replace className="btn-primary mt-6 inline-flex">
        {failed ? "Choose another source" : "Back to the title"}
      </Link>
    </div>
  );
}
