'use strict';

// The server as a host would run it: a real process, configured through its
// environment, started, stopped and started again.

const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HERE = { lat: 40.7484, lng: -73.9857 };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'spotswap-server-'));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const running = new Set();
test.after(() => {
  for (const child of running) child.kill('SIGKILL');
});

// Starts the server with exactly this environment and waits until it answers.
async function start(env) {
  const port = await freePort();
  const child = spawn(process.execPath, ['server/server.js'], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.on('exit', (code) => {
    running.delete(child);
    resolve(code);
  }));

  const base = `http://localhost:${port}`;
  const call = (pathname, { method = 'GET', token, body, headers } = {}) => fetch(`${base}${pathname}`, {
    method,
    redirect: 'manual',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  for (let i = 0; i < 100 && !output.includes('listening on'); i++) {
    if (child.exitCode !== null) break;
    await wait(50);
  }
  return {
    base,
    call,
    json: async (pathname, options) => (await call(pathname, options)).json(),
    output: () => output,
    started: output.includes('listening on'),
    exited,
    stop: () => {
      child.kill('SIGTERM');
      return exited;
    },
  };
}

// Sign in on a server that shows codes on screen, and finish the profile.
async function signUp(server, login, name = 'Pat') {
  const { devCode } = await server.json('/api/auth/request', { method: 'POST', body: { login } });
  const { token } = await server.json('/api/auth/verify', { method: 'POST', body: { login, code: devCode } });
  await server.call('/api/me', {
    method: 'PUT', token,
    body: { name, neighborhood: 'restart-hood', vehicle: { make: 'Honda', model: 'Civic' }, acceptTerms: true },
  });
  await server.call('/api/me/area', { method: 'PUT', token, body: { pin: HERE, radiusBlocks: 5 } });
  return token;
}

// ---------- data that outlives the process ----------

test('with DATA_FILE set, accounts, sessions and open spots survive a restart', async () => {
  const dataFile = path.join(tmp(), 'data', 'spotswap.json');
  const env = { DATA_FILE: dataFile, DEV_SHOW_LOGIN_CODES: '1' };

  let server = await start(env);
  assert.ok(server.started, server.output());
  assert.match(server.output(), /Data is kept in/);
  const token = await signUp(server, 'keeper@example.com', 'Keeper');
  const { spot } = await server.json('/api/spots', { method: 'POST', token, body: { mode: 'warming', pos: HERE, note: 'by the gate' } });
  // A code that was asked for but not yet used when the server stops.
  await server.call('/api/auth/request', { method: 'POST', body: { login: 'pending@example.com' } });

  assert.strictEqual(await server.stop(), 0, 'it shuts down cleanly when the host asks');
  assert.strictEqual(fs.statSync(dataFile).mode & 0o777, 0o600);
  assert.strictEqual(fs.statSync(`${dataFile}.key`).mode & 0o777, 0o600);
  const onDisk = JSON.parse(fs.readFileSync(dataFile, 'utf8')).state;
  assert.deepStrictEqual(onDisk.loginCodes, {}, 'sign-in codes are never written down');
  assert.deepStrictEqual(onDisk.streamTickets, {});
  assert.ok(!fs.readFileSync(dataFile, 'utf8').includes(token), 'nor is a session token, only its hash');

  server = await start(env);
  const me = await server.json('/api/me', { token });
  assert.strictEqual(me.user.email, 'keeper@example.com', 'still signed in, on the same account');
  assert.strictEqual(me.user.name, 'Keeper');
  assert.deepStrictEqual(me.user.pin, HERE);
  assert.strictEqual(me.user.termsAccepted, true);
  const state = await server.json('/api/state', { token });
  assert.strictEqual(state.spots.length, 1);
  assert.strictEqual(state.spots[0].id, spot.id);
  assert.strictEqual(state.spots[0].note, 'by the gate');

  // Something changed after the restart is saved too, without waiting for a shutdown.
  await server.call(`/api/spots/${spot.id}/cancel`, { method: 'POST', token, body: {} });
  await wait(600);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(dataFile, 'utf8')).state.spots, {});
  await server.stop();
});

