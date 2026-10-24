import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { accessConfiguration, authenticateModerator } from '../auth.js';

const env = { CF_ACCESS_TEAM_DOMAIN: 'playground-team.cloudflareaccess.com', CF_ACCESS_AUD: 'expected-audience', MODERATOR_EMAILS: 'owner@example.org' };
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = await exportJWK(publicKey);
jwk.kid = 'test-key';
const keys = createLocalJWKSet({ keys: [jwk] });
function sign({ email = 'owner@example.org', audience = env.CF_ACCESS_AUD, issuer = `https://${env.CF_ACCESS_TEAM_DOMAIN}`, expiration = '5m' } = {}) {
  return new SignJWT({ email }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setIssuedAt().setSubject('moderator-id').setIssuer(issuer).setAudience(audience).setExpirationTime(expiration).sign(privateKey);
}
const request = (token, extras = {}) => new Request('https://davisplaygrounds.org/api/admin/session', { headers: { ...(token ? { 'Cf-Access-Jwt-Assertion': token } : {}), ...extras } });

test('auth verifies the signed Access token before returning an allowlisted moderator', async () => {
  assert.deepEqual(await authenticateModerator(request(await sign()), env, keys), { email: 'owner@example.org' });
});

test('missing configuration fails closed', async () => {
  for (const key of ['CF_ACCESS_TEAM_DOMAIN', 'CF_ACCESS_AUD', 'MODERATOR_EMAILS']) {
    await assert.rejects(authenticateModerator(request(), { ...env, [key]: '' }, keys), { status: 503 });
  }
  assert.throws(() => accessConfiguration({ ...env, CF_ACCESS_TEAM_DOMAIN: 'evil.invalid/path' }), { status: 503 });
});

test('untrusted email headers, forged assertions, wrong claims and expired tokens cannot authorize', async () => {
  await assert.rejects(authenticateModerator(request(null, { 'Cf-Access-Authenticated-User-Email': 'owner@example.org' }), env, keys), { status: 401 });
  await assert.rejects(authenticateModerator(request('fake.token.value'), env, keys), { status: 401 });
  for (const options of [{ email: 'someone@example.org' }, { audience: 'another-application' }, { issuer: 'https://attacker.cloudflareaccess.com' }, { expiration: Math.floor(Date.now() / 1000) - 60 }]) {
    await assert.rejects(authenticateModerator(request(await sign(options)), env, keys), { status: 401 });
  }
  const forged = await new SignJWT({ email: 'owner@example.org' }).setProtectedHeader({ alg: 'HS256' }).setIssuer(`https://${env.CF_ACCESS_TEAM_DOMAIN}`).setAudience(env.CF_ACCESS_AUD).setIssuedAt().setSubject('moderator').setExpirationTime('5m').sign(new TextEncoder().encode('fake-secret-with-at-least-32-bytes'));
  await assert.rejects(authenticateModerator(request(forged), env, keys), { status: 401 });
});
