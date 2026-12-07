import { mergeConfig } from 'vite';
import config from './vite.config';
// Test-only static media and isolated API. Never included in a production build.
export default mergeConfig(config, {
  publicDir: 'tests/browser/fixtures',
  plugins: [{
    name: 'isolated-playback-fixture-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next();
        const chunks: Buffer[] = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
          const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
          const reply = req.url === '/api/play' ? {
            mode: body.mode, url: '/__playback_test__/native.mp4', mime: 'video/mp4',
            file: { name: 'native.mp4', size: 1000000 },
            hints: { container: 'mp4', codec: 'avc', audio: ['aac'], hdr: [] },
          } : req.url?.startsWith('/api/subtitles/') ? [] : {};
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(reply));
        });
      });
    },
  }],
});
