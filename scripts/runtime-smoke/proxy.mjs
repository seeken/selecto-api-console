import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

// Test transport only: keep browser requests same-origin and serve this checkout's
// built assets, including the asset URLs used by Perl's embedded console page.
export async function consoleProxy(origin, dist) {
  const upstream = new URL(origin);
  if (!['127.0.0.1', '[::1]', 'localhost'].includes(upstream.hostname) ||
      upstream.protocol !== 'http:' || upstream.username || upstream.password ||
      upstream.pathname !== '/' || upstream.search || upstream.hash) {
    throw new Error('Smoke hosts must be credential-free loopback HTTP origins.');
  }
  const assets = new Set(['index.html', 'selecto-api-console.js', 'selecto-api-console.css']);
  const server = http.createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const prefix = ['/__console/', '/selecto-api-console/'].find(p => path.startsWith(p));
    const asset = prefix && path.slice(prefix.length);
    if (prefix && assets.has(asset)) {
      try {
        const body = await readFile(resolve(dist, asset));
        response.writeHead(200, {'content-type': asset.endsWith('.js') ? 'text/javascript' : asset.endsWith('.css') ? 'text/css' : 'text/html', 'cache-control': 'no-store'}).end(body);
      } catch { response.writeHead(500).end('Build the console before running smoke tests.'); }
      return;
    }
    const target = http.request(upstream, {method: request.method, path: request.url, headers: request.headers}, reply => {
      response.writeHead(reply.statusCode, reply.headers); reply.pipe(response);
    });
    target.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end('Smoke host unavailable.'); });
    request.on('aborted', () => target.destroy());
    response.on('close', () => { if (!response.writableFinished) target.destroy(); });
    request.pipe(target);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => {server.close(resolve); server.closeIdleConnections();})};
}
