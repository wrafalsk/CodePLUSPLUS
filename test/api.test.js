'use strict';

// The HTTP layer, end to end against a real listening server.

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

const json = async (path, options) => (await call(path, options)).json();

async function signIn(email) {
  const requested = await call('/api/auth/request', { method: 'POST', body: { email } });
  assert.strictEqual(requested.status, 200);
  const verified = await call('/api/auth/verify', { method: 'POST', body: { email, code: sentCodes.get(email) } });
  assert.strictEqual(verified.status, 200);
  return (await verified.json()).token;
}

// Full sign-up over HTTP: code -> profile -> parking area.
async function signUp(name, { neighborhood = 'api-hood', make = 'Honda', model = 'Civic', pin = { x: 5, y: 5 }, radiusBlocks = 4, anyDistance = false } = {}) {
  const email = `${name.toLowerCase()}-${counter++}@example.com`;
  const token = await signIn(email);
  const profile = await call('/api/me', { method: 'PUT', token, body: { name, neighborhood, vehicle: { make, model } } });
  assert.strictEqual(profile.status, 200);
  const area = await call('/api/me/area', { method: 'PUT', token, body: { pin, radiusBlocks, anyDistance } });
  assert.strictEqual(area.status, 200);
  return { token, email, user: (await area.json()).user };
}

const warming = (who, pos = { x: 5, y: 5 }) =>
  json('/api/spots', { method: 'POST', token: who.token, body: { mode: 'warming', pos } });

// ---------- sign-in and account ----------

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
  assert.strictEqual((await json('/api/me', { token })).user.email, email);
});

test('rejects unauthenticated and malformed requests', async () => {
  for (const path of ['/api/state', '/api/me']) {
    assert.strictEqual((await call(path)).status, 401, path);
  }
  assert.strictEqual((await call('/api/me', { token: 'forged' })).status, 401);
  assert.strictEqual((await call('/api/requests', { method: 'POST', body: {} })).status, 401);
  assert.strictEqual((await call('/api/auth/request', { method: 'POST', body: { email: 'nope' } })).status, 400);
  assert.strictEqual((await call('/api/nothing-here')).status, 404);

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

  const withClass = await json('/api/me', {
    method: 'PUT', token,
    body: { name: 'Catalog', neighborhood: 'api-hood', vehicle: { make: 'DeLorean', model: 'DMC-12', sizeClass: 'compact' } },
  });
  assert.strictEqual(withClass.user.vehicle.sizeClass, 'compact');
});

test('onboarding has two steps: the profile, then the parking area', async () => {
  const token = await signIn('twostep@example.com');
  const early = await call('/api/me/area', { method: 'PUT', token, body: { pin: { x: 1, y: 1 }, radiusBlocks: 3 } });
  assert.strictEqual(early.status, 409);

  const profile = await json('/api/me', {
    method: 'PUT', token, body: { name: 'Two', neighborhood: 'api-hood', vehicle: { make: 'Honda', model: 'Fit' } },
  });
  assert.strictEqual(profile.user.profileComplete, false, 'no pin yet');
  const blocked = await call('/api/spots', { method: 'POST', token, body: { mode: 'warming', pos: { x: 1, y: 1 } } });
  assert.strictEqual(blocked.status, 409);
  assert.strictEqual((await blocked.json()).code, 'PROFILE_INCOMPLETE');

  const area = await json('/api/me/area', {
    method: 'PUT', token, body: { pin: { x: 3.4, y: 5.1 }, radiusBlocks: 6, anyDistance: true },
  });
  assert.deepStrictEqual(area.user.pin, { x: 3.4, y: 5 });
  assert.strictEqual(area.user.pinLabel, '6th St between Elm & Fir Ave');
  assert.strictEqual(area.user.radiusBlocks, 6);
  assert.strictEqual(area.user.anyDistance, true);
  assert.strictEqual(area.user.profileComplete, true);

  const bad = await call('/api/me/area', { method: 'PUT', token, body: { pin: { x: 1, y: 1 }, radiusBlocks: 50 } });
  assert.strictEqual(bad.status, 400);
});

test('reference data is public: vehicles, the map, and config', async () => {
  assert.strictEqual((await json('/api/vehicles/lookup?make=chevy&model=bolt')).match.make, 'Chevrolet');
  assert.strictEqual((await json('/api/vehicles/lookup?make=DeLorean&model=DMC-12')).match, null);
  assert.ok((await json('/api/vehicles')).vehicles.length > 50);

  assert.deepStrictEqual(await json('/api/grid/describe?x=3.4&y=5.1'), {
    pos: { x: 3.4, y: 5 },
    label: '6th St between Elm & Fir Ave',
  });
  assert.strictEqual((await call('/api/grid/describe')).status, 400, 'no coordinates is an error, not the origin');

  const config = await json('/api/config');
  assert.strictEqual(config.sizeClasses.length, 4);
  assert.ok(config.spotMarginM > 0);
  assert.strictEqual(config.grid.size, 10);
  assert.strictEqual(config.grid.avenues.length, 11);
  assert.deepStrictEqual(config.leadMinutesOptions, [10, 15, 20]);
});

