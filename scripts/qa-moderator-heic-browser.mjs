// Optional Windows real-browser HEIC smoke: npm ci, then node scripts/qa-moderator-heic-browser.mjs
// Uses Edge (override EDGE_BINARY), a fresh temporary browser profile, and a localhost-only
// harness with the real Worker's admin CSP. No production requests, uploads, or emails.
// Downloads only the public, commit-pinned libheif examples/example.heic fixture below;
// verifies its SHA-256 and saves source/result under ignored .generated/. The converter
// is the real SRI-pinned CDN module in admin/photo-upload.js, not a mocked decoder.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWorker } from '../worker/index.js';
import { inspectJpeg } from '../worker/media.js';

const root = path.resolve(import.meta.dirname, '..');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const generated = path.join(root, '.generated');
await mkdir(generated, { recursive: true });
const fixtureUrl = 'https://raw.githubusercontent.com/strukturag/libheif/12a259a5882dd99d45ec5fc77e296a3b620d1e2e/examples/example.heic';
const fixtureResponse = await fetch(fixtureUrl, { signal: AbortSignal.timeout(30000) });
assert.equal(fixtureResponse.status, 200);
const fixture = Buffer.from(await fixtureResponse.arrayBuffer());
assert.equal(fixture.length, 718114);
assert.equal(createHash('sha256').update(fixture).digest('hex'), '7f8b363e4936c0666a25f64f3a92fda10bd8e5453be4592530b65a55dd98f3f2');
await writeFile(path.join(generated, 'heic-smoke-source.heic'), fixture);
console.log(JSON.stringify({ fixtureUrl, bytes: fixture.length, sha256: createHash('sha256').update(fixture).digest('hex') }));
const profile = await mkdtemp(path.join(tmpdir(), 'davis-real-heic-'));
const worker = createWorker({ authenticate: async () => ({ email: 'fixture@example.org' }) });
let inspected;
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
    if (url.pathname === '/fixture.heic') { response.writeHead(200, { 'Content-Type': 'image/heic' }); response.end(fixture); return; }
    if (url.pathname === '/api/admin/qa/inspect') {
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      inspected = { ...inspectJpeg(bytes), size: bytes.length, contentType: request.headers['content-type'] };
      assert.ok(bytes.length <= 350 * 1024);
      await writeFile(path.join(generated, 'heic-smoke-result.jpg'), bytes);
      response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(inspected)); return;
    }
    const result = await worker.fetch(new Request(`http://${request.headers.host}${request.url}`), {
      ASSETS: { fetch: async (assetRequest) => {
        const pathname = new URL(assetRequest.url).pathname;
        if (pathname === '/admin/') return new Response('<!doctype html><title>Real HEIC smoke</title><script src="/admin/photo-upload.js"></script>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        if (pathname === '/admin/photo-upload.js') return new Response(await readFile(path.join(root, 'admin/photo-upload.js')), { headers: { 'Content-Type': 'text/javascript' } });
        return new Response('Not found', { status: 404 });
      } },
    });
    response.writeHead(result.status, Object.fromEntries(result.headers)); response.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) { response.writeHead(500, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ error: error.message })); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const headerResponse = await fetch(`${origin}/admin/`);
const csp = headerResponse.headers.get('Content-Security-Policy');
assert.ok(csp.includes("'wasm-unsafe-eval'") && !csp.includes("'unsafe-eval'"));
console.log(JSON.stringify({ adminCsp: csp }));
const browser = spawn(process.env.EDGE_BINARY || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let socket;
try {
  let port;
  for (let retry = 0; retry < 100 && !port; retry++) {
    try { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); } catch { await delay(100); }
  }
  assert.ok(port);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  const errors = [];
  const converterRequests = [];
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Network.requestWillBeSent' && message.params.request.url.includes('heic-to@1.5.2')) converterRequests.push(message.params.request.url);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && ['error','warning'].includes(message.params.type)) errors.push(message.params.args.map(arg=>arg.value||arg.description).join(' '));
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') errors.push(message.params.entry.text);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject, timer } = pending.get(message.id); pending.delete(message.id); clearTimeout(timer);
      message.error ? reject(new Error(message.error.message)) : resolve(message.result);
    }
  };
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId; const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 120000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  await command('Page.enable'); await command('Runtime.enable'); await command('Log.enable'); await command('Network.enable');
  await command('Page.addScriptToEvaluateOnNewDocument', { source: "window.__violations=[];document.addEventListener('securitypolicyviolation',event=>window.__violations.push({blockedURI:event.blockedURI,directive:event.effectiveDirective,sourceFile:event.sourceFile,lineNumber:event.lineNumber}));" });
  await command('Page.navigate', { url: `${origin}/admin/` });
  for (let retry = 0; retry < 100; retry++) { if (await evaluate('Boolean(window.ModeratorPhotos)')) break; await delay(50); }
  const result = await evaluate(`(async()=>{
    try {
      const response=await fetch('/fixture.heic'); const file=new File([await response.blob()],'public-libheif-example.heic',{type:'image/heic'});
      const started=performance.now(); const output=await window.ModeratorPhotos.prepare(file);
      const inspected=await fetch('/api/admin/qa/inspect',{method:'POST',headers:{'Content-Type':'image/jpeg'},body:output.blob});
      const script=[...document.scripts].find(x=>x.src.includes('heic-to@'));
      return {ok:inspected.ok,inspection:await inspected.json(),width:output.width,height:output.height,size:output.blob.size,elapsedMs:Math.round(performance.now()-started),converterLoaded:typeof window.HeicTo==='function',violations:window.__violations,converterScript:script?.src,integrity:script?.integrity,scriptType:script?.type};
    } catch(error){return {ok:false,error:error?.message||String(error),stack:error?.stack,violations:window.__violations,converterLoaded:typeof window.HeicTo==='function'};}
  })()`);
  console.log(JSON.stringify({ result, browserErrors: errors, converterRequests }));
  assert.equal(result.ok, true);
  assert.equal(result.converterLoaded, true, 'The actual pinned converter must have run (not native or mocked decoding)');
  assert.deepEqual(result.violations, []);
  assert.deepEqual(errors, []);
  assert.equal(result.scriptType, 'module');
  assert.match(result.integrity, /^sha384-/);
  assert.equal(converterRequests.length, 1, 'The namespace import must reuse the integrity-checked module, not refetch it');
  assert.ok(inspected && inspected.width <= 2048 && inspected.height <= 2048 && inspected.size <= 350 * 1024);
} finally {
  if (socket) socket.close(); browser.kill(); server.close(); await delay(500);
  if (profile.startsWith(path.join(tmpdir(), 'davis-real-heic-'))) await rm(profile, { recursive: true, force: true }).catch(() => {});
}

