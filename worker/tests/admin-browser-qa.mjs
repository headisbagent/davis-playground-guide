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
let reviewState = 'pending';
let lastDecision;
let requestCount = 0;
const injection = '<img src=x onerror="window.__xss=true">';
function item() {
  return { id: '11111111-1111-4111-8111-111111111111', kind: 'edit', targetId: 'one', baseVersion: 1,
    changes: { name: injection, equipment: { slides: 4 } }, notes: injection, reason: injection,
    status: mode === 'history' ? 'approved' : 'pending', createdAt: '2026-10-24T00:00:00Z',
    current: { name: injection, equipment: { slides: mode === 'history' ? 9 : 3 }, version: stale ? 2 : 1, catalogStatus: 'active' },
    before: { equipment: { slides: 3 } }, after: { name: injection, equipment: { slides: 4 } },
    decidedAt: '2026-10-24T00:10:00Z', decidedBy: 'owner@example.org' };
}
function visitorReview() {
  return { id: '11111111-1111-4111-8111-111111111111', playgroundId: 'one', playgroundName: injection,
    playgroundStatus: mode === 'review-archived' || stale ? 'archived' : 'active', displayName: injection,
    visitedAt: '2026-10-24', overall: mode === 'review-comment-only' ? null : 5, fun: 4, condition: 3,
    shade: null, crowding: 'comfortable', childAges: ['2–5', '5–8'], comment: injection,
    status: reviewState, createdAt: '2026-10-24T01:00:00Z', publishedAt: reviewState !== 'pending' ? '2026-10-24T02:00:00Z' : null,
    decidedAt: reviewState !== 'pending' ? '2026-10-24T03:00:00Z' : null, decidedBy: 'owner@example.org',
    decisionNote: injection,
    decisions: reviewState === 'pending' ? [] : [
      { action: 'approve', fromStatus: 'pending', toStatus: 'approved', decidedAt: '2026-10-24T02:00:00Z', decidedBy: 'owner@example.org', note: 'Initial approval' },
      ...(reviewState === 'rejected' ? [{ action: 'hide', fromStatus: 'approved', toStatus: 'rejected', decidedAt: '2026-10-24T03:00:00Z', decidedBy: 'owner@example.org', note: injection }] : []),
    ] };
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
    if (url.pathname === '/api/admin/reviews') {
      requestCount++;
      if (mode === 'review-queue-fail' || (mode === 'review-reload-fail' && reviewState !== 'pending')) return reply(500, { error: 'Temporary reviews queue failure' });
      if (mode === 'review-delayed') await delay(150);
      return reply(200, { reviews: (url.searchParams.get('status') || 'pending') === reviewState ? [visitorReview()] : [] });
    }
    if (/^\/api\/admin\/reviews\/[^/]+\/(approve|reject|hide)$/.test(url.pathname)) {
      let body = '';
      for await (const chunk of request) body += chunk;
      lastDecision = { path: url.pathname, ...JSON.parse(body) };
      decisions++;
      if (mode === 'review-failure') return reply(500, { error: 'Review decision could not be saved.' });
      if (mode === 'review-login-expired') return reply(200, '<html>Sign in</html>', 'text/html');
      if (mode === 'review-conflict') { stale = true; return reply(409, { error: 'This review or playground changed during moderation.' }); }
      reviewState = url.pathname.endsWith('/approve') ? 'approved' : 'rejected';
      return reply(200, { status: reviewState });
    }
    if (/^\/api\/admin\/submissions\/[^/]+\/(approve|reject)$/.test(url.pathname)) {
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
    mode = scenario; reviewed = false; stale = isStale; reviewState = 'pending'; lastDecision = undefined; requestCount = 0;
    await command('Page.navigate', { url: `${base}/admin/?scenario=${scenario}` });
    await wait(scenario === 'login-html' ? "document.querySelector('#page-status')?.textContent.includes('sign-in is required')" : "document.querySelector('.submission-card') && !document.querySelector('#refresh-button').disabled");
    console.log(`Moderator browser scenario: ${scenario}`);
  }
  async function selectQueue(queue, status = 'pending') {
    await evaluate(`document.querySelector('#queue-kind').value=${JSON.stringify(queue)}; document.querySelector('#status-filter').value=${JSON.stringify(status)}; document.querySelector('#queue-kind').dispatchEvent(new Event('change'))`);
    await wait("!document.querySelector('#refresh-button').disabled");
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

  await open('review-normal');
  await evaluate("document.querySelector('textarea').value='Profile-only note'; document.querySelector('textarea').dispatchEvent(new Event('input'))");
  await selectQueue('reviews');
  assert.equal(await evaluate("document.querySelector('#queue-title').textContent"), 'Ratings & reviews');
  assert.equal(await evaluate("document.querySelectorAll('table').length"), 0);
  assert.equal(await evaluate("document.querySelectorAll('img').length"), 0);
  assert.equal(await evaluate('Boolean(window.__xss)'), false);
  assert.equal(await evaluate("document.querySelector('textarea').value"), '');
  assert.equal(await evaluate("document.querySelector('#review-title').textContent"), injection);
  assert.equal(await evaluate("document.querySelector('.review-facts').textContent.includes('5/5')"), true);
  assert.equal(await evaluate("document.querySelector('.review-facts').textContent.includes('Oct 24, 2026')"), true);
  await evaluate("document.querySelector('textarea').value='Review-only note'; document.querySelector('textarea').dispatchEvent(new Event('input'))");
  await selectQueue('submissions');
  assert.equal(await evaluate("document.querySelector('textarea').value"), 'Profile-only note');
  assert.equal(await evaluate("document.querySelectorAll('table').length"), 1);
  await selectQueue('reviews');
  assert.equal(await evaluate("document.querySelector('textarea').value"), 'Review-only note');
  await evaluate("document.querySelector('.approve-button').click()");
  await wait("!document.querySelector('#refresh-button').disabled && document.querySelector('#page-status').textContent.includes('Review approved')");
  assert.equal(lastDecision.path, '/api/admin/reviews/11111111-1111-4111-8111-111111111111/approve');
  assert.equal(lastDecision.note, 'Review-only note');
  assert.equal(await evaluate("document.querySelectorAll('.approve-button').length"), 0);
  await selectQueue('reviews', 'approved');
  assert.equal(await evaluate("document.querySelectorAll('.hide-button').length"), 1);
  assert.equal(await evaluate("document.querySelectorAll('.decision-history .review-note').length"), 1);
  await evaluate("window.confirm=()=>false; document.querySelector('.hide-button').click()");
  assert.equal(reviewState, 'approved', 'Cancelled hide must not send a decision');
  await evaluate("window.confirm=()=>true; document.querySelector('textarea').value='Hide duplicate'; document.querySelector('textarea').dispatchEvent(new Event('input')); document.querySelector('.hide-button').click()");
  await wait("!document.querySelector('#refresh-button').disabled && document.querySelector('#page-status').textContent.includes('Review hidden')");
  assert.equal(lastDecision.path, '/api/admin/reviews/11111111-1111-4111-8111-111111111111/hide');
  assert.equal(lastDecision.note, 'Hide duplicate');
  await selectQueue('reviews', 'rejected');
  assert.equal(await evaluate("document.querySelectorAll('.decision-history .review-note').length"), 2);
  assert.equal(await evaluate("document.querySelectorAll('.decision-controls').length"), 0);
  assert.equal(await evaluate("document.querySelectorAll('img').length"), 0);

  await open('review-reject');
  await selectQueue('reviews');
  await evaluate("document.querySelector('.reject-button').click()");
  await wait("!document.querySelector('#refresh-button').disabled && document.querySelector('#page-status').textContent.includes('Review rejected')");
  assert.equal(lastDecision.path.endsWith('/reviews/11111111-1111-4111-8111-111111111111/reject'), true);
  await open('review-comment-only');
  await selectQueue('reviews');
  assert.equal(await evaluate("document.querySelector('.review-facts').textContent.includes('Overall ratingNot recorded')"), true);
  assert.equal(await evaluate("document.querySelector('.submission-card').textContent.includes('null/5')"), false);
  await open('review-archived');
  await selectQueue('reviews');
  assert.equal(await evaluate("document.querySelector('.approve-button').disabled"), true);
  assert.equal(await evaluate("document.querySelector('.reject-button').disabled"), false);

  await open('review-failure');
  await selectQueue('reviews');
  await evaluate("document.querySelector('textarea').value='Preserve failed note'; document.querySelector('textarea').dispatchEvent(new Event('input')); document.querySelector('.approve-button').click()");
  await wait("!document.querySelector('#refresh-button').disabled && document.querySelector('.decision-status').textContent.includes('could not be saved')");
  assert.equal(await evaluate("document.querySelector('textarea').value"), 'Preserve failed note');
  assert.equal(await evaluate("document.querySelector('.approve-button').disabled"), false);
  assert.equal(reviewState, 'pending');
  await open('review-conflict');
  await selectQueue('reviews');
  await evaluate("document.querySelector('textarea').value='Preserve conflict note'; document.querySelector('textarea').dispatchEvent(new Event('input')); document.querySelector('.approve-button').click()");
  await wait("!document.querySelector('#refresh-button').disabled && document.querySelector('.approve-button')?.disabled && document.querySelector('.is-warning')");
  assert.equal(await evaluate("document.querySelector('textarea').value"), 'Preserve conflict note');
  assert.equal(await evaluate("document.querySelector('.reject-button').disabled"), false);
  await open('review-login-expired');
  await selectQueue('reviews');
  await evaluate("document.querySelector('textarea').value='Preserve expired login note'; document.querySelector('textarea').dispatchEvent(new Event('input')); document.querySelector('.approve-button').click()");
  await wait("document.querySelector('.decision-status').textContent.includes('sign-in has expired') && !document.querySelector('#refresh-button').disabled");
  assert.equal(await evaluate("document.querySelector('textarea').value"), 'Preserve expired login note');
  await open('review-reload-fail');
  await selectQueue('reviews');
  await evaluate("document.querySelector('.approve-button').click()");
  await wait("document.querySelector('#page-status').textContent.includes('decision was saved') && !document.querySelector('#refresh-button').disabled");
  assert.equal(await evaluate("document.querySelectorAll('.approve-button').length"), 0);
  await open('review-queue-fail');
  await selectQueue('reviews');
  assert.equal(await evaluate("document.querySelector('#page-status').textContent"), 'Temporary reviews queue failure');
  assert.equal(await evaluate("document.querySelectorAll('table, .submission-card').length"), 0, 'Failed queue switch must clear old profile submissions');
  await open('review-delayed');
  const inFlight = evaluate("document.querySelector('#queue-kind').value='reviews'; document.querySelector('#queue-kind').dispatchEvent(new Event('change')); document.querySelector('#queue-kind').disabled");
  assert.equal(await inFlight, true);
  await wait("!document.querySelector('#refresh-button').disabled && document.querySelector('.review-facts')");
  assert.equal(requestCount, 1, 'Only one review queue load can run at a time');
  await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
  console.log(JSON.stringify({ passed: ['XSS text rendering', 'stale approval lock', 'moderator draft preservation', 'expired Access HTML detection', 'saved decision plus failed refresh', '409 refresh and note preservation', 'historical snapshots', 'separate review queue', 'review XSS rendering', 'queue-namespaced note drafts', 'review approve/reject endpoints', 'confirmed hide and history', 'comment-only review', 'archived playground approval lock', 'review error and login draft preservation', 'review conflict handling', 'review saved plus refresh failure', 'failed queue switch clearing', 'concurrent queue controls', 'mobile layout'], decisions }));
} finally {
  if (socket) socket.close();
  browser.kill();
  server.close();
  await delay(500);
  if (path.resolve(profile).startsWith(path.resolve(tmpdir(), 'davis-admin-qa-'))) await rm(profile, { recursive: true, force: true }).catch(() => {});
}
