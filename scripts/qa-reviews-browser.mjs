// Optional Windows browser integration check. All data/auth/CAPTCHA are fixtures;
// this script never connects to production or sends a real login email.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createWorker } from "../worker/index.js";
import { sqliteD1 } from "../worker/tests/sqlite-d1.mjs";

const root = path.resolve(import.meta.dirname, "..");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DB = sqliteD1();
const source = JSON.parse(await readFile(path.join(root, "public-data/catalog.json"), "utf8"));
const playgrounds = source.playgrounds.slice(0, 2).map((item, index) => ({ ...item, id: index ? "two" : "one", version: 1 }));
playgrounds[0].site.fencing = "none";
for (const pg of playgrounds) DB.raw.prepare("INSERT INTO playgrounds (id,record_json,version,status,updated_at) VALUES (?,?,1,'active',?)").run(pg.id, JSON.stringify(pg), "2026-10-24T00:00:00Z");
const injection = '<img src=x onerror="window.__xss=true">';
let localMode = false;
let reviewPostStatus = 0;
let browserPosts = [];
let reviewDelay = 0;
let fixtureIp = "198.51.100.80";
let base;
const worker = createWorker({
  authenticate: async () => ({ email: "owner@example.org" }),
  turnstileFetch: async (_url, options) => {
    const token = JSON.parse(options.body).response;
    return Response.json({ success: true, hostname: "127.0.0.1", action: token.replace(/^qa-/, "") });
  },
});
const env = {
  DB, TURNSTILE_SITE_KEY: "qa-key", TURNSTILE_SECRET_KEY: "qa-secret", RATE_LIMIT_SALT: "fixture-only-salt-at-least-thirty-two-characters",
  TURNSTILE_HOSTNAMES: "127.0.0.1", CF_ACCESS_TEAM_DOMAIN: "fixture.cloudflareaccess.com", CF_ACCESS_AUD: "fixture-audience", MODERATOR_EMAILS: "owner@example.org",
  ASSETS: { fetch: assets },
};
const privateNotebook = { version: 1, overrides: {}, added: [], favorites: [], reviews: [{ id: "private-visit", playgroundId: "one", overall: 5, comment: "PRIVATE-NOTEBOOK-SENTINEL", visitedAt: "2026-10-20", createdAt: "2026-10-20T00:00:00Z" }] };
const bootstrap = `
localStorage.setItem('davis-playground-guide:v1', ${JSON.stringify(JSON.stringify(privateNotebook))});
window.__storageReads=0; window.__idbReads=0; window.__qaErrors=[];
const originalGet=Storage.prototype.getItem; Storage.prototype.getItem=function(...args){window.__storageReads++;return originalGet.apply(this,args)};
const originalOpen=IDBFactory.prototype.open; IDBFactory.prototype.open=function(...args){window.__idbReads++;return originalOpen.apply(this,args)};
addEventListener('error',e=>window.__qaErrors.push(e.message)); addEventListener('unhandledrejection',e=>window.__qaErrors.push(String(e.reason)));
window.__captchaFail=false; const qaWidgets=new Map(); let qaWidgetId=0;
window.turnstile={
 render(selector,options){const id=++qaWidgetId;qaWidgets.set(id,options);document.querySelector(selector).textContent='Fixture bot verification';setTimeout(()=>{if(qaWidgets.has(id)){window.__captchaFail?options['error-callback']?.():options.callback('qa-'+options.action)}},10);return id},
 reset(id){const options=qaWidgets.get(id);if(options)setTimeout(()=>options.callback('qa-'+options.action),10)},
 remove(id){qaWidgets.delete(id)}
};`;
async function assets(request) {
  const pathname = new URL(request.url).pathname;
  if (pathname === "/config.js") return new Response(`window.PLAYGROUND_CONFIG={mode:${JSON.stringify(localMode ? "local" : "public")}};\n${bootstrap}`, { headers: { "Content-Type": "application/javascript" } });
  if (pathname === "/data/playgrounds.js") return new Response(`window.PLAYGROUND_DATA=${JSON.stringify({ version: 1, playgrounds })};`, { headers: { "Content-Type": "application/javascript" } });
  const allowed = new Map([["/", ["index.html", "text/html"]], ["/app.js", ["app.js", "application/javascript"]], ["/styles.css", ["styles.css", "text/css"]], ["/favicon.svg", ["favicon.svg", "image/svg+xml"]]]);
  const file = allowed.get(pathname);
  if (file) {
    let bytes = await readFile(path.join(root, file[0]));
    if (pathname === "/") bytes = bytes.toString("utf8").replace(/<script\b[^>]*src="https:[\s\S]*?<\/script>/g, "").replace(/<link\b[^>]*href="https:[^>]*>/g, "");
    return new Response(bytes, { headers: { "Content-Type": file[1] } });
  }
  if (/^\/photos\/[a-f0-9]{64}\.jpg$/.test(pathname)) return new Response(await readFile(path.join(root, "public-data", pathname.slice(1))), { headers: { "Content-Type": "image/jpeg" } });
  return new Response("Not found", { status: 404 });
}
const server = createServer(async (incoming, outgoing) => {
  try {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const headers = new Headers(incoming.headers);
    headers.set("CF-Connecting-IP", fixtureIp);
    const url = new URL(incoming.url, base);
    let response;
    if (url.pathname === "/api/reviews" && incoming.method === "POST") {
      browserPosts.push(JSON.parse(body));
      if (reviewPostStatus) response = Response.json({ error: "Fixture error: keep this review draft" }, { status: reviewPostStatus });
    }
    if (url.pathname === "/api/reviews" && incoming.method === "GET" && reviewDelay) await delay(reviewDelay);
    response ||= await worker.fetch(new Request(url, { method: incoming.method, headers, ...(body ? { body } : {}) }), env);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { outgoing.writeHead(500, { "Content-Type": "application/json" }); outgoing.end(JSON.stringify({ error: "Fixture failure" })); console.error(error.message); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
base = `http://127.0.0.1:${server.address().port}`;
async function fixtureCall(route, body, ip) {
  return worker.fetch(new Request(base + route, { method: "POST", headers: { Origin: base, "Content-Type": "application/json", "CF-Connecting-IP": ip || "198.51.100.200" }, body: JSON.stringify(body) }), env);
}
for (let index = 0; index < 22; index++) {
  const response = await fixtureCall("/api/reviews", { playgroundId: "one", displayName: index === 21 ? injection : `Visitor ${index}`, overall: index === 20 ? null : 4, comment: index === 21 ? injection : `Approved fixture review ${index}`, publishConsent: true, turnstileToken: "qa-playground-review" }, `198.51.100.${index + 1}`);
  assert.equal(response.status, 201, await response.clone().text());
  const { id } = await response.json();
  assert.equal((await fixtureCall(`/api/admin/reviews/${id}/approve`, {})).status, 200);
}
assert.equal((await fixtureCall("/api/reviews", { playgroundId: "one", overall: 1, comment: "PENDING-REVIEW-SENTINEL", publishConsent: true, turnstileToken: "qa-playground-review" }, "198.51.100.150")).status, 201);

const profile = await mkdtemp(path.join(tmpdir(), "davis-public-reviews-qa-"));
const browser = spawn(process.env.EDGE_BINARY || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { windowsHide: true, stdio: "ignore" });
let socket;
const passed = [];
try {
  let port;
  for (let attempt = 0; attempt < 150 && !port; attempt++) { try { port = Number((await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]); } catch { await delay(100); } }
  assert(port, "Browser debugging must start.");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find((item) => item.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const waiter = pending.get(message.id);
    if (waiter) { pending.delete(message.id); clearTimeout(waiter.timer); message.error ? waiter.reject(new Error(message.error.message)) : waiter.resolve(message.result); }
  };
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const wait = async (expression) => {
    for (let attempt = 0; attempt < 150; attempt++) { if (await evaluate(expression)) return; await delay(40); }
    throw new Error(`Timed out: ${expression}`);
  };
  const check = (name) => { passed.push(name); console.log(`Public review browser: ${name}`); };
  await command("Page.enable");
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await command("Page.navigate", { url: `${base}/#playground=one` });
  await wait("document.querySelectorAll('#public-review-list .review-card').length===20");
  assert.equal(await evaluate("document.querySelector('#intro-title').textContent"), "A Dad, A Dog, and a Daughter's Davis Playground Guide");
  assert.equal(await evaluate("document.body.textContent.includes('None fencing')"), false);
  assert.equal(await evaluate("document.body.textContent.includes('No fencing')"), true);
  assert.equal(await evaluate("document.querySelector('.site-header').getBoundingClientRect().height+document.querySelector('.intro').getBoundingClientRect().height<=innerHeight*.205"), true);
  check("exact compact banner and No fencing");
  assert.equal(await evaluate("window.__storageReads+window.__idbReads"), 0);
  assert.equal(await evaluate("document.body.textContent.includes('PRIVATE-NOTEBOOK-SENTINEL')||document.body.textContent.includes('PENDING-REVIEW-SENTINEL')"), false);
  assert.equal(await evaluate("Boolean(window.__xss)||Boolean(document.querySelector('#public-review-list img'))"), false);
  check("approved-only reviews, inert text, private storage isolation");
  await evaluate("document.querySelector('[data-review-action=more]').click()");
  await wait("document.querySelectorAll('#public-review-list .review-card').length===22");
  check("approved review pagination and aggregate summary");
  reviewPostStatus = 429;
  await evaluate("document.querySelector('[data-detail-action=review]').click()");
  await wait("document.querySelector('#review-dialog').open");
  await evaluate("{const f=document.querySelector('#review-form');f.elements.displayName.value='Fixture author';f.elements.overall.value='';f.elements.visitedAt.value='';f.elements.comment.value='Please retain this comment';f.elements.publishConsent.checked=true;f.elements.publishConsent.dispatchEvent(new Event('change',{bubbles:true}));}");
  await wait("!document.querySelector('#save-review-button').disabled");
  await evaluate("document.querySelector('#review-form').requestSubmit()");
  await wait("document.querySelector('#review-dialog-status').textContent.includes('keep this review draft')");
  assert.equal(await evaluate("document.querySelector('#review-form').elements.comment.value"), "Please retain this comment");
  assert.equal(await evaluate("document.querySelector('#review-dialog').open"), true);
  check("failed submission retains public draft");
  reviewPostStatus = 0;
  await wait("!document.querySelector('#save-review-button').disabled");
  await evaluate("document.querySelector('#review-form').requestSubmit()");
  await wait("!document.querySelector('#review-dialog').open");
  assert.equal(browserPosts.at(-1).overall, null);
  assert.equal(browserPosts.at(-1).publishConsent, true);
  assert.equal(Object.hasOwn(browserPosts.at(-1), "visibility"), false);
  const after = await (await fetch(`${base}/api/reviews?playgroundId=one`)).json();
  assert.equal(after.summary.reviewCount, 22);
  assert.equal(after.summary.ratingCount, 21);
  assert.equal(after.summary.averageRating, 4);
  check("comment-only submission stays pending and does not alter ratings");
  await evaluate("window.__captchaFail=true;document.querySelector('[data-detail-action=review]').click()");
  await wait("!document.querySelector('#review-verification-retry').hidden");
  await evaluate("{const f=document.querySelector('#review-form');f.elements.comment.value='Captcha draft';f.elements.publishConsent.checked=true;f.elements.publishConsent.dispatchEvent(new Event('change',{bubbles:true}));}");
  assert.equal(await evaluate("document.querySelector('#save-review-button').disabled"), true);
  await evaluate("window.__captchaFail=false;document.querySelector('#review-verification-retry').click()");
  await wait("!document.querySelector('#save-review-button').disabled");
  assert.equal(await evaluate("document.querySelector('#review-form').elements.comment.value"), "Captcha draft");
  check("verification retry preserves draft and protects sending");
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await delay(250);
  const mobileLayout = await evaluate("({viewport:innerWidth,width:document.documentElement.scrollWidth,overflow:[...document.querySelectorAll('body *')].filter(x=>x.getBoundingClientRect().right>innerWidth+1).slice(0,8).map(x=>({tag:x.tagName,class:x.className,right:x.getBoundingClientRect().right}))})");
  if (mobileLayout.width > 390) console.log(JSON.stringify({ mobileLayout }));
  assert.equal(await evaluate("document.documentElement.scrollWidth<=390"), true);
  assert.equal(await evaluate("document.querySelector('#review-dialog .dialog-body').scrollHeight>document.querySelector('#review-dialog .dialog-body').clientHeight"), true);
  check("mobile review form scrolls without page overflow");
  await evaluate("window.confirm=()=>false;document.querySelector('#review-dialog [data-close-dialog]').click()");
  assert.equal(await evaluate("document.querySelector('#review-dialog').open"), true);
  assert.equal(await evaluate("document.querySelector('#review-form').elements.comment.value"), "Captcha draft");
  await evaluate("window.confirm=()=>true;document.querySelector('#review-dialog [data-close-dialog]').click()");
  await wait("!document.querySelector('#review-dialog').open");
  check("discard confirmation preserves a cancelled public draft");
  reviewDelay = 300;
  await evaluate("document.querySelector('[data-playground-id=two]').click();document.querySelector('[data-playground-id=one]').click()");
  await delay(600);
  assert.equal(await evaluate("document.querySelector('#public-reviews-section').dataset.reviewPlayground"), "one");
  assert.equal(await evaluate("document.querySelectorAll('#public-review-list .review-card').length>=20"), true);
  assert.deepEqual(await evaluate("window.__qaErrors"), []);
  check("profile switching cannot overwrite another playground's reviews");
  localMode = true;
  const previousPosts = browserPosts.length;
  await command("Page.navigate", { url: `${base}/?local=1#playground=one` });
  await wait("document.body.textContent.includes('PRIVATE-NOTEBOOK-SENTINEL')");
  await evaluate("document.querySelector('[data-detail-action=review]').click()");
  await wait("document.querySelector('#review-dialog').open");
  await evaluate("{const f=document.querySelector('#review-form');f.elements.overall.value='5';f.elements.comment.value='Local private regression';f.requestSubmit();}");
  await wait("!document.querySelector('#review-dialog').open && document.body.textContent.includes('Local private regression')");
  assert.equal(browserPosts.length, previousPosts);
  assert.equal(await evaluate("Boolean(document.querySelector('#review-form').elements.publishConsent.required)"), false);
  assert.deepEqual(await evaluate("window.__qaErrors"), []);
  check("legacy local notebook reviews remain private and save successfully");
  localMode = false;
  await command("Page.navigate", { url: `${base}/` });
  await wait("document.body.classList.contains('public-mode') && document.querySelector('.playground-card')");
  const headerLayouts = [];
  for (const [width, height] of [[1440, 1000], [980, 720], [1024, 768], [768, 1024], [390, 844], [320, 568]]) {
    await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 760 });
    await delay(100);
    headerLayouts.push(await evaluate("({width:innerWidth,height:innerHeight,pageWidth:document.documentElement.scrollWidth,header:document.querySelector('.site-header').getBoundingClientRect().height,intro:document.querySelector('.intro').getBoundingClientRect().height})"));
  }
  console.log(JSON.stringify({ headerLayouts }));
  assert(headerLayouts.every((layout) => layout.pageWidth <= layout.width && layout.header + layout.intro <= layout.height * 0.205), "Header must remain compact and fit each viewport.");
  check("compact header across desktop, tablet, and short mobile screens");
  console.log(JSON.stringify({ passed, productionRequests: 0, publicSubmissionAttempts: browserPosts.length }));
} finally {
  socket?.close(); browser.kill(); server.close(); DB.close();
  await delay(500);
  const prefix = path.join(path.resolve(tmpdir()), "davis-public-reviews-qa-");
  if (path.resolve(profile).startsWith(prefix)) await rm(profile, { recursive: true, force: true }).catch(() => {});
}
