import { describe, expect, it, vi } from "vitest";
import { RemuxSession } from "../remux";

class BufferMock extends EventTarget {
  listeners = new Set<EventListenerOrEventListenerObject>();
  mode: "success" | "error" | "quota" = "success";
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: AddEventListenerOptions | boolean) {
    if (listener) this.listeners.add(listener);
    super.addEventListener(type, listener, options);
  }
  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: EventListenerOptions | boolean) {
    if (listener) this.listeners.delete(listener);
    super.removeEventListener(type, listener, options);
  }
  appendBuffer() {
    if (this.mode === "quota") throw new DOMException("Full", "QuotaExceededError");
    queueMicrotask(() => this.dispatchEvent(new Event(this.mode === "error" ? "error" : "updateend")));
  }
}

describe("SourceBuffer append listener lifetime", () => {
  it("cleans listeners after repeated success, async error and synchronous quota rejection", async () => {
    // Exercise the real append method without constructing a browser MediaSource.
    const append = Reflect.get(RemuxSession.prototype, "append");
    const session = { idle: vi.fn(async () => {}), video: null, pendingSeek: null };
    const sb = new BufferMock();
    const lane = { sb, appended: 0 };
    for (let i = 0; i < 100; i++) await append.call(session, lane, new Uint8Array(4), false);
    expect(sb.listeners.size).toBe(0);
    sb.mode = "error";
    await expect(append.call(session, lane, new Uint8Array(4), false)).rejects.toThrow("SourceBuffer error");
    expect(sb.listeners.size).toBe(0);
    sb.mode = "quota";
    await expect(append.call(session, lane, new Uint8Array(4), false)).rejects.toMatchObject({ name: "QuotaExceededError" });
    expect(sb.listeners.size).toBe(0);
  });
});
