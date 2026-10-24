import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// These arguments are public Access configuration, not passwords or API tokens.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
assert(args.length === 6, "Usage: node scripts/configure-moderator.mjs --team TEAM.cloudflareaccess.com --aud AUD --email MODERATOR_EMAIL");
const options = Object.fromEntries(Array.from({ length: args.length / 2 }, (_, i) => [args[i * 2], args[i * 2 + 1]]));
assert(Object.keys(options).length === 3 && ["--team", "--aud", "--email"].every((key) => options[key]), "Supply --team, --aud, and --email once each.");
const team = options["--team"].replace(/^https:\/\//, "").replace(/\/$/, "").toLowerCase();
const aud = options["--aud"].trim();
const email = options["--email"].trim().toLowerCase();
assert(/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team), "Invalid Cloudflare Access team domain.");
assert(/^[a-f0-9]{64}$/.test(aud), "Copy the 64-character Application Audience (AUD) value.");
assert(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), "Invalid moderator email.");
const filename = path.join(root, ".generated/cloudflare-secrets.json");
const secrets = JSON.parse(await readFile(filename, "utf8"));
assert(secrets.TURNSTILE_SITE_KEY && secrets.TURNSTILE_SECRET_KEY && secrets.RATE_LIMIT_SALT, "Run scripts/cloudflare-setup.mjs turnstile first.");
Object.assign(secrets, { CF_ACCESS_TEAM_DOMAIN: team, CF_ACCESS_AUD: aud, MODERATOR_EMAILS: email });
await writeFile(filename, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
console.log(JSON.stringify({ configured: true, file: ".generated/cloudflare-secrets.json", secretValuesPrinted: false }));
