/**
 * Loopback Bun server for the connection-loss browser checks: serves the built `dist/` shell and the synthetic v1 fixtures,
 * and lets a test switch failure modes at runtime through `/__fixture/<mode>`. Real connection refusal is produced by stopping
 * this process. No live service is contacted.
 *
 * Usage: bun --no-install scripts/connection-fixture.mjs [PORT=4190] [SCENARIO=populated]
 * Modes:  up | health503 (plain text, health only) | slow503 (the same after 1.5 s) | all503 (plain text, every API route) | health401 | health403 | health500
 *         sessions503 (Hub JSON 503 on the sessions reads only: one producer failing) | stats (JSON counters)
 */
import path from 'node:path';
import { SCENARIOS, createFixtureFetch } from '../packages/client/fixtures/index.ts';

const [, , portArg = '4190', scenario = 'populated'] = process.argv;
if (!/^[1-9][0-9]{0,4}$/.test(portArg) || !Object.hasOwn(SCENARIOS, scenario)) { console.error('Usage: connection-fixture.mjs [PORT] [SCENARIO]'); process.exit(2); }
const dist = path.resolve(import.meta.dir, '../dist');
const api = createFixtureFetch(scenario);
const text = (status) => new Response('upstream unavailable', { status, headers: { 'content-type': 'text/plain', 'Cache-Control': 'no-store' } });
let mode = 'up';
/** Counters the browser check reads: probes seen, probes in flight now and the most that ever overlapped. */
const stats = { health: 0, healthActive: 0, healthMaxParallel: 0, events: 0 };

const server = Bun.serve({
  hostname: '127.0.0.1', port: Number(portArg), idleTimeout: 30,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/__fixture/')) {
      const next = url.pathname.slice('/__fixture/'.length);
      if (next === 'stats') return Response.json({ mode, ...stats });
      mode = next;
      return Response.json({ mode });
    }
    if (url.pathname.startsWith('/api/')) {
      const health = url.pathname === '/api/v1/health';
      if (health) {
        stats.health += 1; stats.healthActive += 1; stats.healthMaxParallel = Math.max(stats.healthMaxParallel, stats.healthActive);
        // A little latency makes accidental parallel probes observable.
        await new Promise(resolve => setTimeout(resolve, mode === 'slow503' ? 1500 : 60));
        stats.healthActive -= 1;
      }
      if (url.pathname === '/api/v1/events') stats.events += 1;
      if (mode === 'all503') return text(503);
      if (health && (mode === 'health503' || mode === 'slow503')) return text(503);
      if (health && mode === 'health401') return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } });
      if (health && mode === 'health403') return new Response('forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      if (health && mode === 'health500') return text(500);
      if (mode === 'sessions503' && /^\/api\/v1\/sessions/.test(url.pathname)) {
        return Response.json({ error: { code: 'source_unavailable', message: 'The source is temporarily unavailable.', retryable: true } }, { status: 503 });
      }
      return api(request);
    }
    // Static shell: a built asset, or the document for any application route.
    const file = Bun.file(path.join(dist, path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, '')));
    if (url.pathname !== '/' && await file.exists() && !(await file.stat()).isDirectory()) return new Response(file);
    return new Response(Bun.file(path.join(dist, 'index.html')), { headers: { 'content-type': 'text/html' } });
  },
});
console.log(`connection fixture (${scenario}) at ${server.url}`);