// ---------- the four new flows over HTTP ----------

test('request a spot: connected at once when one is waiting, otherwise queued', async () => {
  const hood = { neighborhood: 'http-request-hood' };
  const taker = await signUp('Taker', { ...hood, make: 'Mini', model: 'Cooper', pin: { x: 5, y: 6 } });

  const queued = await call('/api/requests', { method: 'POST', token: taker.token, body: {} });
  assert.strictEqual(queued.status, 201);
  const waiting = (await queued.json()).request;
  assert.strictEqual(waiting.status, 'searching');
  assert.strictEqual(waiting.queuePosition, 1);
  assert.strictEqual((await call('/api/requests', { method: 'POST', token: taker.token, body: {} })).status, 409);

  const leaver = await signUp('Leaver', { ...hood, make: 'Honda', model: 'Fit' });
  const { spot } = await warming(leaver, { x: 5, y: 5 });
  assert.strictEqual(spot.status, 'claimed', 'the announcement went straight to the person waiting');
  assert.strictEqual(spot.claimerName, 'Taker');

  const state = await json('/api/state', { token: taker.token });
  assert.strictEqual(state.request.status, 'matched');
  assert.strictEqual(state.request.spotId, spot.id);
  assert.strictEqual(state.request.spotDistanceBlocks, 1);
  assert.strictEqual(state.spots[0].fit, 'fits');
  assert.strictEqual(state.spots[0].claimedByMe, true);
  assert.strictEqual(state.spots[0].ownerKudos, 0);

  // "I'm parked": both get a Kudos.
  const done = await json(`/api/spots/${spot.id}/complete`, { method: 'POST', token: taker.token });
  assert.deepStrictEqual(done, { swapped: true, kudos: 1 });
  const after = await json('/api/state', { token: leaver.token });
  assert.strictEqual(after.user.kudos, 1);
  assert.strictEqual(after.notice.kind, 'swap-completed');
  assert.strictEqual(after.spots.length, 0);

  assert.strictEqual((await call('/api/notice/dismiss', { method: 'POST', token: leaver.token, body: { id: after.notice.id } })).status, 200);
  assert.strictEqual((await json('/api/state', { token: leaver.token })).notice, null);
});

test('spot taken by someone else: the leaver cancels, no Kudos, the taker is re-queued first', async () => {
  const hood = { neighborhood: 'http-lost-hood' };
  const leaver = await signUp('Leaving', hood);
  const taker = await signUp('Taking', hood);
  const { spot } = await warming(leaver);
  await call('/api/requests', { method: 'POST', token: taker.token, body: {} });

  const outsider = await signUp('Outsider', hood);
  assert.strictEqual((await call(`/api/spots/${spot.id}/lost`, { method: 'POST', token: outsider.token, body: {} })).status, 403);

  const lost = await call(`/api/spots/${spot.id}/lost`, { method: 'POST', token: leaver.token, body: { reason: 'non-app' } });
  assert.strictEqual(lost.status, 200);
  assert.deepStrictEqual(await lost.json(), { rerouted: 'queued', buddy: 'Taking' });

  const state = await json('/api/state', { token: taker.token });
  assert.strictEqual(state.user.kudos, 0);
  assert.strictEqual(state.request.status, 'searching');
  assert.strictEqual(state.request.priority, true);
  assert.strictEqual(state.request.queuePosition, 1);
  assert.strictEqual(state.notice.kind, 'spot-lost');
  assert.strictEqual(state.notice.reason, 'non-app');
  assert.strictEqual(state.spots.length, 0);
  assert.strictEqual((await json('/api/state', { token: leaver.token })).user.kudos, 0);

  assert.deepStrictEqual(await json('/api/requests/cancel', { method: 'POST', token: taker.token }), { cancelled: true });
  assert.strictEqual((await json('/api/state', { token: taker.token })).request, null);
});

