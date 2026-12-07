'use strict';

// The HTTP layer, end to end against a real listening server.

const test = require('node:test');
const assert = require('node:assert');
const mailer = require('../server/mailer');
const geo = require('../server/geo');
const { server } = require('../server/server');

// Positions are given as blocks east and north of a real point.
const HERE = { lat: 40.7484, lng: -73.9857 };
const at = (blocksEast, blocksNorth) =>
  geo.offset(HERE, blocksEast * geo.METERS_PER_BLOCK, blocksNorth * geo.METERS_PER_BLOCK);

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
async function signUp(name, { neighborhood = 'api-hood', make = 'Honda', model = 'Civic', pin = HERE, radiusBlocks = 4, anyDistance = false } = {}) {
  const email = `${name.toLowerCase()}-${counter++}@example.com`;
  const token = await signIn(email);
  const profile = await call('/api/me', { method: 'PUT', token, body: { name, neighborhood, vehicle: { make, model } } });
  assert.strictEqual(profile.status, 200);
  const area = await call('/api/me/area', { method: 'PUT', token, body: { pin, radiusBlocks, anyDistance } });
  assert.strictEqual(area.status, 200);
  return { token, email, user: (await area.json()).user };
}

const warming = (who, pos = HERE) =>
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
  const early = await call('/api/me/area', { method: 'PUT', token, body: { pin: HERE, radiusBlocks: 3 } });
  assert.strictEqual(early.status, 409);

  const profile = await json('/api/me', {
    method: 'PUT', token, body: { name: 'Two', neighborhood: 'api-hood', vehicle: { make: 'Honda', model: 'Fit' } },
  });
  assert.strictEqual(profile.user.profileComplete, false, 'no pin yet');
  const blocked = await call('/api/spots', { method: 'POST', token, body: { mode: 'warming', pos: HERE } });
  assert.strictEqual(blocked.status, 409);
  assert.strictEqual((await blocked.json()).code, 'PROFILE_INCOMPLETE');

  const area = await json('/api/me/area', {
    method: 'PUT', token, body: { pin: { lat: 40.748441234, lng: -73.985664321 }, radiusBlocks: 6, anyDistance: true },
  });
  assert.deepStrictEqual(area.user.pin, { lat: 40.74844, lng: -73.98566 });
  assert.strictEqual(area.user.radiusBlocks, 6);
  assert.strictEqual(area.user.anyDistance, true);
  assert.strictEqual(area.user.profileComplete, true);

  const tooWide = await call('/api/me/area', { method: 'PUT', token, body: { pin: HERE, radiusBlocks: 50 } });
  assert.strictEqual(tooWide.status, 400);
  const nowhere = await call('/api/me/area', { method: 'PUT', token, body: { pin: { lat: 0, lng: 0 }, radiusBlocks: 4 } });
  assert.strictEqual(nowhere.status, 400);
});

test('reference data is public: vehicles, where the map comes from, and config', async () => {
  assert.strictEqual((await json('/api/vehicles/lookup?make=chevy&model=bolt')).match.make, 'Chevrolet');
  assert.strictEqual((await json('/api/vehicles/lookup?make=DeLorean&model=DMC-12')).match, null);
  assert.ok((await json('/api/vehicles')).vehicles.length > 50);

  const config = await json('/api/config');
  assert.strictEqual(config.sizeClasses.length, 4);
  assert.ok(config.spotMarginM > 0);
  assert.deepStrictEqual(config.leadMinutesOptions, [10, 15, 20]);
  assert.strictEqual(config.metersPerBlock, 80);
  assert.strictEqual(config.horizonBlocks, 40);
  assert.ok(config.etaMetersPerMinute > 0);

  // By default: a vector map that needs no key, OpenStreetMap's image tiles
  // (with their attribution) to fall back on, and a map that opens on the
  // whole world rather than assuming a city.
  assert.strictEqual(config.map.styleUrl, 'https://tiles.openfreemap.org/styles/liberty');
  assert.match(config.map.tileUrl, /^https:\/\/tile\.openstreetmap\.org\/\{z\}\/\{x\}\/\{y\}\.png$/);
  assert.match(config.map.tileAttribution, /OpenStreetMap/);
  assert.ok(config.map.start.zoom < 3);
});

// ---------- the four new flows over HTTP ----------

