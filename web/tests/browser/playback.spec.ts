import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/play') {
      const mode = route.request().postDataJSON().mode;
      await route.fulfill({ json: {
        mode, url: '/__playback_test__/movie.m3u8?cdn_signature=fixture', mime: 'application/x-mpegURL',
        file: { name: 'fixture.mp4', size: 1000000 }, audios: [],
        hints: { container: 'mkv', codec: 'hevc', audio: ['truehd'], hdr: ['DV'] },
      } });
    } else await route.fulfill({ json: url.pathname.includes('subtitles') ? [] : {} });
  });
});

test('Shaka CDN HLS: resume, repeated seeking, controls, history and cleanup', async ({ page }) => {
  await page.addInitScript(() => {
    if (location.protocol === 'http:') localStorage.setItem('mq_session', 'fixture-session');
  });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const mediaRequests: string[] = [];
  page.on('request', r => { if (r.url().includes('__playback_test__/')) {
    mediaRequests.push(r.url());
    expect(r.headers()['x-mq-session']).toBeUndefined();
    expect(r.headers()['authorization']).toBeUndefined();
  } });
  await page.goto('/tests/browser/index.html?resume=8');
  const video = page.locator('video');
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(8);
  await expect(page.locator('[data-playback-engine]')).toHaveAttribute('data-playback-engine', 'shaka');
  for (const target of [24, 4, 18]) {
    await video.evaluate((v, t) => { v.currentTime = t; }, target);
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(target);
    await expect.poll(() => video.evaluate(v => v.readyState)).toBeGreaterThanOrEqual(3);
    // A browser may pause during a programmatic seek; exercise the real resume control.
    if (await video.evaluate(v => v.paused)) await page.getByRole('button', { name: 'Play', exact: true }).first().click();
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(target + 0.2);
  }
  await page.getByRole('button', { name: 'Pause', exact: true }).first().click();
  await expect.poll(() => video.evaluate(v => v.paused)).toBe(true);
  await page.getByRole('button', { name: 'Play', exact: true }).first().click();
  await video.evaluate(v => { v.playbackRate = 1.5; });
  await expect.poll(() => video.evaluate(v => v.playbackRate)).toBe(1.5);
  const history = page.waitForRequest(r => r.url().endsWith('/api/history') && r.method() === 'PUT');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect((await history).postDataJSON().position).toBeGreaterThan(0);
  expect(mediaRequests.some(u => u.includes('cdn_signature=fixture'))).toBe(true);
  expect(mediaRequests.some(u => u.includes('/api/'))).toBe(false);
  await page.goto('about:blank');
  expect(errors).toEqual([]);
});

test('failed Shaka import falls back to existing playback engine', async ({ page }) => {
  await page.route(/shaka-player/, route => route.abort());
  await page.goto('/tests/browser/index.html?resume=10');
  await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(10);
  await expect(page.locator('[data-playback-engine]')).toHaveAttribute('data-playback-engine', 'legacy');
});

test('manifest audio switching and external subtitle selection/sync', async ({ page }) => {
  const playCalls: string[] = [];
  await page.route('**/api/play', async route => {
    playCalls.push(route.request().postData() || '');
    await route.fulfill({ json: { mode: 'hls', url: '/__playback_test__/multi.m3u8', mime: 'application/x-mpegURL', file: { name: 'multi.mp4', size: 1 }, audios: [], hints: { container: 'mkv', codec: 'hevc', audio: ['truehd'], hdr: ['DV'] } } });
  });
  await page.route('**/api/subtitles/**', route => route.fulfill({ json: [{ id: 'en', label: 'English fixture', lang: 'en', url: '/captions.vtt?fixture=1' }] }));
  await page.route('**/captions.vtt?*', route => route.fulfill({ contentType: 'text/vtt', body: 'WEBVTT\n\n00:00.000 --> 00:35.000\nFixture subtitles\n' }));
  await page.goto('/tests/browser/index.html');
  const video = page.locator('video');
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(0.5);
  await page.getByRole('button', { name: 'Audio', exact: true }).click();
  await expect(page.getByRole('button', { name: 'French', exact: true })).toBeVisible();
  const callsBefore = playCalls.length;
  await page.getByRole('button', { name: 'French', exact: true }).click();
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(1);
  expect(playCalls.length).toBe(callsBefore); // select manifest audio in place
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Subtitles', exact: true }).click();
  await page.getByRole('button', { name: 'English fixture', exact: true }).click();
  await expect(page.locator('[data-part="cue"]')).toContainText('Fixture subtitles');
  const shifted = page.waitForRequest(r => r.url().includes('shift=0.5'));
  await page.getByRole('button', { name: '+0.5s', exact: true }).click();
  await shifted;
  await expect(page.locator('[data-part="cue"]')).toContainText('Fixture subtitles');
});


test('compatible MP4 stays on the original CDN file without requesting TorBox HLS', async ({ page }) => {
  const modes: string[] = [];
  await page.route('**/api/play', async route => {
    const mode = route.request().postDataJSON().mode;
    modes.push(mode);
    await route.fulfill({ json: {
      mode, url: '/__playback_test__/native.mp4?signature=opaque', mime: 'video/mp4',
      file: { name: 'native.mp4', size: 1000000 },
      hints: { container: 'mp4', codec: 'avc', audio: ['aac'], hdr: [] },
    } });
  });
  await page.goto('/tests/browser/index.html?resume=8');
  const video = page.locator('video');
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(8);
  await expect(page.locator('[data-playback-engine]')).toHaveAttribute('data-playback-engine', 'shaka');
  await video.evaluate(v => { v.currentTime = 25; });
  await expect.poll(() => video.evaluate(v => v.readyState)).toBeGreaterThanOrEqual(3);
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(25);
  expect(modes).toEqual(['direct']);
});