test('without DATA_FILE nothing is kept, and the server says so', async () => {
  let server = await start({ DEV_SHOW_LOGIN_CODES: '1' });
  assert.match(server.output(), /Data is in memory only/);
  const token = await signUp(server, 'gone@example.com');
  assert.strictEqual((await server.call('/api/me', { token })).status, 200);
  await server.stop();
  server = await start({ DEV_SHOW_LOGIN_CODES: '1' });
  assert.strictEqual((await server.call('/api/me', { token })).status, 401);
  await server.stop();
});

test('a damaged data file stops the server instead of being overwritten', async () => {
  const dataFile = path.join(tmp(), 'spotswap.json');
  fs.writeFileSync(dataFile, '{"format":1,"state":{"users":{"u1":');
  const server = await start({ DATA_FILE: dataFile });
  assert.notStrictEqual(await server.exited, 0);
  assert.strictEqual(server.started, false);
  assert.match(server.output(), /Refusing to start/);
  assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), '{"format":1,"state":{"users":{"u1":', 'left exactly as it was');
});

// ---------- limits per network address ----------

test('one network address can only ask for so many sign-in codes', async () => {
  const server = await start({ DEV_SHOW_LOGIN_CODES: '1', RATE_LIMIT_CODES: '3', RATE_LIMIT_GUESSES: '2' });
  for (let i = 0; i < 3; i++) {
    const res = await server.call('/api/auth/request', { method: 'POST', body: { login: `flood${i}@example.com` } });
    assert.strictEqual(res.status, 200);
  }
  const refused = await server.call('/api/auth/request', { method: 'POST', body: { login: 'flood3@example.com' } });
  assert.strictEqual(refused.status, 429);
  assert.ok(Number(refused.headers.get('retry-after')) > 0);
  assert.match((await refused.json()).error, /too many requests from this network/);

  // Guessing codes is limited separately, and the rest of the app is unaffected.
  for (let i = 0; i < 2; i++) {
    assert.strictEqual((await server.call('/api/auth/verify', { method: 'POST', body: { login: 'flood0@example.com', code: '000000' } })).status, 401);
  }
  assert.strictEqual((await server.call('/api/auth/verify', { method: 'POST', body: { login: 'flood0@example.com', code: '000000' } })).status, 429);
  assert.strictEqual((await server.call('/api/config')).status, 200);
  // A header claiming to be someone else changes nothing when no proxy is trusted.
  const spoofed = await server.call('/api/auth/request', {
    method: 'POST', body: { login: 'flood4@example.com' }, headers: { 'X-Forwarded-For': '203.0.113.9' },
  });
  assert.strictEqual(spoofed.status, 429);
  await server.stop();
});

test('behind a proxy, the limit follows the visitor the proxy reports', async () => {
  const server = await start({ DEV_SHOW_LOGIN_CODES: '1', RATE_LIMIT_CODES: '2', TRUST_PROXY: '1' });
  const ask = (login, forwardedFor) => server.call('/api/auth/request', {
    method: 'POST', body: { login }, headers: { 'X-Forwarded-For': forwardedFor, 'X-Forwarded-Proto': 'https' },
  });
  assert.strictEqual((await ask('a1@example.com', '198.51.100.1')).status, 200);
  assert.strictEqual((await ask('a2@example.com', '198.51.100.1')).status, 200);
  assert.strictEqual((await ask('a3@example.com', '198.51.100.1')).status, 429);
  assert.strictEqual((await ask('b1@example.com', '198.51.100.2')).status, 200, 'another visitor is not affected');
  // Whatever the visitor typed into the header themselves comes before the proxy's entry and is ignored.
  assert.strictEqual((await ask('a4@example.com', '10.9.9.9, 198.51.100.1')).status, 429);
  await server.stop();
});

