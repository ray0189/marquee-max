import { mergeConfig } from 'vite';
import config from './vite.config';
// Serve generated media statically (MPEG-TS is not TypeScript); never bundle it.
export default mergeConfig(config, { publicDir: 'tests/browser/fixtures' });
