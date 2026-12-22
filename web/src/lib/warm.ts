// Warm a title's source list in the background (the server caches it and pre-warms the top links), so pressing
// Play later starts at once. One at a time, each once per session, and never on Data Saver.
import { withSession } from "../api";
import type { MediaType, StreamEvent, StreamItem } from "../types";

const done = new Set<string>();
let chain: Promise<void> = Promise.resolve();

export function warmStreams(type: MediaType, id: number, season?: number | null, episode?: number | null, onList?: (items: StreamItem[]) => void): void {
  if (type === "tv" && (season == null || episode == null)) return;
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  const key = `${type}:${id}:${season ?? 0}:${episode ?? 0}`;
  if (done.has(key)) return;
  done.add(key);
  const qs = type === "tv" ? `?season=${season}&episode=${episode}` : "";
  chain = chain.then(
    () =>
      new Promise<void>((resolve) => {
        const es = new EventSource(withSession(`/api/streams/${type}/${id}${qs}`), { withCredentials: true });
        const end = () => {
          es.close();
          clearTimeout(t);
          resolve();
        };
        const t = setTimeout(end, 20000);
        es.onmessage = (m) => {
          let ev: StreamEvent;
          try {
            ev = JSON.parse(m.data) as StreamEvent;
          } catch {
            return;
          }
          if (ev.type === "streams" && ev.final) onList?.(ev.items);
          if (ev.type === "done") end();
        };
        es.onerror = end;
      }),
  );
}
