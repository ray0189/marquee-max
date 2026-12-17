import { describe, expect, it } from "vitest";
import { fileName, finalPosition, guessPosition, type Pending } from "../external";

const p: Pending = { type: "movie", id: 1, season: null, episode: null, hash: "", title: "", poster: null, backdrop: null, duration: 6000, start: 600, openedAt: 1_000_000 };

describe("playing in another app", () => {
  it("names files so apps can identify them", () => {
    expect(fileName({ title: "Amélie: Director's Cut", season: null, episode: null }, 2001, "x.MKV")).toBe("Amelie-Directors-Cut-2001.mkv");
    expect(fileName({ title: "Mad Men", season: 1, episode: 2 }, 2007, "a.mp4")).toBe("Mad-Men-S01-E02.mp4");
    expect(fileName({ title: "千と千尋", season: null, episode: null }, null, "noext")).toBe("千と千尋.mkv");
  });

  it("stores a reported position, counting the last tenth as finished", () => {
    expect(finalPosition("600", 6000)).toBe(600);
    expect(finalPosition("5500", 6000)).toBe(6000);
    expect(finalPosition("600", 0)).toBe(600);
    for (const bad of [null, "", "0", "-5", "abc"]) expect(finalPosition(bad, 6000)).toBeNull();
  });

  it("guesses where the viewer stopped only when they were away long enough", () => {
    const after = (s: number) => guessPosition(p, p.openedAt + s * 1000);
    expect(after(30)).toBeNull();
    expect(after(1200)).toBe(1800);
    expect(after(20_000)).toBe(6000); // never past the end
    expect(after(3 * 86_400)).toBeNull();
    expect(guessPosition({ ...p, openedAt: 0 }, Date.now())).toBeNull();
  });
});
