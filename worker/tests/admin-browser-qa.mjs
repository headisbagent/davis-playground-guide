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
let draftPhotos = new Map();
let photoAttempts = 0;
let uploadBodies = [];
let notificationTests = 0;
const injection = '<img src=x onerror="window.__xss=true">';
function item() {
  return { id: '11111111-1111-4111-8111-111111111111', kind: mode === 'photo-add' ? 'add' : 'edit', targetId: 'one', baseVersion: 1,
    changes: { name: injection, equipment: { slides: 4 } }, notes: injection, reason: injection,
    status: mode === 'history' ? 'approved' : 'pending', createdAt: '2026-10-24T00:00:00Z',
    current: mode === 'photo-add' ? null : { name: injection, equipment: { slides: mode === 'history' ? 9 : 3 }, version: stale ? 2 : 1, catalogStatus: 'active', photos: mode.startsWith('photo-') ? Array.from({ length: mode === 'photo-full' ? 12 : 1 }, (_, index) => ({ id: `existing-${index}`, url: '/fixture.jpg', alt: injection })) : [] },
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
    if (url.pathname === '/api/admin/notifications') {
      if (!mode.startsWith('notification-')) return reply(404, { error: 'Not configured' });
      return reply(200, { enabled: mode !== 'notification-disabled', configured: mode !== 'notification-unconfigured', pendingCount: 2, failedCount: 1, lastSentAt: '2026-10-26T02:00:00Z', lastErrorCode: injection, recipient: 'owner@example.org' });
    }
    if (url.pathname === '/api/admin/notifications/test') {
      for await (const chunk of request) { /* Explicit local fixture only; no email is sent. */ }
      notificationTests++;
      return mode === 'notification-failure' ? reply(503, { error: 'Verify the email recipient before sending.' }) : reply(200, { sent: true });
    }
    if (url.pathname === '/api/admin/submissions') {
      if (mode === 'reload-fail' && reviewed) return reply(500, { error: 'Temporary queue failure' });
      const first = item();
      const second = { ...first, id: '33333333-3333-4333-8333-333333333333', current: { ...first.current, name: 'Second playground' }, changes: { name: 'Second playground' } };
      return reply(200, { submissions: reviewed ? [] : mode === 'photo-two' ? [first, second] : [first] });
    }
    const photoRoute = url.pathname.match(/^\/api\/admin\/submissions\/([^/]+)\/photos(?:\/([^/]+))?$/);
    if (photoRoute) {
      const [, submissionId, photoId] = photoRoute;
      if (!draftPhotos.has(submissionId)) draftPhotos.set(submissionId, []);
      const photos = draftPhotos.get(submissionId);
      if (request.method === 'GET') {
        if (mode === 'photo-load-fail') return reply(500, { error: 'Photo drafts temporarily unavailable.' });
        if (mode === 'photo-load-delay') await delay(250);
        return reply(200, { photos, maxPhotos: 12, remainingSlots: 12 - (item().current?.photos?.length || 0) - photos.length });
      }
      if (request.method === 'DELETE') {
        if (mode === 'photo-delete-fail') return reply(500, { error: 'Could not remove this photo draft.' });
        draftPhotos.set(submissionId, photos.filter((photo) => photo.id !== photoId));
        return reply(200, { deleted: true });
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      uploadBodies.push({ size: bytes.length, contentType: request.headers['content-type'], jpeg: bytes[0] === 0xff && bytes[1] === 0xd8, alt: url.searchParams.get('alt'), hasSourceMetadata: bytes.includes(Buffer.from('GPS-sentinel')) });
      photoAttempts++;
      if (mode === 'photo-failure' && photoAttempts === 1) return reply(500, { error: 'Photo upload failed. Retry this file.' });
      if (mode === 'photo-login-expired') return reply(200, '<html>Sign in</html>', 'text/html');
      if (mode === 'photo-upload-delay') await delay(250);
      const photo = { id: `22222222-2222-4222-8222-${String(photoAttempts).padStart(12, '0')}`, url: `/api/admin/media/22222222-2222-4222-8222-${String(photoAttempts).padStart(12, '0')}.jpg`, alt: injection, byteLength: bytes.length, width: 80, height: 50 };
      photos.push(photo);
      return reply(201, { photo });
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
      let body = '';
      for await (const chunk of request) body += chunk;
      lastDecision = { path: url.pathname, ...JSON.parse(body) };
      decisions++;
      if (mode === 'conflict') { stale = true; return reply(409, { error: 'The profile changed during review.' }); }
      reviewed = true;
      return reply(200, { status: 'approved', playgroundId: 'one' });
    }
    const allowed = new Map([['/admin/', ['admin/index.html', 'text/html']], ['/admin/admin.js', ['admin/admin.js', 'text/javascript']], ['/admin/photo-upload.js', ['admin/photo-upload.js', 'text/javascript']], ['/admin/admin.css', ['admin/admin.css', 'text/css']]]);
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
  async function open(scenario, isStale = false, query = '') {
    mode = scenario; reviewed = false; stale = isStale; reviewState = 'pending'; lastDecision = undefined; requestCount = 0; draftPhotos = new Map(); photoAttempts = 0; uploadBodies = []; notificationTests = 0;
    await command('Page.navigate', { url: `${base}/admin/?scenario=${scenario}${query ? `&${query}` : ''}` });
    await wait(scenario === 'login-html' ? "document.querySelector('#page-status')?.textContent.includes('sign-in is required')" : "document.querySelector('.submission-card') && !document.querySelector('#refresh-button').disabled");
    if (scenario !== 'login-html') await wait("!document.querySelector('.moderator-photos') || document.querySelector('.moderator-photos').dataset.loading === 'false'");
    console.log(`Moderator browser scenario: ${scenario}`);
  }
  async function addPhoto(name = 'owned-photo.jpg', options = {}) {
    await evaluate(`(async()=>{
      const canvas=document.createElement('canvas'); canvas.width=80; canvas.height=50;
      const context=canvas.getContext('2d'); context.fillStyle='#3a7350'; context.fillRect(0,0,80,50);
      const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.9));
      const transfer=new DataTransfer(); transfer.items.add(new File([jpeg],${JSON.stringify(name)},{type:${JSON.stringify(options.type || 'image/jpeg')}}));
      const input=document.querySelector('.photo-file-input'); input.files=transfer.files; input.dispatchEvent(new Event('change'));
    })()`);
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

  await open('photo-normal');
  assert.equal(await evaluate("document.querySelectorAll('.moderator-photo-card').length"), 1);
  assert.equal(await evaluate("document.querySelectorAll('.photo-remove').length"), 0, 'Published photos are read-only');
  assert.equal(await evaluate('Boolean(window.__xss)'), false);
  await evaluate("document.querySelector('textarea').value='Publish with owner photo'; document.querySelector('textarea').dispatchEvent(new Event('input'))");
  await addPhoto();
  await wait("document.querySelectorAll('.photo-remove').length === 1 && document.querySelector('.moderator-photos').dataset.uploading === 'false'");
  assert.deepEqual(uploadBodies.map(({ contentType, jpeg }) => ({ contentType, jpeg })), [{ contentType: 'image/jpeg', jpeg: true }]);
  assert.equal(uploadBodies[0].size <= 350 * 1024, true);
  assert.equal(uploadBodies[0].alt, `Photo of ${injection}`);
  assert.equal(await evaluate('Boolean(window.__xss)'), false);
  const draftId = draftPhotos.get('11111111-1111-4111-8111-111111111111')[0].id;
  await evaluate("const cover=[...document.querySelectorAll('.photo-cover-label input')].at(-1); cover.focus(); cover.click()");
  assert.equal(await evaluate("document.activeElement === [...document.querySelectorAll('.photo-cover-label input')].at(-1)"), true, 'Choosing a cover retains keyboard focus');
  await evaluate("document.querySelector('#refresh-button').click()");
  await wait("!document.querySelector('#refresh-button').disabled && document.querySelector('.moderator-photos').dataset.loading === 'false'");
  assert.equal(await evaluate("document.querySelector('.photo-cover-label input:checked').value"), draftId);
  assert.equal(await evaluate("document.querySelector('textarea').value"), 'Publish with owner photo');
  await evaluate("document.querySelector('.approve-button').click()");
  await wait("!document.querySelector('#refresh-button').disabled && document.querySelector('#page-status').textContent.includes('Suggestion approved')");
  assert.deepEqual(lastDecision.photoIds, [draftId]);
  assert.equal(lastDecision.coverPhotoId, draftId);
  assert.equal(lastDecision.note, 'Publish with owner photo');

  await open('photo-add');
  assert.equal(await evaluate("document.querySelectorAll('.moderator-photo-card').length"), 0);
  await addPhoto('new-playground.png', { type: 'image/png' });
  await wait("document.querySelector('.moderator-photos').dataset.uploading === 'false' && document.querySelector('.photo-remove')");
  assert.equal(await evaluate("document.querySelector('.photo-cover-label input').checked"), true);
  await evaluate("document.querySelector('.photo-remove').click()");
  await wait("document.querySelectorAll('.photo-remove').length === 0 && document.querySelector('.moderator-photos').dataset.uploading === 'false'");
  assert.equal(draftPhotos.get('11111111-1111-4111-8111-111111111111').length, 0);

  await open('photo-failure');
  await addPhoto('<img src=x onerror=window.__xss=true>.jpg');
  await wait("document.querySelector('.photo-retry') && document.querySelector('.moderator-photos').dataset.uploading === 'false'");
  assert.equal(await evaluate("document.querySelector('.approve-button').disabled"), true);
  assert.equal(await evaluate('Boolean(window.__xss)'), false);
  assert.equal(await evaluate("document.querySelectorAll('.local-photo-card img').length"), 1, 'Prepared preview survives a failed upload');
  await evaluate("document.querySelector('#refresh-button').click()");
  await wait("!document.querySelector('#refresh-button').disabled && document.querySelector('.moderator-photos').dataset.loading === 'false'");
  assert.equal(await evaluate("document.querySelector('.photo-file-status').textContent"), 'Photo upload failed. Retry this file.');
  await evaluate("document.querySelector('.photo-retry').click()");
  await wait("document.querySelectorAll('.local-photo-card').length === 0 && document.querySelector('.moderator-photos').dataset.uploading === 'false'");
  assert.equal(photoAttempts, 2);
  assert.equal(await evaluate("document.querySelector('.approve-button').disabled"), false);

  await open('photo-login-expired');
  await addPhoto();
  await wait("document.querySelector('.photo-retry') && document.querySelector('.moderator-photos').dataset.uploading === 'false'");
  assert.equal(await evaluate("document.querySelector('.photo-file-status').textContent.includes('sign-in has expired')"), true);
  assert.equal(await evaluate("document.querySelector('.approve-button').disabled"), true);
  await evaluate("document.querySelector('.photo-discard').click()");
  assert.equal(await evaluate("document.querySelector('.approve-button').disabled"), false);

  await open('photo-full');
  assert.equal(await evaluate("document.querySelector('.photo-file-input').disabled"), true);
  assert.equal(await evaluate("document.querySelector('.approve-button').disabled"), false);
  assert.equal(await evaluate("document.querySelectorAll('.moderator-photo-card').length"), 12);
  await open('photo-size');
  await evaluate("const transfer=new DataTransfer(); transfer.items.add(new File([new Uint8Array(15*1024*1024+1)],'too-large.jpg',{type:'image/jpeg'})); const input=document.querySelector('.photo-file-input'); input.files=transfer.files; input.dispatchEvent(new Event('change'))");
  await wait("document.querySelector('.photo-retry') && document.querySelector('.moderator-photos').dataset.uploading === 'false'");
  assert.equal(await evaluate("document.querySelector('.photo-file-status').textContent.includes('15 MiB')"), true);
  assert.equal(photoAttempts, 0, 'Oversized originals never reach the server');
  await evaluate("document.querySelector('.photo-discard').click()");
  await addPhoto('unsafe.svg', { type: 'image/svg+xml' });
  await wait("document.querySelector('.photo-retry') && document.querySelector('.moderator-photos').dataset.uploading === 'false'");
  assert.equal(await evaluate("document.querySelector('.photo-file-status').textContent.includes('not SVG')"), true);
  assert.equal(photoAttempts, 0, 'SVG is rejected before decoding or uploading');

  await open('photo-load-fail');
  assert.equal(await evaluate("document.querySelector('.approve-button').disabled"), true);
  assert.equal(await evaluate("document.querySelector('.photo-status').textContent"), 'Photo drafts temporarily unavailable.');
  await open('photo-reject');
  await addPhoto();
  await wait("document.querySelector('.photo-remove') && document.querySelector('.moderator-photos').dataset.uploading === 'false'");
  await evaluate("window.confirm=(message)=>{window.__lastConfirm=message;return false}; document.querySelector('.reject-button').click()");
  assert.equal(reviewed, false);
  assert.equal(await evaluate("window.__lastConfirm.includes('unpublished photo drafts will be discarded')"), true);
  await evaluate("window.confirm=()=>true; document.querySelector('.reject-button').click()");
  await wait("!document.querySelector('#refresh-button').disabled && document.querySelector('#page-status').textContent.includes('Suggestion rejected')");
  assert.equal(lastDecision.path.endsWith('/reject'), true);

  await open('photo-two');
  await addPhoto();
  await wait("document.querySelector('.photo-remove') && document.querySelector('.moderator-photos').dataset.uploading === 'false'");
  const firstPhotoId = draftPhotos.get('11111111-1111-4111-8111-111111111111')[0].id;
  await evaluate("document.querySelector('textarea').value='First photo note'; document.querySelector('textarea').dispatchEvent(new Event('input')); [...document.querySelectorAll('.photo-cover-label input')].at(-1).click(); document.querySelectorAll('.submission-card')[1].click()");
  await wait("document.querySelector('.moderator-photos').dataset.loading === 'false'");
  assert.equal(await evaluate("document.querySelector('#review-title').textContent"), 'Second playground');
  assert.equal(await evaluate("document.querySelectorAll('.photo-remove').length"), 0);
  assert.equal(await evaluate("document.querySelector('textarea').value"), '');
  await evaluate("document.querySelectorAll('.submission-card')[0].click()");
  await wait("document.querySelector('.moderator-photos').dataset.loading === 'false'");
  assert.equal(await evaluate("document.querySelector('textarea').value"), 'First photo note');
  assert.equal(await evaluate("document.querySelector('.photo-cover-label input:checked').value"), firstPhotoId);
  await selectQueue('reviews');
  assert.equal(await evaluate("document.querySelectorAll('.moderator-photos').length"), 0, 'Visitor reviews never offer moderator photo uploads');

  await open('photo-upload-delay');
  await addPhoto();
  await wait("document.querySelector('.moderator-photos').dataset.uploading === 'true'");
  assert.equal(await evaluate("document.querySelector('.approve-button').disabled"), true);
  await selectQueue('reviews');
  await delay(350);
  assert.equal(await evaluate("document.querySelector('#queue-title').textContent"), 'Ratings & reviews');
  assert.equal(await evaluate("document.querySelectorAll('.moderator-photos').length"), 0, 'Detached upload cannot paint a different queue');
  await selectQueue('submissions');
  await wait("document.querySelector('.moderator-photos').dataset.loading === 'false'");
  assert.equal(await evaluate("document.querySelectorAll('.photo-remove').length"), 1, 'Returning to the suggestion recovers its uploaded draft');

  await open('photo-heic');
  await evaluate(`(async()=>{
    const canvas=document.createElement('canvas'); canvas.width=80; canvas.height=50;
    const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.9));
    window.HeicTo=Object.assign(async(options)=>{window.__heicConverted=options.type==='image/jpeg'; return jpeg;},{isHeic:async()=>true});
    const transfer=new DataTransfer(); transfer.items.add(new File(['owned-heic-fixture'],'owned-photo.heic',{type:'image/heic'}));
    const input=document.querySelector('.photo-file-input'); input.files=transfer.files; input.dispatchEvent(new Event('change'));
  })()`);
  await wait("document.querySelector('.photo-remove') && document.querySelector('.moderator-photos').dataset.uploading === 'false'");
  assert.equal(await evaluate('window.__heicConverted'), true);
  assert.equal(uploadBodies[0].jpeg, true);
  await open('photo-metadata');
  await evaluate(`(async()=>{
    const canvas=document.createElement('canvas'); canvas.width=80; canvas.height=50;
    const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.9));
    const bytes=new Uint8Array(await jpeg.arrayBuffer()); const metadata=new TextEncoder().encode('GPS-sentinel');
    const marker=new Uint8Array([255,216,255,225,0,metadata.length+2]);
    const transfer=new DataTransfer(); transfer.items.add(new File([marker,metadata,bytes.slice(2)],'owned-photo-with-location.jpg',{type:'image/jpeg'}));
    const input=document.querySelector('.photo-file-input'); input.files=transfer.files; input.dispatchEvent(new Event('change'));
  })()`);
  await wait("document.querySelector('.photo-remove') && document.querySelector('.moderator-photos').dataset.uploading === 'false'");
  assert.equal(uploadBodies[0].hasSourceMetadata, false, 'Canvas re-encoding strips original location/EXIF metadata');
  const resized = await evaluate(`(async()=>{
    const canvas=document.createElement('canvas'); canvas.width=2400; canvas.height=3000;
    const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    const prepared=await window.ModeratorPhotos.prepare(new File([image],'large-photo.png',{type:'image/png'}));
    return {width:prepared.width,height:prepared.height,size:prepared.blob.size,type:prepared.blob.type};
  })()`);
  assert.equal(Math.max(resized.width, resized.height), 1600, 'Large originals are resized to a maximum long edge of 1600');
  assert.equal(resized.size <= 350 * 1024, true);
  assert.equal(resized.type, 'image/jpeg');

  await open('photo-two', false, 'queue=submissions&item=33333333-3333-4333-8333-333333333333');
  assert.equal(await evaluate("document.querySelector('#review-title').textContent"), 'Second playground');
  await open('normal', false, 'queue=reviews&item=11111111-1111-4111-8111-111111111111');
  assert.equal(await evaluate("document.querySelector('#queue-kind').value"), 'reviews');
  assert.equal(await evaluate("document.querySelectorAll('.review-facts').length"), 1);
  await open('normal', false, 'queue=untrusted&item=%3Cimg%20src=x%20onerror=window.__xss=true%3E');
  assert.equal(await evaluate("document.querySelector('#queue-kind').value"), 'submissions');
  assert.equal(await evaluate('Boolean(window.__xss)'), false);
  await wait("document.querySelector('#notification-status').textContent.includes('not enabled')");
  assert.equal(await evaluate("document.querySelector('#notification-test').disabled"), true, 'Missing notification endpoint is a non-scary disabled state');
  await open('notification-enabled');
  await wait("!document.querySelector('#notification-test').disabled");
  assert.equal(notificationTests, 0, 'Opening moderation never sends a test email');
  assert.equal(await evaluate("document.querySelector('#notification-detail').textContent.includes('2 queued; 1 delivery issues')"), true);
  assert.equal(await evaluate('Boolean(window.__xss)'), false);
  await evaluate("document.querySelector('#notification-test').click()");
  await wait("document.querySelector('#notification-status').textContent.includes('Test email sent')");
  assert.equal(notificationTests, 1);
  await open('notification-unconfigured');
  await wait("document.querySelector('#notification-status').textContent.includes('one setup step')");
  assert.equal(await evaluate("document.querySelector('#notification-test').disabled"), true);
  await open('notification-disabled');
  await wait("document.querySelector('#notification-status').textContent.includes('not enabled')");
  assert.equal(await evaluate("document.querySelector('#notification-test').disabled"), true);
  await open('notification-failure');
  await wait("!document.querySelector('#notification-test').disabled");
  await evaluate("document.querySelector('#notification-test').click()");
  await wait("document.querySelector('#notification-status').textContent.includes('Verify the email recipient')");
  assert.equal(await evaluate("document.querySelector('#notification-test').disabled"), false);
  await open('photo-normal');
  await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true,
    JSON.stringify(await evaluate("[...document.querySelectorAll('body *')].filter(x=>x.getBoundingClientRect().right>391).map(x=>({tag:x.tagName,cls:x.className,right:x.getBoundingClientRect().right})).slice(0,12)")));
  console.log(JSON.stringify({ passed: ['XSS text rendering', 'stale approval lock', 'moderator draft preservation', 'expired Access HTML detection', 'saved decision plus failed refresh', '409 refresh and note preservation', 'historical snapshots', 'separate review queue', 'review XSS rendering', 'queue-namespaced note drafts', 'review approve/reject endpoints', 'confirmed hide and history', 'comment-only review', 'archived playground approval lock', 'review error and login draft preservation', 'review conflict handling', 'review saved plus refresh failure', 'failed queue switch clearing', 'concurrent queue controls', 'moderator JPEG preprocessing', 'private draft upload/list/delete', 'cover selection and keyboard focus', 'approval photo IDs', 'photo failure/retry preservation', 'photo login expiry preservation', 'photo count and source size/type limits', 'failed draft listing blocks approval', 'photo rejection confirmation', 'per-submission photo isolation', 'async upload queue switching', 'HEIC fallback through mocked converter', 'source metadata stripping', '1600px resize and 350KiB bound', 'validated item/queue deep links', 'safe notification status rendering', 'email tests only on explicit click', 'disabled/unconfigured email state', 'email test failure and retry', 'mobile layout'], decisions }));
} finally {
  if (socket) socket.close();
  browser.kill();
  server.close();
  await delay(500);
  if (path.resolve(profile).startsWith(path.resolve(tmpdir(), 'davis-admin-qa-'))) await rm(profile, { recursive: true, force: true }).catch(() => {});
}
