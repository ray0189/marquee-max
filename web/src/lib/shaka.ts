import type shaka from "shaka-player";
import { VideoProviderLoader, type MediaContext, type Src } from '@vidstack/react';
import { isWebKit } from './compat';
import { lowMemory } from './device';

// A private source type routes through our loader before Vidstack's built-in loaders.
export const SHAKA_MIME = 'video/marquee-shaka';
// Vidstack checks URL extensions before custom loaders, so hide the URL only
// inside source selection. The network engine always receives the original URL.
export const shakaSource = (url: string) => ({ src: `marquee-shaka:${encodeURIComponent(url)}!`, type: SHAKA_MIME });
const sourceUrl = (src: Src) => decodeURIComponent(String(src.src).slice('marquee-shaka:'.length, -1));
export type ShakaAudio = { label: string; lang: string; selected: boolean };
export interface ShakaAudioBridge {
  watchAudio: (listener: (tracks: ShakaAudio[]) => void) => void;
  selectAudio: (index: number) => void;
}

export function shakaConfig(small: boolean, nativeHls = false) {
  return {
    streaming: {
      // Bound the time window for high bitrate remuxes. Decoding stays in the browser.
      bufferingGoal: small ? 15 : 30,
      bufferBehind: small ? 5 : 10,
      rebufferingGoal: 2,
      segmentPrefetchLimit: 0,
      preferNativeHls: nativeHls, // iOS/Safari native HLS, including AirPlay
      retryParameters: { maxAttempts: 4, baseDelay: 500, backoffFactor: 2, fuzzFactor: 0.5, timeout: 30000 },
    },
  };
}

export class ShakaProviderLoader extends VideoProviderLoader {
  canPlay(src: Src) { return src.type === SHAKA_MIME; }

  async load(ctx: MediaContext) {
    // Reuse the native video adapter: controls, text tracks, PiP, fullscreen and events
    // continue to use the same HTMLVideoElement and Vidstack state.
    const provider = await super.load(ctx);
    let engine: shaka.Player | null = null;
    let disposed = false;
    let generation = 0;
    let listener: ((tracks: ShakaAudio[]) => void) | undefined;
    const syncAudio = () => listener?.((engine?.getAudioTracks() ?? []).map(t => ({
      label: t.label || t.language.toUpperCase(), lang: t.language, selected: t.active,
    })));
    Object.assign(provider, {
      watchAudio: (fn: typeof listener) => { listener = fn; syncAudio(); },
      selectAudio: (index: number) => {
        const track = engine?.getAudioTracks()[index];
        if (track) { engine?.selectAudioTrack(track); syncAudio(); }
      },
    } satisfies ShakaAudioBridge);
    const report = () => {
      if (!disposed) ctx.notify('error', { code: 4, message: 'Shaka could not play this source' });
    };
    provider.loadSource = async (src) => {
      const run = ++generation;
      try {
        const { default: shaka } = await import('shaka-player');
        if (disposed || run !== generation) return;
        shaka.polyfill.installAll();
        if (!shaka.Player.isBrowserSupported()) return report();
        if (engine) await engine.destroy();
        if (disposed || run !== generation) return;
        const active = engine = new shaka.Player();
        active.configure(shakaConfig(lowMemory(), isWebKit()));
        active.addEventListener('error', (event: Event) => {
          const detail = (event as CustomEvent<shaka.util.Error>).detail;
          if (run === generation && detail?.severity === shaka.util.Error.Severity.CRITICAL) report();
        });
        active.addEventListener('trackschanged', syncAudio);
        active.addEventListener('audiotrackschanged', syncAudio);
        active.addEventListener('variantchanged', syncAudio);
        await active.attach(provider.video);
        if (disposed || run !== generation) return;
        provider.currentSrc = { src: String(src.src), type: src.type };
        // Pass CDN URLs unchanged. Never attach application sessions or TorBox credentials.
        await active.load(sourceUrl(src));
        if (!disposed && run === generation) syncAudio();
      } catch {
        if (!disposed && run === generation) report();
      }
    };
    Object.assign(provider, { destroy: () => {
      disposed = true;
      generation++;
      listener = undefined;
      const old = engine;
      engine = null;
      void old?.destroy().catch(() => undefined);
    } });
    return provider;
  }
}
