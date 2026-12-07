// Remux harness: runs the app's own web/src/lib/remux.ts on the synthetic clips and reports to serve.py.
// From web/:  ./node_modules/.bin/vite --config ../tools/bench/harness/vite.config.mjs
import { fileURLToPath } from "node:url";
const here = fileURLToPath(new URL(".", import.meta.url));
const web = fileURLToPath(new URL("../../../web/", import.meta.url));
export default {
  root: here,
  logLevel: "warn",
  resolve: { alias: { react: web + "node_modules/react", "react-dom": web + "node_modules/react-dom", "@vidstack/react": web + "node_modules/@vidstack/react" } },
  server: { host: "127.0.0.1", port: 5199, strictPort: true, fs: { allow: [here, web] },
    proxy: { "/media": "http://127.0.0.1:8099", "/result": "http://127.0.0.1:8099", "/live-config.json": "http://127.0.0.1:8099", "/api": "http://127.0.0.1:8080" } },
};
