import { beforeEach, describe, expect, it, vi } from 'vitest';
const fake = vi.hoisted(() => ({ engines: [] as any[], native: {} as any }));
vi.mock('../compat', () => ({ isWebKit: () => false }));
vi.mock('../device', () => ({ lowMemory: () => true }));
vi.mock('@vidstack/react', () => ({ VideoProviderLoader: class {
  async load() { return fake.native; }
} }));
vi.mock('shaka-player', () => {
  class Engine {
    static isBrowserSupported = () => true;
    configure = vi.fn(); attach = vi.fn(async () => {}); load = vi.fn(async () => {});
    destroy = vi.fn(async () => {}); selectAudioTrack = vi.fn();
    getAudioTracks = () => [{ label: 'French', language: 'fr', active: true }];
    handlers = new Map<string, Function>();
    addEventListener = (name: string, fn: Function) => this.handlers.set(name, fn);
    constructor() { fake.engines.push(this); }
  }
  return { default: { Player: Engine, polyfill: { installAll: vi.fn() }, util: { Error: { Severity: { CRITICAL: 2 } } } } };
});
import { shakaSource, ShakaProviderLoader, shakaConfig, type ShakaAudioBridge } from '../shaka';

beforeEach(() => { fake.engines.length = 0; fake.native = { video: {} }; });
describe('Shaka provider lifecycle', () => {
  it('claims only explicitly routed sources and bounds mobile buffering', () => {
    const loader = new ShakaProviderLoader();
    expect(loader.canPlay({ src: 'blob:remux', type: 'video/mp4' })).toBe(false);
    expect(loader.canPlay(shakaSource('cdn'))).toBe(true);
    expect(shakaConfig(true).streaming.bufferingGoal).toBeLessThan(shakaConfig(false).streaming.bufferingGoal);
    expect(shakaConfig(true).streaming.segmentPrefetchLimit).toBe(0);
  });
  it('passes signed CDN URL unchanged, bridges audio and destroys the engine', async () => {
    const notify = vi.fn();
    const provider = await new ShakaProviderLoader().load({ notify } as any);
    const audio = vi.fn();
    (provider as typeof provider & ShakaAudioBridge).watchAudio(audio);
    await provider.loadSource(shakaSource('https://cdn.example/movie.m3u8?signature=opaque'));
    const engine = fake.engines[0];
    expect(engine.load).toHaveBeenCalledWith('https://cdn.example/movie.m3u8?signature=opaque');
    expect(engine.attach).toHaveBeenCalledWith(fake.native.video);
    expect(audio).toHaveBeenLastCalledWith([{ label: 'French', lang: 'fr', selected: true }]);
    (provider as typeof provider & ShakaAudioBridge).selectAudio(0);
    expect(engine.selectAudioTrack).toHaveBeenCalled();
    fake.native.destroy();
    expect(engine.destroy).toHaveBeenCalledOnce();
    engine.handlers.get('error')({ detail: { severity: 2 } });
    expect(notify).not.toHaveBeenCalled();
  });
  it('reports only critical errors without leaking provider URLs or details', async () => {
    const notify = vi.fn();
    const provider = await new ShakaProviderLoader().load({ notify } as any);
    await provider.loadSource(shakaSource('cdn'));
    const error = fake.engines[0].handlers.get('error');
    error({ detail: { severity: 1 } });
    expect(notify).not.toHaveBeenCalled();
    error({ detail: { severity: 2, data: ['private-url'] } });
    expect(notify).toHaveBeenCalledWith('error', { code: 4, message: 'Shaka could not play this source' });
  });
  it('does not attach after disposal during the lazy import', async () => {
    const provider = await new ShakaProviderLoader().load({ notify: vi.fn() } as any);
    const pending = provider.loadSource(shakaSource('cdn'));
    fake.native.destroy();
    await pending;
    expect(fake.engines).toHaveLength(0);
  });
});
