import { afterEach, describe, expect, it, vi } from "vitest";
import { resetDevice } from "../device";
import { externalApps, playerChoice, type OpenRequest } from "../players";

const UA = {
  ios: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1",
  android: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.5 Safari/605.1.15",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36",
};
function on(os: keyof typeof UA, saved?: string) {
  vi.stubGlobal("navigator", { userAgent: UA[os], maxTouchPoints: 0 });
  vi.stubGlobal("screen", { width: 400, height: 800 });
  vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "mq_prefs_v1" && saved ? JSON.stringify({ player: saved }) : null) });
  resetDevice();
}
afterEach(() => {
  vi.unstubAllGlobals();
  resetDevice();
});

const FILE = "https://cdn.example:8443/a%20b/f.mkv?sig=a%2Bb&exp=1";
const req: OpenRequest = { url: FILE, title: "Tom; & Jerry S1 · E2", filename: "Tom-S01-E02.mkv", position: 61.9, origin: "http://192.168.1.5:8080" };
const link = (id: string, r = req) => externalApps().find((a) => a.id === id)!.link!(r);

/** Reads an intent: link the way Android's Intent.parseUri does. */
function parseIntent(s: string) {
  const [data, frag] = s.split("#Intent;");
  const f = Object.fromEntries(frag.replace(/;end$/, "").split(";").map((kv) => [kv.slice(0, kv.indexOf("=")), decodeURIComponent(kv.slice(kv.indexOf("=") + 1))]));
  return { ...f, data: data.replace(/^intent:/, `${f.scheme}:`) } as Record<string, string>;
}

describe("player links", () => {
  it("gives every iPhone app the exact file address", () => {
    on("ios");
    for (const id of ["infuse", "vidhub", "vlc", "senplayer", "fileball"]) expect(new URL(link(id)).searchParams.get("url")).toBe(FILE);
    expect(link("nplayer")).toBe(`nplayer-${FILE}`);
    expect(link("outplayer")).toBe(FILE.replace("https:", "outplayer:"));
    for (const id of ["infuse", "vidhub"]) {
      const q = new URL(link(id)).searchParams;
      expect(q.get("position")).toBe("61");
      expect(q.get("x-success")).toBe("http://192.168.1.5:8080/played");
      expect(new URL(link(id, { ...req, position: 0 })).searchParams.has("position")).toBe(false);
    }
  });

  it("builds Android intents that survive odd titles and plain http", () => {
    on("android");
    const i = parseIntent(link("vlc"));
    expect(i).toMatchObject({ data: FILE, package: "org.videolan.vlc", type: "video/*", "S.title": req.title, "i.position": "61000" });
    expect(parseIntent(link("mpv", { ...req, url: "http://192.168.1.5:8080/api/media/a.b" })).data).toBe("http://192.168.1.5:8080/api/media/a.b");
    expect(parseIntent(link("choose")).package).toBeUndefined();
    expect(parseIntent(link("kodi"))["i.position"]).toBeUndefined();
  });

  it("asks phones once, starts computers in the browser, and ignores apps from another platform", () => {
    on("ios");
    expect(playerChoice()).toBe("ask");
    on("ios", "browser");
    expect(playerChoice()).toBe("browser");
    on("android", "infuse");
    expect(playerChoice()).toBe("ask");
    on("android", "mx");
    expect(playerChoice()).toBe("mx");
    on("mac");
    expect(playerChoice()).toBe("browser");
    on("windows");
    expect(externalApps().map((a) => a.id)).toEqual(["copy"]);
  });

  it("has unique ids on every platform", () => {
    for (const os of ["ios", "android", "mac"] as const) {
      on(os);
      const ids = externalApps().map((a) => a.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});
