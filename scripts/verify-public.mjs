import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const origin = new URL(process.argv[2] || "https://davisplaygrounds.org").origin;
assert(new URL(origin).protocol === "https:" || new URL(origin).hostname === "127.0.0.1", "Use HTTPS for a public site.");
async function get(route) {
  return fetch(new URL(route, origin), { redirect: "manual", signal: AbortSignal.timeout(30000) });
}
const home = await get("/");
assert.equal(home.status, 200, "Home page must load.");
assert.equal(home.headers.get("x-content-type-options"), "nosniff");
assert(home.headers.get("content-security-policy"), "Public assets must carry security headers.");
assert(!home.headers.get("content-security-policy").includes("'wasm-unsafe-eval'"), "Moderator-only WebAssembly permission leaked to the public site.");
assert(home.headers.get("cache-control")?.includes("no-transform"), "HTML must prevent proxy analytics injection.");
const html = await home.text();
assert(html.includes("Davis Playgrounds"));
assert(html.includes('id="accessibility-filter"') && html.includes('value="rampedStructure"'), "Specific accessibility filters are missing.");
assert(!html.includes("static.cloudflareinsights.com/beacon"), "Unexpected analytics injection.");
assert.equal((await get("/favicon.svg")).status, 200);
const response = await get("/api/catalog");
assert.equal(response.status, 200);
const text = await response.text();
assert(!/"(?:privateNotes|reviews|favorites|removalNotes|removedAt)"\s*:/.test(text), "Private notebook fields leaked.");
const { playgrounds } = JSON.parse(text);
assert(playgrounds.length > 0);
assert.equal(new Set(playgrounds.map((pg) => pg.id)).size, playgrounds.length);
const configResponse = await get("/api/config");
assert.equal(configResponse.status, 200);
const config = await configResponse.json();
assert.equal(config.mode, "public");
assert.equal(typeof config.submissionsEnabled, "boolean");
assert.deepEqual(Object.keys(config).sort(), ["mode", "submissionsEnabled", "turnstileSiteKey"]);
const reviewsResponse = await get(`/api/reviews?playgroundId=${encodeURIComponent(playgrounds[0].id)}`);
assert.equal(reviewsResponse.status, 200, "Public reviews must be available.");
const reviews = await reviewsResponse.json();
assert(Array.isArray(reviews.reviews) && reviews.reviews.length <= 20);
assert.equal(reviews.page, 1);
assert.equal(typeof reviews.hasMore, "boolean");
assert(Number.isSafeInteger(reviews.summary?.reviewCount) && reviews.summary.reviewCount >= 0);
assert(Number.isSafeInteger(reviews.summary?.ratingCount) && reviews.summary.ratingCount >= 0);
assert(reviews.summary.averageRating === null || (reviews.summary.averageRating >= 1 && reviews.summary.averageRating <= 5));
const publicReviewFields = new Set(["id", "playgroundId", "displayName", "visitedAt", "overall", "fun", "condition", "shade", "crowding", "childAges", "comment", "createdAt", "publishedAt"]);
assert(reviews.reviews.every((review) => Object.keys(review).every((key) => publicReviewFields.has(key))), "Private review moderation fields leaked.");

for (const route of ["/admin/", "/admin/photo-upload.js", "/api/admin/session", "/api/admin/reviews", "/api/admin/notifications",
  "/api/admin/submissions/00000000-0000-4000-8000-000000000000/photos", "/api/admin/media/00000000-0000-4000-8000-000000000000.jpg", "/%61dmin/", "/admin%2findex.html"]) {
  const blocked = await get(route);
  assert([302, 303, 307, 308, 400, 401, 403, 503].includes(blocked.status), `Moderator route unexpectedly public: ${route}`);
}
for (const route of ["/.generated/cloudflare-secrets.json", "/.git/config", "/worker/index.js"]) {
  assert.equal((await get(route)).status, 404, `Unexpected build artifact published: ${route}`);
}
assert.equal((await get('/media/00000000-0000-4000-8000-000000000000.jpg')).status, 404);
const photoUrls = [...new Set(playgrounds.flatMap((pg) => pg.photos || []).map((photo) => photo.url).filter((url) => /^\/(photos|media)\//.test(url)))];
let checked = 0;
let totalBytes = 0;
const queue = [...photoUrls];
await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
  while (queue.length) {
    const url = queue.shift();
    const moderatorPhoto = /^\/media\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.jpg$/.test(url);
    assert(moderatorPhoto || /^\/photos\/[a-f0-9]{64}\.(jpg|png|webp)$/.test(url), "Unsafe photo URL.");
    const image = await get(url);
    assert.equal(image.status, 200, `Missing photo: ${url}`);
    const bytes = Buffer.from(await image.arrayBuffer());
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (moderatorPhoto) {
      assert.equal(image.headers.get('content-type'), 'image/jpeg');
      assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(image.headers.get('etag'), `"sha256-${hash}"`, `Photo content mismatch: ${url}`);
      assert(bytes.length <= 350 * 1024 && bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217);
    } else assert.equal(hash, url.split("/").pop().split(".")[0], `Photo content mismatch: ${url}`);
    totalBytes += bytes.length;
    checked++;
  }
}));
console.log(JSON.stringify({ origin, playgrounds: playgrounds.length, verifiedPhotos: checked, photoMiB: +(totalBytes / 1024 / 1024).toFixed(2), submissionsEnabled: config.submissionsEnabled, publicReviews: "passed", protectedRoutes: "passed", privateArtifactChecks: "passed", photoIntegrity: "passed" }));
