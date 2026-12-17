import { describe, expect, it } from "vitest";
import { finalPosition, infuseName, infuseUrl } from "../external";

const film = { title: "Amélie: Director's Cut", season: null, episode: null };

describe("Infuse hand-off", () => {
  it("names files so Infuse can identify them", () => {
    expect(infuseName(film, 2001, "x.MKV")).toBe("Amelie-Directors-Cut-2001.mkv");
    expect(infuseName({ title: "Mad Men", season: 1, episode: 2 }, 2007, "a.mp4")).toBe("Mad-Men-S01-E02.mp4");
    expect(infuseName({ title: "千と千尋", season: null, episode: null }, null, "noext")).toBe("千と千尋.mkv");
  });

  it("makes relay links absolute and keeps the file's own query intact", () => {
    const u = new URL(infuseUrl("/api/media/abc.def", "A-2001.mkv", 61.9, "http://192.168.1.5:8080"));
    expect(u.protocol).toBe("infuse:");
    expect(u.searchParams.get("url")).toBe("http://192.168.1.5:8080/api/media/abc.def");
    expect(u.searchParams.get("position")).toBe("61");
    expect(u.searchParams.get("x-success")).toBe("http://192.168.1.5:8080/played");
    const cdn = "https://cdn.example/f.mkv?sig=a%2Bb&exp=1";
    const v = new URL(infuseUrl(cdn, "A.mkv", 0, "https://m.example"));
    expect(v.searchParams.get("url")).toBe(cdn);
    expect(v.searchParams.has("position")).toBe(false);
  });

  it("stores the returned position, counting the last tenth as finished", () => {
    expect(finalPosition("600", 6000)).toBe(600);
    expect(finalPosition("5500", 6000)).toBe(6000);
    expect(finalPosition("600", 0)).toBe(600);
    for (const bad of [null, "", "0", "-5", "abc"]) expect(finalPosition(bad, 6000)).toBeNull();
  });
});
