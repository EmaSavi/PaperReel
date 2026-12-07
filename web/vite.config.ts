import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.jpg': 'image/jpeg',
};

/** `npm run dev:sample`: serve web/sample-data at /data instead of web/public/data. */
function sampleData(): Plugin {
  const root = resolve(import.meta.dirname, 'sample-data');
  return {
    name: 'paperreels-sample-data',
    configureServer(server) {
      server.middlewares.use('/data', (req, res, next) => {
        const rel = normalize(decodeURIComponent((req.url ?? '/').split('?')[0])).replace(/^([/\\])+/, '');
        const file = join(root, rel);
        if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        createReadStream(file).pipe(res);
      });
    },
  };
}

/**
 * Hand-written service worker (sw/sw.js): inject the build's asset list + a content version and emit it as
 * `sw.js` next to index.html. Production builds only (`apply: 'build'`).
 */
function serviceWorker(): Plugin {
  const root = import.meta.dirname;
  const pub = (rel: string) => join(root, 'public', rel);
  return {
    name: 'paperreels-sw',
    apply: 'build',
    generateBundle(_opts, bundle) {
      const built = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      const statics = ['manifest.webmanifest', 'favicon.svg', ...(existsSync(pub('icons')) ? readdirSync(pub('icons')).map((f) => `icons/${f}`) : [])].filter((f) => existsSync(pub(f)));
      const hash = createHash('sha1');
      for (const f of [...built].sort()) hash.update(f);
      for (const f of statics) hash.update(readFileSync(pub(f)));
      const version = hash.digest('hex').slice(0, 10);
      const list = [...new Set(['./', 'index.html', ...built.filter((f) => f !== 'sw.js'), ...statics])];
      const src = readFileSync(join(root, 'sw', 'sw.js'), 'utf8').replace('__VERSION__', version).replace('__PRECACHE__', JSON.stringify(list));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: src });
    },
  };
}

const API_PROXY = { '/api': { target: 'http://127.0.0.1:8000', changeOrigin: false } };

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react(), serviceWorker(), ...(mode === 'sample' ? [sampleData()] : [])],
  // /api → FastAPI, so a phone on the LAN talks to the same origin as the app.
  server: { host: true, proxy: API_PROXY },
  preview: { host: true, proxy: API_PROXY },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
}));
