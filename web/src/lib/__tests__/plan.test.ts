import { beforeEach, describe, expect, it, vi } from "vitest";
const open = vi.hoisted(() => vi.fn());
vi.mock("../remux", () => ({ RemuxSession: { open }, RemuxUnsupported: class extends Error {}, remuxSupported: () => true }));
vi.mock("../device", () => ({ device: () => ({ browser: "chrome", hevc: true, label: "Chrome" }) }));
import { SourceUnreachable } from "../failure";
import { RemuxUnsupported } from "../remux";
import { planFile } from "../plan";
import type { PlayResult } from "../../types";
const file = { url: "https://cdn.example/film.mp4", hints: { container: "mp4", codec: "avc", audio: ["aac"], hdr: [] } } as unknown as PlayResult;
describe("Marquee Max playback routing", () => {
  beforeEach(() => { open.mockReset(); });
  it("starts native MP4 immediately without downloading a remux index", async () => {
    expect(await planFile(file, 42, "en")).toMatchObject({ stage: "direct", src: file.url });
    expect(open).not.toHaveBeenCalled();
  });
  it("can remux the same file at the saved position after native playback fails", async () => {
    const session = { container: "mp4", allAudio: [], audios: [], src: "blob:remux", destroy: vi.fn() };
    open.mockResolvedValue(session);
    expect(await planFile(file, 42, "en", { forceRemux: true })).toMatchObject({ stage: "remux", src: "blob:remux" });
    expect(open).toHaveBeenCalledWith(file.url, 42, "en");
    expect(session.destroy).not.toHaveBeenCalled();
  });
  it("keeps incompatible audio/container on a browser remux when available", async () => {
    const session = { container: "mkv", allAudio: [{ codec: "truehd", decodable: true }], audios: [{ codec: "truehd", copy: false }], audioIndex: 0, src: file.url, destroy: vi.fn() };
    open.mockResolvedValue(session);
    const source = { ...file, hints: { ...file.hints, container: "mkv", audio: ["truehd"] } } as PlayResult;
    expect(await planFile(source, 0, "en")).toMatchObject({ stage: "remux", session });
  });
  it("does not turn an unreachable original file into a transcode", async () => {
    open.mockRejectedValue(new SourceUnreachable("offline"));
    const source = { ...file, hints: { ...file.hints, container: "mkv" } };
    await expect(planFile(source, 0, "en")).rejects.toBeInstanceOf(SourceUnreachable);
  });
  it("retains TorBox HLS for unsupported media", async () => {
    open.mockRejectedValue(new RemuxUnsupported("unsupported video"));
    const source = { ...file, hints: { ...file.hints, container: "mkv" } };
    expect(await planFile(source, 0, "en")).toMatchObject({ stage: "hls" });
  });
});
