'use strict';

const test = require('node:test');
const assert = require('node:assert');
const mailer = require('../server/mailer');
const { server } = require('../server/server');

let base;
let counter = 0;

// Capture login codes instead of emailing them.
const sentCodes = new Map();
mailer.setTransport(async (email, code) => sentCodes.set(email, code));

test.before(async () => {
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://localhost:${server.address().port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

function call(path, { method = 'GET', token, body } = {}) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// Full sign-up over HTTP: request code -> verify -> save profile.
async function signUp(name, { neighborhood = 'api-hood', make = 'Honda', model = 'Civic' } = {}) {
  const email = `${name.toLowerCase()}-${counter++}@example.com`;
  const requested = await call('/api/auth/request', { method: 'POST', body: { email } });
  assert.strictEqual(requested.status, 200);
  const verified = await call('/api/auth/verify', { method: 'POST', body: { email, code: sentCodes.get(email) } });
  assert.strictEqual(verified.status, 200);
  const { token } = await verified.json();
  const saved = await call('/api/me', { method: 'PUT', token, body: { name, neighborhood, vehicle: { make, model } } });
  assert.strictEqual(saved.status, 200);
  return { token, email, user: (await saved.json()).user };
}

test('passwordless sign-up: code is delivered by mail, never returned by the API', async () => {
  const email = 'newbie@example.com';
  const requested = await call('/api/auth/request', { method: 'POST', body: { email } });
  assert.strictEqual(requested.status, 200);
  assert.deepStrictEqual(await requested.json(), { ok: true }, 'no code in the response by default');
  assert.match(sentCodes.get(email), /^\d{6}$/);

  const wrong = await call('/api/auth/verify', { method: 'POST', body: { email, code: 'nope' } });
  assert.strictEqual(wrong.status, 401);

  const verified = await call('/api/auth/verify', { method: 'POST', body: { email, code: sentCodes.get(email) } });
  const { token, user } = await verified.json();
  assert.ok(token.length > 20);
  assert.strictEqual(user.email, email);
  assert.strictEqual(user.profileComplete, false);

  const me = await (await call('/api/me', { token })).json();
  assert.strictEqual(me.user.email, email);
});

test('rejects unauthenticated and malformed requests', async () => {
  assert.strictEqual((await call('/api/spots')).status, 401);
  assert.strictEqual((await call('/api/me', { token: 'forged' })).status, 401);
  assert.strictEqual((await call('/api/auth/request', { method: 'POST', body: { email: 'nope' } })).status, 400);

  for (const body of ['not json', 'null', '[]', '"a string"']) {
    const res = await fetch(`${base}/api/auth/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    assert.strictEqual(res.status, 400, `body ${body} is rejected cleanly`);
  }
});

test('profile: vehicle is resolved from the catalog, or needs a size class', async () => {
  const { token, user } = await signUp('Catalog', { make: 'ford', model: 'f150' });
  assert.strictEqual(user.vehicle.label, 'Ford F-150');
  assert.strictEqual(user.vehicle.sizeClass, 'oversize');
  assert.strictEqual(user.profileComplete, true);

  const unknown = await call('/api/me', {
    method: 'PUT', token,
    body: { name: 'Catalog', neighborhood: 'api-hood', vehicle: { make: 'DeLorean', model: 'DMC-12' } },
  });
  assert.strictEqual(unknown.status, 400);
  assert.strictEqual((await unknown.json()).code, 'UNKNOWN_VEHICLE');

  const withClass = await call('/api/me', {
    method: 'PUT', token,
    body: { name: 'Catalog', neighborhood: 'api-hood', vehicle: { make: 'DeLorean', model: 'DMC-12', sizeClass: 'compact' } },
  });
  assert.strictEqual((await withClass.json()).user.vehicle.sizeClass, 'compact');
});

test('vehicle lookup and config are public reference data', async () => {
  const hit = await (await call('/api/vehicles/lookup?make=chevy&model=bolt')).json();
  assert.strictEqual(hit.match.make, 'Chevrolet');
  const miss = await (await call('/api/vehicles/lookup?make=DeLorean&model=DMC-12')).json();
  assert.strictEqual(miss.match, null);

  const config = await (await call('/api/config')).json();
  assert.strictEqual(config.sizeClasses.length, 4);
  assert.ok(config.spotMarginM > 0);
  assert.ok((await (await call('/api/vehicles')).json()).vehicles.length > 50);
});

test('an account without a profile cannot announce', async () => {
  const email = 'noprofile@example.com';
  await call('/api/auth/request', { method: 'POST', body: { email } });
  const { token } = await (await call('/api/auth/verify', { method: 'POST', body: { email, code: sentCodes.get(email) } })).json();
  const res = await call('/api/spots', { method: 'POST', token, body: { mode: 'warming' } });
  assert.strictEqual(res.status, 409);
  assert.strictEqual((await res.json()).code, 'PROFILE_INCOMPLETE');
});

test('size-matched handoff over HTTP: fit is reported per viewer and enforced on claim', async () => {
  const hood = { neighborhood: 'http-size-hood' };
  const owner = await signUp('Owner', { ...hood, make: 'Honda', model: 'Fit' });
  const truck = await signUp('Trucker', { ...hood, make: 'Ford', model: 'F-150' });
  const mini = await signUp('Mini', { ...hood, make: 'Mini', model: 'Cooper' });

  const created = await call('/api/spots', {
    method: 'POST', token: owner.token, body: { mode: 'warming', locationText: 'Oak & 5th' },
  });
  assert.strictEqual(created.status, 201);
  const { spot } = await created.json();
  assert.strictEqual(spot.sizeClass, 'compact');
  assert.strictEqual(spot.fit, null, 'no fit verdict on your own spot');

  const truckFeed = await (await call('/api/spots', { token: truck.token })).json();
  assert.strictEqual(truckFeed.spots[0].fit, 'too-big');
  assert.ok(truckFeed.spots[0].extraM > 1);
  const refused = await call(`/api/spots/${spot.id}/claim`, { method: 'POST', token: truck.token });
  assert.strictEqual(refused.status, 409);
  assert.strictEqual((await refused.json()).code, 'TOO_SMALL');

  const miniFeed = await (await call('/api/spots', { token: mini.token })).json();
  assert.strictEqual(miniFeed.spots[0].fit, 'fits');
  assert.strictEqual(miniFeed.spots[0].isMine, false);
  const claim = await call(`/api/spots/${spot.id}/claim`, { method: 'POST', token: mini.token });
  assert.strictEqual(claim.status, 200);

  assert.strictEqual((await call(`/api/spots/${spot.id}/complete`, { method: 'POST', token: owner.token })).status, 200);
  const after = await (await call('/api/spots', { token: mini.token })).json();
  assert.strictEqual(after.spots.length, 0, 'completed spot is gone');
});

test("neighbors never see each other's email", async () => {
  const hood = { neighborhood: 'privacy-hood' };
  const owner = await signUp('Private', hood);
  const viewer = await signUp('Viewer', hood);
  await call('/api/spots', { method: 'POST', token: owner.token, body: { mode: 'warming' } });
  const raw = await (await call('/api/spots', { token: viewer.token })).text();
  assert.ok(raw.includes('Private'), 'display name is visible');
  assert.ok(!raw.includes('@'), 'no email address anywhere in the feed');
  assert.ok(!raw.includes(owner.user.id), 'no account id in the feed');
});

test('live stream: opened with a single-use ticket, pushes an update on announce', async () => {
  const hood = { neighborhood: 'sse-hood' };
  const watcher = await signUp('Watcher', hood);
  const announcer = await signUp('Announcer', hood);

  assert.strictEqual((await call('/api/stream?ticket=nope')).status, 401);
  assert.strictEqual((await call('/api/stream-ticket', { method: 'POST' })).status, 401);

  const { ticket } = await (await call('/api/stream-ticket', { method: 'POST', token: watcher.token })).json();
  const controller = new AbortController();
  const streamRes = await fetch(`${base}/api/stream?ticket=${ticket}`, { signal: controller.signal });
  assert.strictEqual(streamRes.status, 200);
  assert.match(streamRes.headers.get('content-type'), /text\/event-stream/);
  assert.strictEqual((await call(`/api/stream?ticket=${ticket}`)).status, 401, 'ticket cannot be reused');

  const reader = streamRes.body.getReader();
  const decoder = new TextDecoder();
  const gotUpdate = (async () => {
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return false;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.includes('event: update')) return true;
    }
  })();

  await call('/api/spots', { method: 'POST', token: announcer.token, body: { mode: 'warming' } });

  const result = await Promise.race([
    gotUpdate,
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 3000)),
  ]);
  controller.abort();
  assert.strictEqual(result, true, 'update event arrived over the stream');
});

test('sign out ends the session; deleting the account erases it', async () => {
  const a = await signUp('Outgoing');
  assert.strictEqual((await call('/api/auth/logout', { method: 'POST', token: a.token })).status, 200);
  assert.strictEqual((await call('/api/me', { token: a.token })).status, 401);

  const b = await signUp('Deleter', { neighborhood: 'delete-hood' });
  await call('/api/spots', { method: 'POST', token: b.token, body: { mode: 'warming' } });
  assert.strictEqual((await call('/api/me', { method: 'DELETE', token: b.token })).status, 200);
  assert.strictEqual((await call('/api/me', { token: b.token })).status, 401);
});

test('static app shell is served', async () => {
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(await res.text(), /SpotSwap/);
  assert.strictEqual((await fetch(`${base}/../etc/passwd`)).status, 404);
});
