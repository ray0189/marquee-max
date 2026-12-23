import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../device", () => ({ device: () => ({ kind: "desktop", maxRes: 1080, saveData: false }) }));
vi.mock("../speed", () => ({ currentMbps: () => null }));
vi.mock("../compat", () => ({ isWebKit: () => false, playPath: () => "direct" }));
import { dropPreload, parseSegments, piecesFor, preloadHls, preloadLoader, takePreload } from "../preload";
import type { PlayResult, StreamItem } from "../../types";
import { askReady, heightFor, joinRunning, prepareDelay, preparedHash, prepareSource } from "../prepare";
import { afterHlsFailure, BUSY_RETRIES, hlsStartLimitMs, nextSource, retryPiece } from "../route";

const LIST = "#EXTM3U\n#EXTINF:5.0,\nhttps://cdn.example/a/0.ts\n#EXTINF:5.0,\n1.ts\n#EXTINF:4.5,\n2.ts\n#EXT-X-ENDLIST\n";
const BASE = "https://cdn.example/a/index.m3u8";

describe("pieces", () => {
  const segs = parseSegments(LIST, BASE);
  it("reads times and full addresses", () => {
    expect(segs.map((s) => [s.start, s.end])).toEqual([[0, 5], [5, 10], [10, 14.5]]);
    expect(segs[1].url).toBe("https://cdn.example/a/1.ts");
  });
  it("takes the piece being played and the next one", () => {
    expect(piecesFor(segs, 0).map((s) => s.start)).toEqual([0, 5]);
    expect(piecesFor(segs, 5).map((s) => s.start)).toEqual([5, 10]);
    expect(piecesFor(segs, 12).map((s) => s.start)).toEqual([10]);
    expect(piecesFor(segs, 99)).toEqual([]);
  });
});

describe("preloading", () => {
  let asked: string[];
  let bad: string | null;
  beforeEach(() => {
    asked = [];
    bad = null;
    vi.stubGlobal("location", { href: "https://site.example/title/movie/1" });
    vi.stubGlobal("fetch", async (u: string, o: { credentials: string }) => {
      asked.push(`${o.credentials} ${u}`);
      if (u === bad) return new Response("", { status: 500 });
      return new Response(u.endsWith(".m3u8") ? LIST : new Uint8Array(8));
    });
  });
  afterEach(() => {
    dropPreload();
    vi.unstubAllGlobals();
  });

  it("keeps the playlist and two pieces, each handed out once, and sends no cookie to the CDN", async () => {
    await preloadHls("/api/hls/x/index.m3u8", 6, true);
    expect(asked).toEqual(["same-origin https://site.example/api/hls/x/index.m3u8", "omit https://site.example/api/hls/x/1.ts", "omit https://site.example/api/hls/x/2.ts"]);
    expect(await takePreload("https://site.example/api/hls/x/index.m3u8")).toBe(LIST);
    expect(((await takePreload("https://site.example/api/hls/x/1.ts")) as ArrayBuffer).byteLength).toBe(8);
    expect(takePreload("https://site.example/api/hls/x/1.ts")).toBeNull();
  });
  it("only warms one piece for players that can't use kept bytes", async () => {
    await preloadHls("/api/hls/x/index.m3u8", 0, false);
    expect(asked).toHaveLength(2);
    expect(takePreload("https://site.example/api/hls/x/index.m3u8")).toBeNull();
  });
  it("forgets a piece that failed", async () => {
    bad = "https://cdn.example/a/0.ts";
    await preloadHls("/api/hls/x/index.m3u8", 0, true);
    expect(takePreload(bad)).toBeNull();
  });

  class Base {
    stats = { aborted: false, loaded: 0, total: 0, loading: { start: 0, first: 0, end: 0 } };
    static loads: string[] = [];
    load(c: { url: string }) {
      Base.loads.push(c.url);
    }
    abort() {}
    destroy() {}
  }
  const make = () => {
    Base.loads = [];
    const L = preloadLoader(Base) as unknown as new () => { load(c: object, o: object, cb: object): void; abort(): void; stats: Base["stats"] };
    return new L();
  };
  it("the loader answers from what was kept", async () => {
    await preloadHls("/api/hls/x/index.m3u8", 0, true);
    const l = make();
    const onSuccess = vi.fn();
    l.load({ url: "https://cdn.example/a/0.ts" }, {}, { onSuccess });
    await new Promise((r) => setTimeout(r));
    expect(onSuccess).toHaveBeenCalledOnce();
    expect(onSuccess.mock.calls[0][0].data.byteLength).toBe(8);
    expect(l.stats.loading.end).toBeGreaterThan(l.stats.loading.first);
    expect(Base.loads).toEqual([]);
  });
  it("the loader downloads anything else, and stays quiet after an abort", async () => {
    await preloadHls("/api/hls/x/index.m3u8", 0, true);
    const other = make();
    other.load({ url: "https://cdn.example/a/9.ts" }, {}, {});
    expect(Base.loads).toEqual(["https://cdn.example/a/9.ts"]);
    const l = make();
    const onSuccess = vi.fn();
    l.load({ url: "https://cdn.example/a/0.ts" }, {}, { onSuccess });
    l.abort();
    await new Promise((r) => setTimeout(r));
    expect(onSuccess).not.toHaveBeenCalled();
  });
});

