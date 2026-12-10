import { defineConfig, loadEnv, type Plugin, type PreviewServer, type ViteDevServer } from 'vite';
import { loadTwelveData, TwelveDataError } from './server/twelve-data.ts';
import { isInterval } from './src/market.ts';

function localGoldFeed(key: string | undefined): Plugin {
  const loopback = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
  const install = (server: ViteDevServer | PreviewServer) => {
    const { host } = 'watcher' in server ? server.config.server : server.config.preview;
    if (typeof host !== 'string' || !loopback.has(host)) return;
    server.middlewares.use((request, response, next) => {
      const [path, query] = (request.url ?? '').split('?', 2);
      if (path !== '/api/twelve-data/xauusd') return next();

      const send = (status: number, payload: unknown) => {
        if (response.destroyed) return;
        response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify(payload));
      };
      const hostname = request.headers.host?.replace(/:\d+$/, '');
      const origin = request.headers.origin;
      if (request.method !== 'GET' || !hostname || !loopback.has(hostname) || request.headers['x-tradingfew-local'] !== '1'
        || (origin && origin !== `http://${request.headers.host}`)) {
        return send(403, { error: 'Use the Twelve Data feed from the local TradingFew app.' });
      }
      const interval = new URLSearchParams(query).get('interval');
      if (!isInterval(interval)) return send(400, { error: 'The gold chart timeframe is unsupported.' });
      if (!key) return send(503, { error: 'Set TWELVE_DATA_API_KEY in .env.local, then restart TradingFew.' });
      const requestScope = new AbortController();
      response.once('close', () => requestScope.abort());
      void loadTwelveData(key, interval, requestScope.signal)
        .then(snapshot => send(200, snapshot))
        .catch(error => {
          if (error instanceof TwelveDataError) send(error.status, { error: error.message });
          else send(502, { error: 'TradingFew could not read the Twelve Data response. Try again.' });
        });
    });
  };
  return { name: 'tradingfew-local-gold-feed', configureServer: install, configurePreviewServer: install };
}

export default defineConfig(({ mode }) => ({
  build: { license: { fileName: 'third-party-licenses.md' } },
  plugins: [localGoldFeed(loadEnv(mode, process.cwd(), 'TWELVE_DATA_').TWELVE_DATA_API_KEY?.trim())],
}));
