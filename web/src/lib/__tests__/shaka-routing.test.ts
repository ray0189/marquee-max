import { describe, expect, it } from 'vitest';
import { isHLSSrc, isDASHSrc, isVideoSrc } from '@vidstack/react';
import { shakaSource, ShakaProviderLoader } from '../shaka';
describe('Shaka loader precedence', () => {
  it.each(['https://cdn.example/movie.m3u8', 'https://cdn.example/movie.m3u8?signature=abc', 'https://cdn.example/movie.mpd', 'https://cdn.example/movie.mp4'])('routes %s through the custom loader', url => {
    const src = shakaSource(url);
    expect(isHLSSrc(src)).toBe(false);
    expect(isDASHSrc(src)).toBe(false);
    expect(isVideoSrc(src)).toBe(false);
    expect(new ShakaProviderLoader().canPlay(src)).toBe(true);
  });
});