describe("picture size", () => {
  it("fits the screen and the connection", () => {
    expect(heightFor("desktop", 2160, 100)).toBeUndefined();
    expect(heightFor("desktop", 2160, null)).toBeUndefined();
    expect(heightFor("desktop", 2160, 20)).toBe(1080);
    expect(heightFor("phone", 1080, 500)).toBe(1080);
    expect(heightFor("desktop", 2160, 4)).toBe(720);
    expect(heightFor("phone", 720, 100, true)).toBe(720);
  });
});

describe("when only TorBox's stream is allowed", () => {
  const s = { route: "hls-only" as const, hasDirect: false, fellBack: false };
  it("waits for its turn when TorBox is busy, and leaves other errors to hls.js", () => {
    expect(retryPiece(429, 20, false, 6)).toBe(true);
    expect(retryPiece(429, BUSY_RETRIES, false, 6)).toBe(false);
    expect(retryPiece(404, 0, false, 6)).toBe(false);
    expect(retryPiece(503, 0, true, 6)).toBe(true);
    expect(retryPiece(503, 6, true, 6)).toBe(false);
  });
  it("retries once, then gives up so another source can start", () => {
    expect(afterHlsFailure({ ...s, retries: 0 })).toBe("retry");
    expect(afterHlsFailure({ ...s, retries: 1 })).toBe("give-up");
    expect(hlsStartLimitMs("hls-only")).toBeLessThan(hlsStartLimitMs("hls-first"));
  });
  it("moves on to cached sources not tried yet, and stops after a few", () => {
    const items = [{ hash: "a", cached: true }, { hash: "b", cached: false }, { hash: "c", cached: true }];
    expect(nextSource(items, new Set(["a"]))?.hash).toBe("c");
    expect(nextSource(items, new Set(["a", "c"]))).toBeNull();
    expect(nextSource(items, new Set(["w", "x", "y", "z"]))).toBeNull();
  });
});

describe("when to prepare", () => {
  const it2 = (cached: boolean, codec: string) => ({ hash: "a", cached, release: { codec, resolution: 1080, container: "mp4", audio: ["aac"], hdr: [], flags: [], source: "web-dl" } }) as unknown as StreamItem;
  it("doesn't wait for the whole search when a good source is there", () => {
    expect(prepareDelay(it2(true, "avc"), false)).toBe(300);
    expect(prepareDelay(it2(false, "avc"), false)).toBe(2500);
    expect(prepareDelay(it2(false, "avc"), true)).toBe(100);
  });
  it("prepares the next cached source when the first is refused", async () => {
    const asked: string[] = [];
    vi.stubGlobal("location", { href: "https://site.example/", origin: "https://site.example" });
    vi.stubGlobal("fetch", async (_u: string, o: { body: string }) => {
      const h = JSON.parse(o.body).hash;
      asked.push(h);
      return new Response(JSON.stringify({ result: h === "c" ? { mode: "direct", url: "x" } : null }), { headers: { "content-type": "application/json" } });
    });
    const t = { type: "movie" as const, id: 77 };
    prepareSource(t, [{ ...it2(true, "avc"), hash: "a" }, { ...it2(false, "avc"), hash: "b" }, { ...it2(true, "avc"), hash: "c" }, { ...it2(true, "avc"), hash: "d" }], 0);
    await vi.waitFor(() => expect(preparedHash(t)).toBe("c"));
    expect(asked).toEqual(["a", "c"]);
    vi.unstubAllGlobals();
  });
});

describe("titles the server keeps ready", () => {
  it("asks once for everyone waiting, and remembers the answer", async () => {
    vi.stubGlobal("location", { href: "https://site.example/", origin: "https://site.example" });
    let n = 0;
    vi.stubGlobal("fetch", async () => {
      n++;
      return new Response(JSON.stringify({ hash: "r", result: { mode: "direct", url: "x" } }), { headers: { "content-type": "application/json" } });
    });
    const t = { type: "movie" as const, id: 88 };
    expect(await Promise.all([askReady(t, null), askReady(t, 0)])).toEqual(["r", "r"]);
    expect(preparedHash(t)).toBe("r");
    expect(await askReady(t, null)).toBe("r");
    expect(n).toBe(1);
    expect(await askReady({ type: "tv", id: 1 }, 0)).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe("starting over while a request runs", () => {
  it("asks once, and again only after it has ended", async () => {
    const ask = vi.fn(async () => ({ mode: "hls", url: "u" }) as unknown as PlayResult);
    const [a, b] = await Promise.all([joinRunning("k", ask), joinRunning("k", ask)]);
    expect(a).toBe(b);
    expect(ask).toHaveBeenCalledTimes(1);
    await joinRunning("k", ask);
    expect(ask).toHaveBeenCalledTimes(2);
    const bad = vi.fn(async () => Promise.reject(new Error("no")));
    await expect(joinRunning("k", bad)).rejects.toThrow("no");
    await joinRunning("k", ask);
    expect(ask).toHaveBeenCalledTimes(3);
  });
});