test('request a spot: connected at once when one is waiting, otherwise queued', async () => {
  const hood = { neighborhood: 'http-request-hood' };
  const taker = await signUp('Taker', { ...hood, make: 'Mini', model: 'Cooper', pin: at(0, 1) });

  const queued = await call('/api/requests', { method: 'POST', token: taker.token, body: {} });
  assert.strictEqual(queued.status, 201);
  const waiting = (await queued.json()).request;
  assert.strictEqual(waiting.status, 'searching');
  assert.strictEqual(waiting.queuePosition, 1);
  assert.strictEqual((await call('/api/requests', { method: 'POST', token: taker.token, body: {} })).status, 409);

  const leaver = await signUp('Leaver', { ...hood, make: 'Honda', model: 'Fit' });
  const { spot } = await warming(leaver, at(0, 0));
  assert.strictEqual(spot.status, 'claimed', 'the announcement went straight to the person waiting');
  assert.strictEqual(spot.claimerName, 'Taker');

  const state = await json('/api/state', { token: taker.token });
  assert.strictEqual(state.request.status, 'matched');
  assert.strictEqual(state.request.spotId, spot.id);
  assert.strictEqual(state.request.spotDistanceBlocks, 1);
  assert.strictEqual(state.request.spotDirection, 'south');
  assert.deepStrictEqual(state.spots[0].pos, at(0, 0), 'the matched taker is given the exact position');
  assert.strictEqual(state.spots[0].approximate, false);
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

  // In "always" location mode the device reports minutes away — never where it is.
  const closer = await call('/api/requests/eta', { method: 'PUT', token: driver.token, body: { arriveInMinutes: 12 } });
  assert.strictEqual(closer.status, 200);
  const updated = (await closer.json()).request;
  assert.strictEqual(updated.status, 'searching', 'within 15 minutes, so it starts looking');
  assert.strictEqual(updated.liveEta, true);
  assert.strictEqual((await call('/api/requests/eta', { method: 'PUT', token: driver.token, body: { arriveInMinutes: 999 } })).status, 400);

  const walkUp = await signUp('WalkUp', hood);
  await call('/api/requests', { method: 'POST', token: walkUp.token, body: {} });
  const refusedEta = await call('/api/requests/eta', { method: 'PUT', token: walkUp.token, body: { arriveInMinutes: 12 } });
  assert.strictEqual(refusedEta.status, 409);
  assert.strictEqual((await refusedEta.json()).code, 'NOT_PRE_ARRIVAL');
});

test('the saved radius and the size rule both show up in what the feed reports', async () => {
  const hood = { neighborhood: 'http-feed-hood' };
  const owner = await signUp('Owner', { ...hood, make: 'Honda', model: 'Fit' });
  const truck = await signUp('Trucker', { ...hood, make: 'Ford', model: 'F-150', pin: at(16, 0), radiusBlocks: 3 });
  const { spot } = await warming(owner, at(0, 0));
  assert.strictEqual(spot.sizeClass, 'compact');
  assert.strictEqual(spot.fit, null, 'no fit verdict on your own spot');
  assert.deepStrictEqual(spot.pos, at(0, 0), 'the owner sees exactly where they said the car is');

  const [seen] = (await json('/api/state', { token: truck.token })).spots;
  assert.strictEqual(seen.fit, 'too-big');
  assert.ok(seen.extraM > 1);
  assert.ok(Math.abs(seen.distanceBlocks - 16) <= 1, `about 16 blocks, got ${seen.distanceBlocks}`);
  assert.strictEqual(seen.direction, 'west');
  assert.strictEqual(seen.inRange, false);
  assert.strictEqual(seen.approximate, true);

  const refused = await call(`/api/spots/${spot.id}/claim`, { method: 'POST', token: truck.token });
  assert.strictEqual(refused.status, 409);
  assert.strictEqual((await refused.json()).code, 'TOO_SMALL');

  // "I don't mind walking" is saved on the account.
  const walker = await json('/api/me/area', {
    method: 'PUT', token: truck.token, body: { pin: at(16, 0), radiusBlocks: 3, anyDistance: true },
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

test('neighbors see roughly where a car is; only the matched taker sees exactly', async () => {
  const hood = { neighborhood: 'privacy-hood' };
  const ownerPin = at(-3, 4);
  const owner = await signUp('Private', { ...hood, pin: ownerPin });
  const taker = await signUp('Chosen', hood);
  const viewer = await signUp('Viewer', hood);

  const exact = geo.offset(HERE, 37, 53); // not on any round number
  await json('/api/spots', { method: 'POST', token: owner.token, body: { mode: 'warming', pos: exact, note: 'outside number 42' } });
  await call('/api/requests', { method: 'POST', token: taker.token, body: {} });

  // The bystander.
  const state = await json('/api/state', { token: viewer.token });
  const aboutOthers = JSON.stringify({ spots: state.spots, request: state.request, notice: state.notice });
  assert.ok(aboutOthers.includes('Private'), 'display name is visible');
  assert.deepStrictEqual(state.spots[0].pos, geo.coarsen(exact));
  assert.strictEqual(state.spots[0].approximate, true);
  assert.ok(!aboutOthers.includes(String(exact.lat)) && !aboutOthers.includes(String(exact.lng)), 'not the exact position');
  assert.ok(!aboutOthers.includes('number 42'), 'not the note, which could give it away');
  assert.ok(!aboutOthers.includes('Chosen'), 'not who is taking it');
  assert.ok(!aboutOthers.includes('@'), 'no email address');
  assert.ok(!aboutOthers.includes(owner.user.id), 'no account id');
  assert.ok(!aboutOthers.includes(String(ownerPin.lat)), "no trace of the owner's pin");

  // The matched taker.
  const forTaker = await json('/api/state', { token: taker.token });
  assert.deepStrictEqual(forTaker.spots[0].pos, exact);
  assert.strictEqual(forTaker.spots[0].note, 'outside number 42');
  assert.ok(!JSON.stringify(forTaker).includes(String(ownerPin.lat)), "still not the owner's pin");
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