test('on a recognized hosting platform the proxy in front is trusted without being told', async () => {
  const server = await start({ DEV_SHOW_LOGIN_CODES: '1', RATE_LIMIT_CODES: '1', FLY_APP_NAME: 'spotswap-test' });
  const ask = (login, forwardedFor) => server.call('/api/auth/request', {
    method: 'POST', body: { login }, headers: { 'X-Forwarded-For': forwardedFor, 'X-Forwarded-Proto': 'https' },
  });
  assert.strictEqual((await ask('p1@example.com', '198.51.100.7')).status, 200);
  assert.strictEqual((await ask('p2@example.com', '198.51.100.7')).status, 429);
  assert.strictEqual((await ask('p3@example.com', '198.51.100.8')).status, 200, 'visitors are told apart');
  assert.strictEqual((await server.call('/', { headers: { 'X-Forwarded-Proto': 'https' } })).headers.get('strict-transport-security'), 'max-age=31536000');
  await server.stop();

  // TRUST_PROXY still has the last word.
  const direct = await start({ DEV_SHOW_LOGIN_CODES: '1', RATE_LIMIT_CODES: '1', FLY_APP_NAME: 'spotswap-test', TRUST_PROXY: '0' });
  const askDirect = (login, forwardedFor) => direct.call('/api/auth/request', { method: 'POST', body: { login }, headers: { 'X-Forwarded-For': forwardedFor } });
  assert.strictEqual((await askDirect('d1@example.com', '198.51.100.7')).status, 200);
  assert.strictEqual((await askDirect('d2@example.com', '198.51.100.8')).status, 429);
  await direct.stop();
});

// ---------- what is served, and how ----------