test('pre-arrival is refused without Pro and accepted with it', async () => {
  const hood = { neighborhood: 'http-pro-hood' };
  const driver = await signUp('Driver', hood);

  const refused = await call('/api/requests', { method: 'POST', token: driver.token, body: { arriveInMinutes: 15 } });
  assert.strictEqual(refused.status, 403);
  assert.strictEqual((await refused.json()).code, 'PRO_REQUIRED');

  const upgraded = await json('/api/me/pro', { method: 'PUT', token: driver.token, body: { pro: true } });
  assert.strictEqual(upgraded.user.pro, true);

  const held = await json('/api/requests', {
    method: 'POST', token: driver.token, body: { arriveInMinutes: 45, startWhenMinutesAway: 15 },
  });
  assert.strictEqual(held.request.status, 'scheduled');
  assert.strictEqual(held.request.arriveAt - held.request.activeAt, 15 * 60 * 1000);
});

test('the saved radius and the size rule both show up in what the feed reports', async () => {
  const hood = { neighborhood: 'http-feed-hood' };
  const owner = await signUp('Owner', { ...hood, make: 'Honda', model: 'Fit' });
  const truck = await signUp('Trucker', { ...hood, make: 'Ford', model: 'F-150', pin: { x: 9, y: 9 }, radiusBlocks: 3 });
  const { spot } = await warming(owner, { x: 1, y: 1 });
  assert.strictEqual(spot.sizeClass, 'compact');
  assert.strictEqual(spot.locationLabel, 'Birch Ave & 2nd St');
  assert.strictEqual(spot.fit, null, 'no fit verdict on your own spot');

  const [seen] = (await json('/api/state', { token: truck.token })).spots;
  assert.strictEqual(seen.fit, 'too-big');
  assert.ok(seen.extraM > 1);
  assert.strictEqual(seen.distanceBlocks, 16);
  assert.strictEqual(seen.inRange, false);

  const refused = await call(`/api/spots/${spot.id}/claim`, { method: 'POST', token: truck.token });
  assert.strictEqual(refused.status, 409);
  assert.strictEqual((await refused.json()).code, 'TOO_SMALL');

  // "I don't mind walking" is saved on the account.
  const walker = await json('/api/me/area', {
    method: 'PUT', token: truck.token, body: { pin: { x: 9, y: 9 }, radiusBlocks: 3, anyDistance: true },
  });
  assert.strictEqual(walker.user.anyDistance, true);
});

test('a spot can still be picked by hand from the list', async () => {
  const hood = { neighborhood: 'http-claim-hood' };
  const owner = await signUp('Picked', hood);
  const picker = await signUp('Picker', { ...hood, make: 'Mini', model: 'Cooper' });
  const { spot } = await warming(owner);

  const claim = await call(`/api/spots/${spot.id}/claim`, { method: 'POST', token: picker.token });
  assert.strictEqual(claim.status, 200);
  assert.strictEqual((await claim.json()).spot.claimedByMe, true);
  assert.strictEqual((await json('/api/state', { token: picker.token })).request.status, 'matched');

  const cancelled = await json(`/api/spots/${spot.id}/cancel`, { method: 'POST', token: owner.token });
  assert.deepStrictEqual(cancelled, { rerouted: 'queued', buddy: 'Picker' });
});

// ---------- privacy, live updates, sign-out ----------

test("neighbors never see each other's email, account id or saved pin", async () => {
  const hood = { neighborhood: 'privacy-hood' };
  const owner = await signUp('Private', { ...hood, pin: { x: 2, y: 7 } });
  const viewer = await signUp('Viewer', hood);
  await warming(owner, { x: 5, y: 5 });
  await call('/api/requests', { method: 'POST', token: viewer.token, body: {} });

  const state = await json('/api/state', { token: viewer.token });
  const aboutOthers = JSON.stringify({ spots: state.spots, request: state.request, notice: state.notice });
  assert.ok(aboutOthers.includes('Private'), 'display name is visible');
  assert.ok(!aboutOthers.includes('@'), 'no email address');
  assert.ok(!aboutOthers.includes(owner.user.id), 'no account id');
  assert.ok(!aboutOthers.includes(JSON.stringify({ x: 2, y: 7 })), "no trace of the owner's pin");
});

test('live stream: opened with a single-use ticket, pushes an update on announce', async () => {
  const hood = { neighborhood: 'sse-hood' };
  const watcher = await signUp('Watcher', hood);
  const announcer = await signUp('Announcer', hood);

  assert.strictEqual((await call('/api/stream?ticket=nope')).status, 401);
  assert.strictEqual((await call('/api/stream-ticket', { method: 'POST' })).status, 401);

  const { ticket } = await json('/api/stream-ticket', { method: 'POST', token: watcher.token });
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

  await warming(announcer);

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
  await warming(b);
  assert.strictEqual((await call('/api/me', { method: 'DELETE', token: b.token })).status, 200);
  assert.strictEqual((await call('/api/me', { token: b.token })).status, 401);
});

test('static app shell is served', async () => {
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(await res.text(), /SpotSwap/);
  assert.strictEqual((await fetch(`${base}/../etc/passwd`)).status, 404);
});
