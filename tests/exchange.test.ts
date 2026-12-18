import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import {
  WasapiClient, GET, POST, ApiCall, ApiResponse, ApiExchange,
  addExchangeListener, getCallId,
} from '../src/index';

/**
 * The exchange hook: every request a client makes is reported to its listeners with the resolved URL,
 * the headers actually sent and both bodies, and the response carries a call id that does not show
 * in its data. Runs against a local HTTP server with invented data; no BookHive needed.
 */

// ── A small local server ─────────────────────────────────────────

function startServer(): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/slow') {
        setTimeout(() => { res.writeHead(200); res.end('{}'); }, 3000);
        return;
      }
      if (url.pathname === '/text') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('plain words');
        return;
      }
      if (url.pathname === '/missing') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'not_found' } }));
        return;
      }
      const body = Buffer.concat(chunks).toString('utf8');
      res.writeHead(201, { 'content-type': 'application/json', 'x-trace-id': 'tr-0001' });
      res.end(JSON.stringify({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        echo: body && req.headers['content-type'] === 'application/json' ? JSON.parse(body) : null,
        token: 'tok_invented_0001',
      }));
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

class ItemsApi {
  @POST('/items/:id')
  create(body: { name: string }, pathParams: { id: string }, queryParams?: Record<string, string>): ApiCall<{ token: string }> { return null!; }

  @GET('/missing')
  missing(): ApiCall<unknown> { return null!; }
}

// ── Tests ────────────────────────────────────────────────────────

