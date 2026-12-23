import { afterEach, expect, it, vi } from "vitest";
vi.mock("../device", () => ({ device: () => ({ kind: "desktop", maxRes: 2160, saveData: false, os: "mac", hdr: true, hw: {} }) }));
vi.mock("../speed", () => ({ currentMbps: () => null, fit: () => "ok" }));
vi.mock("../compat", () => ({ isWebKit: () => false, playPath: () => "direct" }));
import { easy, setConverted } from "../converted";
import { rankForBrowser } from "../rank";
import type { StreamItem } from "../../types";

const item = (hash: string, resolution: number, codec: string, gb: number, score: number, more: Partial<StreamItem> = {}): StreamItem => ({
  hash, title: hash, size: gb * 1e9, seeders: 1, cached: true, owned: false, indexers: [], score,
  release: { resolution, source: "", codec, hdr: [], audio: [], container: "mkv", flags: [] }, ...more,
});
const list = [item("uhd", 2160, "hevc", 87, 900), item("remux", 1080, "avc", 30, 800), item("web", 1080, "avc", 5, 500), item("mine", 1080, "avc", 4, 400, { owned: true }), item("gone", 1080, "avc", 5, 999, { cached: false })];

afterEach(() => setConverted(false));

it("prefers what TorBox starts fastest when it converts everything", () => {
  setConverted(true);
  expect(rankForBrowser(list).map((i) => i.hash)).toEqual(["mine", "web", "remux", "uhd", "gone"]);
  expect([easy(list[2]), easy(list[0]), easy(list[4])]).toEqual([true, false, false]);
});

it("keeps ranking by quality otherwise", () => {
  setConverted(false);
  expect(rankForBrowser(list)[0].hash).toBe("uhd");
  expect(easy(list[2])).toBe(false);
});
