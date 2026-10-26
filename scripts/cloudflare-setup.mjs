import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const domain = "davisplaygrounds.org";
const generated = path.join(root, ".generated");
const credentials = process.env.CLOUDFLARE_API_TOKEN || await oauthToken();

async function oauthToken() {
  const directory = process.env.APPDATA ? path.join(process.env.APPDATA, "xdg.config", ".wrangler", "config") : path.join(os.homedir(), ".config", ".wrangler", "config");
  const config = await readFile(path.join(directory, "default.toml"), "utf8");
  const token = config.match(/(?:^|\n)oauth_token\s*=\s*"([^"\r\n]+)"/);
  if (!token) throw new Error("Sign in using Wrangler first.");
  return token[1];
}

async function api(resource, options = {}) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${resource}`, {
    ...options,
    headers: { Authorization: `Bearer ${credentials}`, "Content-Type": "application/json", ...options.headers },
  });
  const body = await response.json();
  if (!response.ok || !body.success) {
    const error = new Error(`Cloudflare request failed (${response.status}): ${(body.errors || []).map((item) => item.message).join("; ")}`);
    error.status = response.status;
    throw error;
  }
  return body.result;
}

const accounts = await api("/accounts");
const zones = await api(`/zones?name=${encodeURIComponent(domain)}`);
if (zones.length !== 1) throw new Error("The signed-in account must contain the davisplaygrounds.org zone.");
const zone = zones[0];
const account = accounts.find((item) => item.id === zone.account.id);
if (!account) throw new Error("The domain's Cloudflare account is not accessible.");
let organization = null;
let accessApiAvailable = false;
try {
  organization = await api(`/accounts/${account.id}/access/organizations`);
  accessApiAvailable = true;
} catch (error) {
  if (![401, 403, 404].includes(error.status)) throw error;
}

const command = process.argv[2] || "inspect";
if (command === "inspect") {
  console.log(JSON.stringify({ accountId: account.id, zoneId: zone.id, zoneStatus: zone.status, domain, accessApiAvailable, accessTeamDomain: organization?.auth_domain || null }));
} else if (command === "worker-status") {
  let subdomain = null;
  try { subdomain = await api(`/accounts/${account.id}/workers/subdomain`); }
  catch (error) { if (![400, 404].includes(error.status)) throw error; }
  const routes = await api(`/accounts/${account.id}/workers/scripts/davis-playgrounds/subdomain`);
  const schedules = await api(`/accounts/${account.id}/workers/scripts/davis-playgrounds/schedules`);
  console.log(JSON.stringify({ worker: 'davis-playgrounds', accountSubdomain: subdomain?.subdomain || null,
    workersDevEnabled: routes.enabled, previewsEnabled: routes.previews_enabled,
    cronSchedules: (schedules.schedules || []).map((item) => item.cron) }));
} else if (command === "turnstile") {
  const widgets = await api(`/accounts/${account.id}/challenges/widgets`);
  let widget = widgets.find((item) => item.name === "Davis Playgrounds suggestions" && item.domains?.includes(domain));
  if (widget) widget = await api(`/accounts/${account.id}/challenges/widgets/${widget.sitekey}`);
  else widget = await api(`/accounts/${account.id}/challenges/widgets`, {
    method: "POST",
    body: JSON.stringify({ name: "Davis Playgrounds suggestions", domains: [domain, `www.${domain}`], mode: "managed", bot_fight_mode: false, clearance_level: "no_clearance" }),
  });
  if (!widget.sitekey || !widget.secret) throw new Error("Cloudflare did not return the widget credentials.");
  const secretFile = path.join(generated, "cloudflare-secrets.json");
  let prior = {};
  try { prior = JSON.parse(await readFile(secretFile, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const secrets = { ...prior, TURNSTILE_SITE_KEY: widget.sitekey, TURNSTILE_SECRET_KEY: widget.secret, RATE_LIMIT_SALT: prior.RATE_LIMIT_SALT || randomBytes(32).toString("hex") };
  await mkdir(generated, { recursive: true });
  await writeFile(secretFile, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ accountId: account.id, zoneId: zone.id, domain, sitekey: widget.sitekey, secretFile: ".generated/cloudflare-secrets.json", secretValuesPrinted: false }));
} else {
  throw new Error("Supported commands: inspect, worker-status, turnstile");
}