async function main() {
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`  ✗ ${name}`);
      console.log(`    ${msg}`);
      failed++;
    }
  }

  function assert(condition: boolean, message: string) {
    if (!condition) throw new Error(`Assertion failed: ${message}`);
  }

  const server = await startServer();
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const raw = (headers: Record<string, string> = {}) =>
    new WasapiClient.Builder().setBaseUrl(base).setHeaders(headers).setLogHeaders(false).buildRaw();

  console.log('\n── Exchange hook ──');

  await test('onExchange reports the resolved request, the sent headers and the response', async () => {
    const client = raw({ 'X-Client': 'invented-client' });
    const seen: ApiExchange[] = [];
    client.onExchange(e => seen.push(e));
    const res = await client.execute<{ token: string }>({
      method: 'POST',
      path: '/items/:id',
      pathParams: { id: 'a b' },
      queryParams: { page: '2' },
      headers: { Accept: 'application/json' },
      body: { name: 'Invented item' },
    });
    assert(seen.length === 1, `expected one exchange, got ${seen.length}`);
    const e = seen[0];
    assert(e.request.method === 'POST', `method ${e.request.method}`);
    assert(e.request.url === `${base}/items/a%20b?page=2`, `url ${e.request.url}`);
    assert(e.request.path === '/items/a%20b', `path ${e.request.path}`);
    assert(isDeepStrictEqual(e.request.query, { page: '2' }), `query ${JSON.stringify(e.request.query)}`);
    assert(e.request.headers['X-Client'] === 'invented-client', 'client default header is reported');
    assert(e.request.headers['Accept'] === 'application/json', 'per-request header is reported');
    assert(e.request.headers['Content-Type'] === 'application/json', 'the JSON content type the client added is reported');
    assert(isDeepStrictEqual(e.request.body, { name: 'Invented item' }), 'request body is the value before stringify');
    assert(e.response?.status === 201, `status ${e.response?.status}`);
    assert(e.response?.headers['x-trace-id'] === 'tr-0001', 'response headers are reported');
    assert((e.response?.body as { token: string }).token === 'tok_invented_0001', 'parsed response body');
    assert(e.response?.rawBody === res.rawBody, 'raw body is the same text');
    assert(!Number.isNaN(Date.parse(e.startedAt)) && e.startedAt.endsWith('Z'), `startedAt ${e.startedAt}`);
    assert(e.durationMs >= 0, `durationMs ${e.durationMs}`);
    assert(e.error === undefined, 'no error on a settled response');
    assert(getCallId(res) === e.callId, 'getCallId(response) is the exchange callId');
    assert(new RegExp(`^${process.pid}-\\d+$`).test(e.callId), `callId ${e.callId}`);
  });

  await test('listeners run before execute resolves', async () => {
    const client = raw();
    let calledFirst = false;
    client.onExchange(() => { calledFirst = true; });
    await client.execute({ method: 'GET', path: '/echo' });
    assert(calledFirst, 'listener ran before the await returned');
  });

  await test('call ids are unique across calls and clients', async () => {
    const a = raw();
    const b = raw();
    const ids = [
      getCallId(await a.execute({ method: 'GET', path: '/one' })),
      getCallId(await b.execute({ method: 'GET', path: '/two' })),
      getCallId(await a.execute({ method: 'GET', path: '/three' })),
    ];
    assert(ids.every(Boolean), 'every response has an id');
    assert(new Set(ids).size === 3, `ids are unique: ${ids.join(', ')}`);
  });

  await test('the call id is invisible: JSON, keys and deep equality are unchanged', async () => {
    const res = await raw().execute<unknown>({ method: 'GET', path: '/plain' });
    assert(getCallId(res) !== undefined, 'the response has an id');
    const twin = new ApiResponse(res.status, res.statusText, res.headers, res.ok, res.body, res.rawBody);
    assert(getCallId(twin) === undefined, 'a response built by hand has no id');
    assert(JSON.stringify(res) === JSON.stringify(twin), 'JSON.stringify is the same as an unstamped response');
    assert(isDeepStrictEqual(Object.keys(res), Object.keys(twin)), `keys ${Object.keys(res).join(',')}`);
    assert(isDeepStrictEqual(Reflect.ownKeys(res), Reflect.ownKeys(twin)), 'no extra own keys or symbols');
    assert(isDeepStrictEqual(res, twin), 'deep-equal to an unstamped response');
  });

  await test('a listener that throws never fails the request, and the other listeners still run', async () => {
    const client = raw();
    let second = 0;
    client.onExchange(() => { throw new Error('listener bug'); });
    client.onExchange(() => { second++; });
    const res = await client.execute({ method: 'GET', path: '/ok' });
    assert(res.status === 201, `status ${res.status}`);
    assert(second === 1, 'the second listener ran');
  });

  await test('the unsubscribe function removes a client listener', async () => {
    const client = raw();
    let calls = 0;
    const off = client.onExchange(() => { calls++; });
    await client.execute({ method: 'GET', path: '/a' });
    off();
    await client.execute({ method: 'GET', path: '/b' });
    assert(calls === 1, `called ${calls} times`);
  });

  await test('addExchangeListener sees every client, and stops when removed', async () => {
    const seen: string[] = [];
    const off = addExchangeListener(e => seen.push(e.request.path));
    await raw().execute({ method: 'GET', path: '/first' });
    await raw().execute({ method: 'GET', path: '/second' });
    off();
    await raw().execute({ method: 'GET', path: '/third' });
    assert(isDeepStrictEqual(seen, ['/first', '/second']), `seen ${seen.join(', ')}`);
  });

  await test('a throwing process-wide listener is ignored too', async () => {
    const off = addExchangeListener(() => { throw new Error('global listener bug'); });
    try {
      const res = await raw().execute({ method: 'GET', path: '/ok' });
      assert(res.status === 201, `status ${res.status}`);
    } finally {
      off();
    }
  });

  await test('Builder.setOnExchange wires a listener into decorated calls', async () => {
    const seen: ApiExchange[] = [];
    const api = new WasapiClient.Builder().setBaseUrl(base).setLogHeaders(false).setOnExchange(e => seen.push(e)).build(ItemsApi);
    const res = await api.create({ name: 'Decorated' }, { id: '7' }, { q: 'x' }).getResponse();
    await api.missing().getResponse();
    assert(seen.length === 2, `exchanges ${seen.length}`);
    assert(seen[0].request.path === '/items/7' && seen[0].request.url === `${base}/items/7?q=x`, `first ${seen[0].request.url}`);
    assert(getCallId(res) === seen[0].callId, 'decorated call response carries the id');
    assert(seen[1].response?.status === 404, `second status ${seen[1].response?.status}`);
    assert(isDeepStrictEqual(seen[1].response?.body, { error: { code: 'not_found' } }), 'error body parsed');
  });

  await test('buildRaw with setOnExchange reports raw calls too', async () => {
    let n = 0;
    const client = new WasapiClient.Builder().setBaseUrl(base).setLogHeaders(false).setOnExchange(() => { n++; }).buildRaw();
    await client.execute({ method: 'GET', path: '/x' });
    assert(n === 1, `called ${n} times`);
  });

  await test('a non-JSON response reports body null and the raw text', async () => {
    const client = raw();
    const seen: ApiExchange[] = [];
    client.onExchange(e => seen.push(e));
    await client.execute({ method: 'GET', path: '/text' });
    assert(seen[0].response?.body === null, 'body is null');
    assert(seen[0].response?.rawBody === 'plain words', `raw ${seen[0].response?.rawBody}`);
    assert(seen[0].request.body === undefined && !('body' in seen[0].request), 'a GET reports no request body');
    assert(!('query' in seen[0].request), 'no query when none was given');
  });

  await test('a FormData body is reported as [form-data]', async () => {
    const client = raw();
    const seen: ApiExchange[] = [];
    client.onExchange(e => seen.push(e));
    const form = new FormData();
    form.append('field', 'value');
    await client.execute({ method: 'POST', path: '/upload', formData: form });
    assert(seen[0].request.body === '[form-data]', `body ${String(seen[0].request.body)}`);
  });

  await test('a network error still reaches the listener, then execute rejects', async () => {
    const dead = new WasapiClient.Builder().setBaseUrl('http://127.0.0.1:1').setLogHeaders(false).buildRaw();
    const seen: ApiExchange[] = [];
    dead.onExchange(e => seen.push(e));
    let rejected = false;
    try {
      await dead.execute({ method: 'GET', path: '/nowhere' });
    } catch {
      rejected = true;
    }
    assert(rejected, 'execute rejected');
    assert(seen.length === 1, `exchanges ${seen.length}`);
    assert(seen[0].response === undefined, 'no response');
    assert(typeof seen[0].error?.message === 'string' && seen[0].error.message.length > 0, `error ${JSON.stringify(seen[0].error)}`);
  });

  await test('a timeout reaches the listener as a WasapiException, then execute rejects with it', async () => {
    const client = new WasapiClient.Builder().setBaseUrl(base).setTimeout(0.3).setLogHeaders(false).buildRaw();
    const seen: ApiExchange[] = [];
    client.onExchange(e => seen.push(e));
    let message = '';
    try {
      await client.execute({ method: 'GET', path: '/slow' });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    assert(/timed out/.test(message), `rejected with ${message}`);
    assert(seen[0]?.error?.name === 'WasapiException', `error name ${seen[0]?.error?.name}`);
    assert(/timed out/.test(seen[0]?.error?.message ?? ''), `error message ${seen[0]?.error?.message}`);
  });

  await test('getCallId of something that is not a stamped response is undefined', async () => {
    assert(getCallId(null as unknown as ApiResponse<unknown>) === undefined, 'null');
    assert(getCallId({} as ApiResponse<unknown>) === undefined, 'plain object');
  });

  await new Promise<void>(resolve => server.close(() => resolve()));

  console.log(`\n── Results: ${passed} passed, ${failed} failed ──\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
