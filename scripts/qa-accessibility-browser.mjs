// Isolated browser fixtures: no production requests, account access, or remote writes.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const keys = ["stepFree", "accessibleSurface", "rampedStructure", "transferPlatform", "adaptiveSwing", "groundLevelSensory", "accessibleSeating"];
const source = JSON.parse(await readFile(path.join(root, "public-data/catalog.json"), "utf8"));
const basePlayground = source.playgrounds[0];
const mediaPath = "/media/11111111-1111-4111-8111-111111111111.jpg";
function playground(id, name, accessibility, age = "2–5", swings = 0) {
  const result = structuredClone(basePlayground);
  Object.assign(result, { id, name, parkName: "Fixture Park", address: "Davis fixture", summary: "Filter fixture", playAreas: [], photos: id === "alpha" ? [{ id: "media-fixture", url: mediaPath, alt: "Fixture playground photo" }] : [] });
  result.accessibility = Object.fromEntries(keys.map((key) => [key, "unknown"]));
  Object.assign(result.accessibility, accessibility);
  result.site.ageBands = [age];
  result.equipment.swings = { flat: swings, bucket: 0, adaptive: 0 };
  return result;
}
const playgrounds = [
  playground("alpha", "Alpha Trail", { stepFree: "yes", adaptiveSwing: "yes", accessibleSurface: "yes" }, "2–5", 1),
  playground("beta", "Beta Partial", { stepFree: "partial", adaptiveSwing: "yes" }, "2–5", 1),
  playground("gamma", "Gamma Route", { stepFree: "yes", adaptiveSwing: "no" }),
  playground("delta", "Delta Unknown", { stepFree: "unknown", adaptiveSwing: "yes" }, "5–12"),
  playground("epsilon", "Epsilon Negative", { stepFree: "no", adaptiveSwing: "yes" }, "5–12"),
  playground("foxtrot", "Foxtrot Both", { stepFree: "yes", adaptiveSwing: "yes", accessibleSurface: "partial" }, "5–12"),
  playground("golf", "Golf Every Feature", Object.fromEntries(keys.map((key) => [key, "yes"])), "2–5", 2),
];
let localMode = false;
const privateNotebook = { version: 1, overrides: { beta: { accessibility: { stepFree: "yes" } } }, added: [], reviews: [], favorites: [] };
const bootstrap = `
localStorage.setItem('davis-playground-guide:v1',${JSON.stringify(JSON.stringify(privateNotebook))});
window.__storageReads=0;window.__idbReads=0;window.__qaErrors=[];window.__qaMarkers=[];
const originalGet=Storage.prototype.getItem;Storage.prototype.getItem=function(...a){window.__storageReads++;return originalGet.apply(this,a)};
const originalOpen=IDBFactory.prototype.open;IDBFactory.prototype.open=function(...a){window.__idbReads++;return originalOpen.apply(this,a)};
addEventListener('error',e=>window.__qaErrors.push(e.message));addEventListener('unhandledrejection',e=>window.__qaErrors.push(String(e.reason)));
const fixtureMap={fitBounds(){},flyTo(){},getZoom(){return 13},project(x){return {subtract(){return x}}},unproject(x){return x}};
window.maplibregl={supported(){return true}};
window.L={
 map(){return fixtureMap},control:{zoom(){return {addTo(){}}}},
 layerGroup(){return {addTo(){return this},clearLayers(){window.__qaMarkers=[]}}},
 maplibreGL(){return {addTo(){return this},getMaplibreMap(){return {once(_event,callback){setTimeout(callback,0)},on(){}}}}},
 marker(_coordinates,options){return {bindTooltip(){},on(){},addTo(){window.__qaMarkers.push(options.title)}}},divIcon(options){return options},latLngBounds(points){return points}
};`;
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    response.setHeader("Cache-Control", "no-store");
    if (url.pathname === "/api/catalog") { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ playgrounds })); return; }
    if (url.pathname === "/api/config") { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ mode: "public", submissionsEnabled: false, turnstileSiteKey: "" })); return; }
    if (url.pathname === "/api/reviews") { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ reviews: [], summary: { reviewCount: 0, ratingCount: 0, averageRating: null }, page: 1, hasMore: false })); return; }
    if (url.pathname === "/config.js") { response.setHeader("Content-Type", "application/javascript"); response.end(`window.PLAYGROUND_CONFIG={mode:${JSON.stringify(localMode ? "local" : "public")}};\n${bootstrap}`); return; }
    if (url.pathname === "/data/playgrounds.js") { response.setHeader("Content-Type", "application/javascript"); response.end(`window.PLAYGROUND_DATA=${JSON.stringify({ version: 1, playgrounds })};`); return; }
    if (url.pathname === mediaPath) { response.setHeader("Content-Type", "image/jpeg"); response.end(await readFile(path.join(root, "public-data", basePlayground.photos[0].url.slice(1)))); return; }
    const files = new Map([["/", ["index.html", "text/html"]], ["/app.js", ["app.js", "application/javascript"]], ["/styles.css", ["styles.css", "text/css"]], ["/favicon.svg", ["favicon.svg", "image/svg+xml"]]]);
    const file = files.get(url.pathname);
    if (!file) { response.statusCode = 404; response.end("Not found"); return; }
    let body = await readFile(path.join(root, file[0]));
    if (url.pathname === "/") body = body.toString("utf8").replace(/<script\b[^>]*src="https:[\s\S]*?<\/script>/g, "").replace(/<link\b[^>]*href="https:[^>]*>/g, "");
    response.setHeader("Content-Type", file[1]); response.end(body);
  } catch (error) { response.statusCode = 500; response.end(error.message); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const profile = await mkdtemp(path.join(tmpdir(), "davis-accessibility-qa-"));
const browser = spawn(process.env.EDGE_BINARY || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { windowsHide: true, stdio: "ignore" });
let socket;
let command;
const passed = [];
try {
  let port;
  for (let attempt = 0; attempt < 150 && !port; attempt++) { try { port = Number((await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]); } catch { await delay(100); } }
  assert(port, "Browser debugging must start.");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find((target) => target.type === "page" && !target.url.startsWith("chrome-extension:")).webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  socket.onmessage = (event) => { const message = JSON.parse(event.data); const waiter = pending.get(message.id); if (waiter) { pending.delete(message.id); clearTimeout(waiter.timer); message.error ? waiter.reject(Error(message.error.message)) : waiter.resolve(message.result); } };
  command = (method, params = {}) => new Promise((resolve, reject) => { const id = ++nextId; const timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout: ${method}`)); }, 10000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => { const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
  const wait = async (expression) => { for (let attempt = 0; attempt < 150; attempt++) { if (await evaluate(expression)) return; await delay(40); } throw Error(`Timed out: ${expression}`); };
  const check = (name) => { passed.push(name); console.log(`Accessibility browser: ${name}`); };
  const ids = () => evaluate("Array.from(document.querySelectorAll('[data-playground-id]')).map(x=>x.dataset.playgroundId).sort()");
  const choose = (key) => evaluate(`document.querySelector('input[name=accessibilityFeature][value=${key}]').click()`);
  const press = async (key, code, virtualKey) => { await command("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: virtualKey, ...(key === "Enter" ? { text: "\r" } : key === " " ? { text: " " } : {}) }); await command("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey }); };
  await command("Page.enable");
  await command("Page.bringToFront");
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await command("Page.navigate", { url: base });
  await wait("document.querySelector('#result-count')?.textContent==='7'");
  assert.equal(await evaluate("Boolean(document.querySelector('#feature-filter [value=accessible]'))"), false);
  assert.equal(await evaluate("document.querySelectorAll('input[name=accessibilityFeature]').length"), 7);
  assert.equal(await evaluate("window.__storageReads+window.__idbReads"), 0);
  await wait("document.querySelector('[data-playground-id=alpha] img')?.naturalWidth>0");
  assert.equal(await evaluate(`document.querySelector('[data-playground-id=alpha] img').src.endsWith(${JSON.stringify(mediaPath)})`), true);
  check("public mode exposes seven precise filters, ignores private overrides, and accepts /media image URLs");
  await evaluate("document.querySelector('#accessibility-filter summary').focus()");
  await press("Enter", "Enter", 13);
  assert.equal(await evaluate("document.querySelector('#accessibility-filter').open"), true);
  await evaluate("document.querySelector('input[name=accessibilityFeature][value=stepFree]').focus()");
  await press(" ", "Space", 32);
  assert.deepEqual(await ids(), ["alpha", "foxtrot", "gamma", "golf"]);
  await choose("adaptiveSwing");
  assert.deepEqual(await ids(), ["alpha", "foxtrot", "golf"]);
  assert.equal(await evaluate("window.__qaMarkers.length"), 3);
  await press("Escape", "Escape", 27);
  assert.equal(await evaluate("!document.querySelector('#accessibility-filter').open && document.activeElement.matches('#accessibility-filter summary')"), true);
  assert.equal(await evaluate("document.querySelector('#accessibility-filter-count').textContent"), "2 selected");
  assert.equal(await evaluate("!document.querySelector('#accessibility-filter-active').hidden && document.querySelector('#accessibility-filter-active').textContent.includes('Adaptive swing')"), true);
  check("keyboard controls work; all selected yes observations are required and map markers track the results");
  await evaluate("document.querySelector('#accessibility-filter summary').click();document.querySelector('#accessibility-include-partial').click()");
  assert.deepEqual(await ids(), ["alpha", "beta", "foxtrot", "golf"]);
  assert.equal(await evaluate("window.__qaMarkers.length"), 4);
  assert.equal((await ids()).includes("delta") || (await ids()).includes("epsilon"), false);
  check("partial observations require explicit opt-in, while unknown and no observations never match");
  await evaluate("document.querySelector('#clear-filters-button').click();document.querySelectorAll('input[name=accessibilityFeature]').forEach(x=>x.checked=true);document.querySelector('#accessibility-filter').dispatchEvent(new Event('change',{bubbles:true}))");
  assert.deepEqual(await ids(), ["golf"]);
  assert.equal(await evaluate("document.querySelector('#accessibility-filter-count').textContent"), "7 selected");
  check("all seven observation keys map correctly and combine with AND semantics");
  await evaluate("document.querySelector('#clear-filters-button').click()");
  await choose("stepFree"); await choose("adaptiveSwing");
  await evaluate("document.querySelector('#accessibility-include-partial').click();document.querySelector('#search-input').value='Alpha';document.querySelector('#search-input').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#age-filter').value='2–5';document.querySelector('#age-filter').dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#feature-filter').value='swings';document.querySelector('#feature-filter').dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#status-filter').value='started';document.querySelector('#status-filter').dispatchEvent(new Event('change',{bubbles:true}))");
  assert.deepEqual(await ids(), ["alpha"]);
  assert.equal(await evaluate("window.__qaMarkers.length"), 1);
  await evaluate("document.querySelector('#clear-accessibility-filters').click()");
  assert.deepEqual(await ids(), ["alpha"]);
  assert.equal(await evaluate("document.querySelector('#search-input').value==='Alpha' && document.querySelector('#feature-filter').value==='swings' && document.querySelector('#age-filter').value==='2–5' && document.querySelector('#status-filter').value==='started'"), true);
  assert.equal(await evaluate("document.querySelectorAll('input[name=accessibilityFeature]:checked').length===0 && !document.querySelector('#accessibility-include-partial').checked"), true);
  await evaluate("document.querySelector('#clear-filters-button').click()");
  assert.equal((await ids()).length, 7);
  assert.equal(await evaluate("window.__qaMarkers.length"), 7);
  assert.equal(await evaluate("document.querySelector('#accessibility-filter-count').textContent"), "Any");
  check("search, age, equipment, and status combine; accessibility-only and overall clear reset the intended controls");
  for (const [width, height] of [[390, 844], [320, 568]]) {
    await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
    await evaluate("document.querySelector('#accessibility-filter').open=true");
    await delay(100);
    assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"), true);
    assert.equal(await evaluate("document.querySelector('.accessibility-filter-panel').clientHeight<=innerHeight*.42+1"), true);
    assert.equal(await evaluate("document.querySelector('.intro').getBoundingClientRect().bottom<=innerHeight*.205"), true);
  }
  check("native filter panel remains scrollable and fits narrow mobile viewports without growing the banner");
  localMode = true;
  await command("Page.navigate", { url: `${base}/?local=1` });
  await wait("document.querySelector('#result-count')?.textContent==='7' && window.__storageReads>0 && window.__idbReads>0");
  await choose("stepFree"); await choose("adaptiveSwing");
  assert.deepEqual(await ids(), ["alpha", "beta", "foxtrot", "golf"]);
  assert.equal(await evaluate("document.querySelector('#accessibility-include-partial').checked"), false);
  await evaluate("document.querySelector('#clear-filters-button').click()");
  assert.equal((await ids()).length, 7);
  assert.deepEqual(await evaluate("window.__qaErrors"), []);
  check("local notebook mode uses the same filters and honors locally recorded observations without changing data");
  console.log(JSON.stringify({ passed, productionRequests: 0 }));
} finally {
  if (command) await Promise.race([command("Browser.close").catch(() => {}), delay(1000)]);
  socket?.close(); browser.kill(); server.close();
  await delay(300);
  const prefix = path.join(path.resolve(tmpdir()), "davis-accessibility-qa-");
  if (path.resolve(profile).startsWith(prefix)) await rm(profile, { recursive: true, force: true }).catch(() => {});
}
