// Video fetched before Play is pressed, and handed to hls.js when it asks for it.
//
// The browser's own cache can't do this reliably (TorBox sends no lifetime for its pieces), so the bytes are kept
// here: one film at a time, two pieces at most.
import type { LoaderConfiguration, LoaderContext, LoaderCallbacks } from "hls.js";

export interface Segment {
  start: number;
  end: number;
  url: string;
}

/** The pieces in a media playlist, with full addresses. Pure, so it is unit-tested. */
export function parseSegments(text: string, base: string): Segment[] {
  const out: Segment[] = [];
  let t = 0;
  let dur = 0;
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (l.startsWith("#EXTINF:")) dur = parseFloat(l.slice(8)) || 0;
    else if (l && !l.startsWith("#")) {
      out.push({ start: t, end: t + dur, url: new URL(l, base).href });
      t += dur;
    }
  }
  return out;
}

/** Which pieces to fetch for a start at `at` seconds: the one being played, and the one after it. */
export function piecesFor(segs: Segment[], at: number): Segment[] {
  const i = segs.findIndex((s) => at < s.end);
  return i < 0 ? [] : segs.slice(i, i + 2);
}

let kept = new Map<string, Promise<string | ArrayBuffer>>();
let keptList: string | null = null;
let ctrl: AbortController | null = null;

const HOST_KEY = "mq_cdn";

function rememberHost(piece: string | undefined) {
  try {
    if (piece) localStorage.setItem(HOST_KEY, new URL(piece).origin);
  } catch {
    /* storage unavailable */
  }
}

/** Connect to the CDN the last film came from, so the first piece doesn't wait for a new connection. */
export function connectAhead(): void {
  try {
    const origin = localStorage.getItem(HOST_KEY);
    if (!origin?.startsWith("https://")) return;
    const l = document.createElement("link");
    l.rel = "preconnect";
    l.href = origin;
    l.crossOrigin = "anonymous";
    document.head.append(l);
    setTimeout(() => l.remove(), 10_000);
  } catch {
    /* only a head start */
  }
}

/** Forget everything fetched so far, and stop what is still loading. */
export function dropPreload(): void {
  ctrl?.abort();
  ctrl = null;
  keptList = null;
  kept = new Map();
}

/** Free what the player hasn't asked for after `ms` (it started somewhere else in the film). */
export function releasePreload(ms: number): void {
  const mine = ctrl;
  setTimeout(() => ctrl === mine && dropPreload(), ms);
}

/** Take a kept response. A piece is handed over once, to free its memory; the playlist may be asked for twice. Null when this address wasn't fetched ahead. */
export function takePreload(url: string): Promise<string | ArrayBuffer> | null {
  const hit = kept.get(url) ?? null;
  if (url !== keptList) kept.delete(url);
  return hit;
}

/**
 * Fetch a stream's playlist and its first pieces at the start position. Asking for a piece also makes TorBox convert
 * it, which is most of the wait, so this helps players that can't use the kept bytes too (Safari): those fetch one.
 */
export async function preloadHls(playlistUrl: string, at: number, keep: boolean): Promise<void> {
  dropPreload();
  const mine = (ctrl = new AbortController());
  const url = new URL(playlistUrl, location.href).href;
  const get = async (u: string, sameOrigin: boolean) => {
    const r = await fetch(u, { signal: mine.signal, credentials: sameOrigin ? "same-origin" : "omit" });
    if (!r.ok) throw new Error(`preload ${r.status}`);
    return r;
  };
  try {
    const text = await (await get(url, true)).text();
    if (mine.signal.aborted || text.includes("#EXT-X-STREAM-INF")) return; // several qualities: hls.js picks
    rememberHost(parseSegments(text, url)[0]?.url);
    if (keep) kept.set((keptList = url), Promise.resolve(text));
    for (const s of piecesFor(parseSegments(text, url), at).slice(0, keep ? 2 : 1)) {
      const body = get(s.url, false).then((r) => r.arrayBuffer());
      body.catch(() => kept.delete(s.url)); // also marks it handled
      if (keep) kept.set(s.url, body);
      await body; // one after the other: the first piece is what Play waits for
    }
  } catch {
    /* Play loads it normally */
  }
}

type LoaderBase = new (config: never) => {
  load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>): void;
  abort(): void;
  destroy(): void;
  stats: { aborted: boolean; loaded: number; total: number; loading: { start: number; first: number; end: number } } | null;
};

/** hls.js's own loader, except that a response already fetched ahead is used instead of asking again. */
export function preloadLoader<T>(Base: T): T {
  class PreloadLoader extends (Base as unknown as LoaderBase) {
    private gone = false;

    load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
      const hit = context.rangeEnd ? null : takePreload(new URL(context.url, location.href).href); // hls.js passes the address as given
      if (!hit) return super.load(context, config, callbacks);
      hit.then(
        (data) => {
          const stats = this.stats;
          if (this.gone || !stats) return;
          const now = performance.now();
          const size = typeof data === "string" ? data.length : data.byteLength;
          // A real download isn't being timed here: report a plausible one, so the speed estimate isn't thrown off.
          Object.assign(stats.loading, { start: now - Math.max(50, size / 6000), first: now - Math.max(40, size / 6250), end: now });
          stats.loaded = stats.total = size;
          callbacks.onSuccess({ url: context.url, data, code: 200 }, stats as never, context, null);
        },
        () => {
          if (!this.gone) super.load(context, config, callbacks);
        },
      );
    }

    abort() {
      this.gone = true;
      super.abort();
    }

    destroy() {
      this.gone = true;
      super.destroy();
    }
  }
  return PreloadLoader as unknown as T;
}
