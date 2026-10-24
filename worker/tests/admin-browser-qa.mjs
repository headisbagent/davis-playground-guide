// Optional real-browser moderator regression check. Run on Windows with Edge:
// node worker/tests/admin-browser-qa.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '../..');
const profile = await mkdtemp(path.join(tmpdir(), 'davis-admin-qa-'));
const edge = process.env.EDGE_BINARY || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let mode = 'normal';
let decisions = 0;
let reviewed = false;
let stale = false;
const injection = '<img src=x onerror="window.__xss=true">';
function item() {
  return { id: '11111111-1111-4111-8111-111111111111', kind: 'edit', targetId: 'one', baseVersion: 1,
    changes: { name: injection, equipment: { slides: 4 } }, notes: injection, reason: injection,
    status: mode === 'history' ? 'approved' : 'pending', createdAt: '2026-10-24T00:00:00Z',
    current: { name: injection, equipment: { slides: mode === 'history' ? 9 : 3 }, version: stale ? 2 : 1, catalogStatus: 'active' },
    before: { equipment: { slides: 3 } }, after: { name: injection, equipment: { slides: 4 } },
    decidedAt: '2026-10-24T00:10:00Z', decidedBy: 'owner@example.org' };
}
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const reply = (status, body, contentType = 'application/json') => { response.writeHead(status, { 'Content-Type': contentType }); response.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    if (url.pathname === '/api/admin/session') return mode === 'login-html' ? reply(200, '<html>Sign in</html>', 'text/html') : reply(200, { email: 'owner@example.org' });
    if (url.pathname === '/api/admin/submissions') {
      if (mode === 'reload-fail' && reviewed) return reply(500, { error: 'Temporary queue failure' });
      return reply(200, { submissions: reviewed ? [] : [item()] });
    }
    if (url.pathname.endsWith('/approve') || url.pathname.endsWith('/reject')) {
      for await (const chunk of request) { /* Consume the request without recording private notes. */ }
      decisions++;
      if (mode === 'conflict') { stale = true; return reply(409, { error: 'The profile changed during review.' }); }
      reviewed = true;
      return reply(200, { status: 'approved', playgroundId: 'one' });
    }
    const allowed = new Map([['/admin/', ['admin/index.html', 'text/html']], ['/admin/admin.js', ['admin/admin.js', 'text/javascript']], ['/admin/admin.css', ['admin/admin.css', 'text/css']]]);
    const file = allowed.get(url.pathname);
    if (!file) return reply(404, 'Not found', 'text/plain');
    response.writeHead(200, { 'Content-Type': file[1] });
    response.end(await readFile(path.join(root, file[0])));
  } catch (error) { response.writeHead(500); response.end('Fixture error'); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = spawn(edge, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let socket;
try {
  let port;
  for (let retry = 0; retry < 100 && !port; retry++) {
    try { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); } catch { await delay(100); }
  }
  assert.ok(port, 'Edge CDP started');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject, timer } = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(timer);
      message.error ? reject(new Error(message.error.message)) : resolve(message.result);
    }
  };
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 5000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  async function evaluate(expression) {
    const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  }
  async function wait(expression) {
    for (let retry = 0; retry < 100; retry++) { if (await evaluate(expression)) return; await delay(40); }
    throw new Error(`Timed out: ${expression}`);
  }
  async function open(scenario, isStale = false) {
    mode = scenario; reviewed = false; stale = isStale;
    await command('Page.navigate', { url: `${base}/admin/?scenario=${scenario}` });
    await wait(scenario === 'login-html' ? "document.querySelector('#page-status')?.textContent.includes('sign-in is required')" : "document.querySelector('.submission-card') && !document.querySelector('#refresh-button').disabled");
    console.log(`Moderator browser scenario: ${scenario}`);
  }
  await command('Page.enable');
  await open('normal');
  assert.equal(await evaluate("document.querySelectorAll('img').length"), 0);
  assert.equal(await evaluate('Boolean(window.__xss)'), false);
  assert.equal(await evaluate("document.querySelector('#review-title').textContent"), injection);
  await open('stale', true);
  assert.equal(await evaluate("document.querySelector('.approve-button').disabled"), true);
  assert.equal(await evaluate("document.querySelector('.reject-button').disabled"), false);
  await evaluate("document.querySelector('textarea').value='Keep this review note'; document.querySelector('textarea').dispatchEvent(new Event('input')); document.querySelector('#refresh-button').click()");
  await wait("!document.querySelector('#refresh-button').disabled");
  assert.equal(await evaluate("document.querySelector('textarea').value"), 'Keep this review note');
  assert.equal(await evaluate("document.querySelector('.approve-button').disabled"), true);
  await open('login-html');
  assert.equal(await evaluate("document.body.textContent.includes('Signed in as undefined')"), false);
  await open('reload-fail');
  await evaluate("document.querySelector('.approve-button').click()");
  await wait("document.querySelector('#page-status').textContent.includes('decision was saved')");
  assert.equal(await evaluate("document.querySelectorAll('.approve-button').length"), 0);
  await open('conflict');
  await evaluate("document.querySelector('textarea').value='Conflict note'; document.querySelector('textarea').dispatchEvent(new Event('input')); document.querySelector('.approve-button').click()");
  await wait("document.querySelector('.approve-button')?.disabled && document.querySelector('.is-warning') && !document.querySelector('#refresh-button').disabled");
  assert.equal(await evaluate("document.querySelector('textarea').value"), 'Conflict note');
  assert.equal(await evaluate("document.querySelector('#page-status').textContent"), 'The profile changed during review.');
  await open('history');
  assert.equal(await evaluate("[...document.querySelectorAll('thead th')].map(x=>x.textContent).join('|')"), 'Field|Before approval|Approved value');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('tbody tr')].at(-1).textContent"), 'Slides34');
  await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
  console.log(JSON.stringify({ passed: ['XSS text rendering', 'stale approval lock', 'moderator draft preservation', 'expired Access HTML detection', 'saved decision plus failed refresh', '409 refresh and note preservation', 'historical snapshots', 'mobile layout'], decisions }));
} finally {
  if (socket) socket.close();
  browser.kill();
  server.close();
  await delay(500);
  if (path.resolve(profile).startsWith(path.resolve(tmpdir(), 'davis-admin-qa-'))) await rm(profile, { recursive: true, force: true }).catch(() => {});
}
