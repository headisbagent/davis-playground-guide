import { createRemoteJWKSet, jwtVerify } from 'jose';
import { HttpError } from './validation.js';

const keySets = new Map();

export function accessConfiguration(env) {
  const domain = String(env.CF_ACCESS_TEAM_DOMAIN || '').replace(/^https:\/\//u, '').replace(/\/$/u, '');
  const audience = String(env.CF_ACCESS_AUD || '').trim();
  const emails = String(env.MODERATOR_EMAILS || '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean);
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/u.test(domain) || !audience || emails.length === 0
    || emails.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email))) {
    throw new HttpError(503, 'Moderator sign-in is not configured.');
  }
  return { issuer: `https://${domain}`, audience, emails };
}

export async function authenticateModerator(request, env, testKeySet) {
  const { issuer, audience, emails } = accessConfiguration(env);
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token || token.length > 16384) throw new HttpError(401, 'Moderator sign-in is required.');
  try {
    let keys = testKeySet;
    if (!keys) {
      if (!keySets.has(issuer)) keySets.set(issuer, createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)));
      keys = keySets.get(issuer);
    }
    const { payload } = await jwtVerify(token, keys, {
      issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'sub', 'email'], clockTolerance: 5,
    });
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (!emails.includes(email)) throw new Error('Not a moderator');
    return { email };
  } catch {
    throw new HttpError(401, 'Moderator sign-in is required.');
  }
}