test('pages carry their security headers; files are compressed and revalidated', async () => {
  const server = await start({});
  const page = await server.call('/', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.strictEqual(page.status, 200);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'(;|$)/, 'only this site’s own scripts can run');
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /connect-src 'self' https: https:\/\/tiles\.openfreemap\.org https:\/\/tile\.openstreetmap\.org/);
  assert.strictEqual(page.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(page.headers.get('x-frame-options'), 'DENY');
  assert.strictEqual(page.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.match(page.headers.get('permissions-policy'), /geolocation=\(self\)/);
  assert.strictEqual(page.headers.get('strict-transport-security'), null, 'not over plain http');
  assert.strictEqual(page.headers.get('content-encoding'), 'gzip');
  assert.strictEqual(page.headers.get('cache-control'), 'no-cache');
  assert.match(await page.text(), /<title>SpotSwap<\/title>/);

  const again = await server.call('/', { headers: { 'If-None-Match': page.headers.get('etag') } });
  assert.strictEqual(again.status, 304);

  const library = await server.call('/vendor/maplibre-gl/maplibre-gl.js', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.strictEqual(library.headers.get('cache-control'), 'public, max-age=604800');
  assert.strictEqual(library.headers.get('content-encoding'), 'gzip');
  assert.ok(Number(library.headers.get('content-length')) < 400000, 'about a third of its size on the wire');
  assert.strictEqual(library.headers.get('content-security-policy'), null, 'the policy belongs to pages');

  const icon = await server.call('/icons/icon-512.png');
  assert.strictEqual(icon.headers.get('content-type'), 'image/png');
  assert.strictEqual(icon.headers.get('content-encoding'), null);
  const manifest = await server.json('/manifest.webmanifest');
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'));
  for (const entry of manifest.icons) assert.strictEqual((await server.call(entry.src)).status, 200, entry.src);

  const head = await server.call('/styles.css', { method: 'HEAD' });
  assert.strictEqual(head.status, 200);
  assert.strictEqual(await head.text(), '');
  assert.strictEqual((await server.call('/styles.css', { method: 'POST', body: {} })).status, 405);
  assert.strictEqual((await server.call('/nothing-here.js')).status, 404);
  // The server's own source is not something it serves.
  for (const sneaky of ['/%2e%2e/server/core.js', '/..%2fserver%2fcore.js', '/legal/../../package.json']) {
    assert.strictEqual((await server.call(sneaky)).status, 404, sneaky);
  }

  const api = await server.call('/api/config');
  assert.strictEqual(api.headers.get('cache-control'), 'no-store');
  assert.strictEqual(api.headers.get('x-content-type-options'), 'nosniff');
  assert.deepStrictEqual(await (await server.call('/healthz')).json(), { ok: true });
  await server.stop();
});

test('the terms, privacy and account-deletion pages name whoever runs the service', async () => {
  let server = await start({ OPERATOR_NAME: 'Maple & <Sons> Parking Co-op', SUPPORT_EMAIL: 'help@example.org' });
  for (const [address, heading] of [['/terms', 'Terms and community rules'], ['/privacy', 'Privacy Policy'], ['/delete-account', 'Deleting your SpotSwap account']]) {
    const res = await server.call(address);
    assert.strictEqual(res.status, 200, address);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    assert.ok(res.headers.get('content-security-policy'));
    const html = await res.text();
    assert.ok(html.includes(`<h1>${heading}</h1>`), address);
    assert.ok(html.includes('Maple &#38; &#60;Sons&#62; Parking Co-op'), 'the name is shown as text, not as markup');
    assert.ok(!html.includes('<Sons>'));
    assert.ok(!/\{\{\w+\}\}/.test(html), 'nothing left to fill in');
  }
  assert.ok((await (await server.call('/delete-account')).text()).includes('mailto:help@example.org'));
  assert.ok((await (await server.call('/terms')).text()).includes('Version 2026-12'));
  assert.deepStrictEqual((await server.json('/api/config')).operator, { name: 'Maple & <Sons> Parking Co-op', supportEmail: 'help@example.org' });
  await server.stop();

  server = await start({});
  assert.ok((await (await server.call('/privacy')).text()).includes('[operator name not set]'), 'an unfinished setup is visible, not blank');
  await server.stop();
});

test('the Android app link file exists only once the app is configured', async () => {
  let server = await start({});
  assert.strictEqual((await server.call('/.well-known/assetlinks.json')).status, 404);
  await server.stop();

  server = await start({
    ANDROID_PACKAGE_NAME: 'org.example.spotswap',
    ANDROID_SHA256_FINGERPRINTS: 'AA:BB:CC, DD:EE:FF',
  });
  const res = await server.call('/.well-known/assetlinks.json');
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.deepStrictEqual(await res.json(), [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: 'org.example.spotswap', sha256_cert_fingerprints: ['AA:BB:CC', 'DD:EE:FF'] },
  }]);
  await server.stop();
});

// ---------- production ----------

test('in production: https is insisted on, codes are never shown, and nothing is sent without a way to send it', async () => {
  const server = await start({ NODE_ENV: 'production', TRUST_PROXY: '1', DEV_SHOW_LOGIN_CODES: '1' });
  assert.match(server.output(), /MAILER_MODULE is not set/);
  assert.match(server.output(), /OPERATOR_NAME and SUPPORT_EMAIL are not set/);
  assert.match(server.output(), /Sign in with a mobile number: off/);

  const plain = await server.call('/some/page?x=1', { headers: { 'X-Forwarded-Proto': 'http' } });
  assert.strictEqual(plain.status, 308);
  assert.strictEqual(plain.headers.get('location'), `${server.base.replace('http:', 'https:')}/some/page?x=1`, 'the same address, over https');
  assert.strictEqual((await server.call('/healthz', { headers: { 'X-Forwarded-Proto': 'http' } })).status, 200, 'the host’s own check is answered directly');

  const secure = await server.call('/', { headers: { 'X-Forwarded-Proto': 'https', 'Accept-Encoding': 'br' } });
  assert.strictEqual(secure.status, 200);
  assert.strictEqual(secure.headers.get('strict-transport-security'), 'max-age=31536000');
  assert.strictEqual(secure.headers.get('content-encoding'), 'br');

  const https = { 'X-Forwarded-Proto': 'https' };
  assert.deepStrictEqual((await server.json('/api/config', { headers: https })).signIn, { phone: false, defaultCountryCode: '1' });
  const byEmail = await server.call('/api/auth/request', { method: 'POST', body: { login: 'someone@example.com' }, headers: https });
  assert.strictEqual(byEmail.status, 503);
  assert.ok(!('devCode' in (await byEmail.json())));
  const byPhone = await server.call('/api/auth/request', { method: 'POST', body: { login: '415-555-0100' }, headers: https });
  assert.strictEqual(byPhone.status, 400, 'a number is not accepted when texts cannot be sent');
  assert.strictEqual((await server.call('/api/admin/reports', { headers: https, token: 'anything' })).status, 404);
  await server.stop();
});

test('in production with delivery modules: codes go out through them, and texts are capped', async () => {
  const dir = tmp();
  const outbox = path.join(dir, 'outbox.txt');
  const delivery = path.join(dir, 'delivery.js');
  fs.writeFileSync(delivery, `
    const fs = require('fs');
    exports.sendLoginCode = async (to, code) => fs.appendFileSync(${JSON.stringify(outbox)}, to + ' ' + code + '\\n');
  `);
  const server = await start({
    NODE_ENV: 'production', MAILER_MODULE: delivery, SMS_MODULE: delivery, SMS_HOURLY_CAP: '2',
    ADMIN_TOKEN: 'operator-token-0123456789-abcdefghijkl', OPERATOR_NAME: 'Test Co', SUPPORT_EMAIL: 'help@example.org',
  });
  assert.ok(server.started, server.output());
  assert.match(server.output(), /Sign in with a mobile number: on/);
  assert.match(server.output(), /Admin routes are on/);

  const asked = await server.call('/api/auth/request', { method: 'POST', body: { login: 'real@example.com' } });
  assert.deepStrictEqual(await asked.json(), { ok: true, sentBy: 'email' });
  const [, code] = fs.readFileSync(outbox, 'utf8').trim().split(' ');
  const { token, user } = await server.json('/api/auth/verify', { method: 'POST', body: { login: 'real@example.com', code } });
  assert.strictEqual(user.email, 'real@example.com');
  assert.strictEqual((await server.call('/api/me', { token })).status, 200);

  assert.strictEqual((await server.call('/api/auth/request', { method: 'POST', body: { login: '415-555-0101' } })).status, 200);
  assert.strictEqual((await server.call('/api/auth/request', { method: 'POST', body: { login: '415-555-0102' } })).status, 200);
  const capped = await server.call('/api/auth/request', { method: 'POST', body: { login: '415-555-0103' } });
  assert.strictEqual(capped.status, 429, 'no more than SMS_HOURLY_CAP texts in an hour, whoever asks');
  assert.match((await capped.json()).error, /sign in with your email instead/);
  assert.strictEqual(fs.readFileSync(outbox, 'utf8').trim().split('\n').length, 3, 'the refused one was not sent');

  assert.deepStrictEqual((await server.json('/api/admin/reports', { token: 'operator-token-0123456789-abcdefghijkl' })).reports, []);
  await server.stop();
});

test('a review account can be switched on for app-store reviewers', async () => {
  const dir = tmp();
  const outbox = path.join(dir, 'outbox.txt');
  const delivery = path.join(dir, 'delivery.js');
  fs.writeFileSync(delivery, `exports.sendLoginCode = async (to, code) => require('fs').appendFileSync(${JSON.stringify(outbox)}, to + ' ' + code + '\\n');`);
  const server = await start({ NODE_ENV: 'production', MAILER_MODULE: delivery, REVIEW_LOGIN: 'Reviewer@Example.org', REVIEW_CODE: '424242' });
  assert.ok(server.started, server.output());
  assert.match(server.output(), /A review account is on: reviewer@example\.org/);

  const asked = await server.call('/api/auth/request', { method: 'POST', body: { login: 'reviewer@example.org' } });
  assert.deepStrictEqual(await asked.json(), { ok: true, sentBy: 'email' }, 'it looks like any other sign-in');
  assert.ok(!fs.existsSync(outbox), 'but nothing was sent');
  assert.strictEqual((await server.call('/api/auth/verify', { method: 'POST', body: { login: 'reviewer@example.org', code: '111111' } })).status, 401);
  const { token, user } = await server.json('/api/auth/verify', { method: 'POST', body: { login: 'reviewer@example.org', code: '424242' } });
  assert.strictEqual(user.email, 'reviewer@example.org');
  assert.strictEqual((await server.call('/api/me', { token })).status, 200);
  await server.stop();

  const bad = await start({ REVIEW_LOGIN: 'reviewer@example.org', REVIEW_CODE: 'letmein' });
  assert.notStrictEqual(await bad.exited, 0);
  assert.match(bad.output(), /REVIEW_CODE must be exactly 6 digits/);
});

test('an admin token or secret key too short to be safe is refused at startup', async () => {
  const weakAdmin = await start({ ADMIN_TOKEN: 'short' });
  assert.notStrictEqual(await weakAdmin.exited, 0);
  assert.match(weakAdmin.output(), /ADMIN_TOKEN must be at least 32 characters/);
  const weakKey = await start({ SECRET_KEY: 'short' });
  assert.notStrictEqual(await weakKey.exited, 0);
  assert.match(weakKey.output(), /SECRET_KEY must be at least 32 characters/);
});
