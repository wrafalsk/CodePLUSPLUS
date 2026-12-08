'use strict';

// The matching rules: who gets which spot, the queue, Kudos, and what happens
// when a spot is lost. Run on a private copy of the rules with a clock the
// tests control, so timing is exact.

const test = require('node:test');
const assert = require('node:assert');
const { createCore } = require('../server/core');
const geo = require('../server/geo');

const MIN = 60 * 1000;

// Somewhere real to stand: positions in these tests are given as blocks east
// and north of this point, so the distances are easy to read.
const HERE = { lat: 40.7484, lng: -73.9857 };
const at = (blocksEast, blocksNorth) =>
  geo.offset(HERE, blocksEast * geo.METERS_PER_BLOCK, blocksNorth * geo.METERS_PER_BLOCK);

function harness(overrides) {
  const clock = { t: Date.UTC(2026, 0, 1, 12, 0, 0) };
  const logs = [];
  const changes = [];
  let n = 0;
  const core = createCore({
    now: () => clock.t,
    randomId: () => `id${++n}`,
    randomToken: () => `token${++n}`,
    randomCode: () => '123456',
    hash: (value) => `hash(${value})`,
    safeEqual: (a, b) => a === b,
    log: (event) => logs.push(event),
    onChange: (neighborhood) => changes.push(neighborhood),
  }, overrides);

  // Moves the clock on, a minute at a time, the way the server's sweeper sees it.
  const advance = (minutes) => {
    for (let i = 0; i < minutes; i++) {
      clock.t += MIN;
      core.sweep();
    }
  };

  function person(name, { make = 'Honda', model = 'Civic', pin = at(0, 0), radius = 4, anyDistance = false, pro = false, neighborhood = 'hood' } = {}) {
    const email = `${name.toLowerCase()}@example.com`;
    const { code } = core.requestLoginCode(email);
    const { user } = core.verifyLoginCode(email, code);
    core.updateProfile(user, { name, neighborhood, vehicle: { make, model }, acceptTerms: true });
    core.updateArea(user, { pin, radiusBlocks: radius, anyDistance });
    if (pro) core.setPro(user, true);
    return user;
  }

  const warming = (leaver, pos = at(0, 0)) => core.createAnnouncement(leaver, { mode: 'warming', pos });
  const leavingIn = (leaver, minutes, pos = at(0, 0)) =>
    core.createAnnouncement(leaver, { mode: 'scheduled', leavingAt: clock.t + minutes * MIN, pos });
  const request = (user) => core.stateFor(user).request;

  return { core, clock, logs, changes, advance, person, warming, leavingIn, request };
}

// ---------- announcing ----------

test('an announcement carries its size, where the car is, and an optional note', () => {
  const h = harness();
  const leaver = h.person('Lee', { make: 'Honda', model: 'Fit' });
  const spot = h.core.createAnnouncement(leaver, {
    mode: 'warming', pos: { lat: '40.748441234', lng: -73.985664321 }, note: '  by the hydrant ',
  });

  assert.strictEqual(spot.sizeClass, 'compact');
  assert.strictEqual(spot.vehicleLengthM, 4.1);
  assert.deepStrictEqual(spot.pos, { lat: 40.74844, lng: -73.98566 }, 'kept to about a meter');
  assert.strictEqual(spot.note, 'by the hydrant');
  assert.strictEqual(spot.leavingAt, h.clock.t + 15 * MIN, 'warming up means leaving at the end of the grace period');
  assert.strictEqual(spot.expiresAt, spot.leavingAt);
});

test('an announcement needs a place and a sensible time', () => {
  const h = harness();
  const leaver = h.person('Lee');
  assert.throws(() => h.core.createAnnouncement(leaver, { mode: 'warming' }), /pick a location/);
  assert.throws(() => h.leavingIn(leaver, -1), /future/);
  assert.throws(() => h.leavingIn(leaver, 999), /within/);
  const spot = h.leavingIn(leaver, 30);
  assert.strictEqual(spot.expiresAt, spot.leavingAt + 15 * MIN, 'stays on offer through the grace window');
});

test('an unclaimed spot disappears when its time is up; a refused replacement leaves the old one alone', () => {
  const h = harness();
  const leaver = h.person('Lee');
  const first = h.warming(leaver);
  assert.throws(() => h.core.createAnnouncement(leaver, { mode: 'warming' }), /pick a location/);
  assert.ok(h.core.state.spots[first.id], 'still announced');

  const second = h.warming(leaver, at(2, 2));
  assert.deepStrictEqual(Object.keys(h.core.state.spots), [second.id], 'one announcement per person');

  h.advance(15);
  assert.strictEqual(Object.keys(h.core.state.spots).length, 0);
  assert.strictEqual(h.logs.filter((e) => e.event === 'expired').length, 1);
});

// ---------- matching a request to a spot ----------

test('a request is connected to an open spot that fits, is close enough, and is leaving at the right time', () => {
  const h = harness();
  const leaver = h.person('Lee', { make: 'Honda', model: 'Civic' });
  const taker = h.person('Tess', { make: 'Honda', model: 'Fit', pin: at(0, 1) });
  const spot = h.warming(leaver, at(0, 0));

  h.core.createRequest(taker, {});
  const req = h.request(taker);
  assert.strictEqual(req.status, 'matched');
  assert.strictEqual(req.spotId, spot.id);
  assert.strictEqual(req.spotDistanceBlocks, 1);
  assert.strictEqual(spot.claimedBy, taker.id);
  assert.strictEqual(spot.status, 'claimed');
  assert.strictEqual(spot.claimFit, 'fits');
});

test('it does not matter who shows up first: an announcement finds the person already waiting', () => {
  const h = harness();
  const taker = h.person('Tess');
  const leaver = h.person('Lee');
  h.core.createRequest(taker, {});
  assert.strictEqual(h.request(taker).status, 'searching');
  assert.strictEqual(h.request(taker).queuePosition, 1);

  h.warming(leaver);
  assert.strictEqual(h.request(taker).status, 'matched');
});

test('a spot that is too small for the vehicle is never matched', () => {
  const h = harness();
  const leaver = h.person('Lee', { make: 'Honda', model: 'Fit' });
  const truck = h.person('Tom', { make: 'Ford', model: 'F-150' });
  const golf = h.person('Gus', { make: 'Volkswagen', model: 'Golf' });
  const spot = h.warming(leaver);

  h.core.createRequest(truck, {});
  assert.strictEqual(h.request(truck).status, 'searching', 'an F-150 does not go in a Fit-sized gap');

  h.core.createRequest(golf, {});
  assert.strictEqual(h.request(golf).status, 'matched', 'a slightly longer car may');
  assert.strictEqual(spot.claimFit, 'tight');
});

test('the saved radius limits matches, unless the person does not mind walking', () => {
  const h = harness();
  const leaver = h.person('Lee');
  const near = h.person('Nia', { pin: at(16, 0), radius: 4 });
  const walker = h.person('Wes', { pin: at(16, 0), radius: 4, anyDistance: true });
  h.warming(leaver, at(0, 0)); // 16 blocks from both

  h.core.createRequest(near, {});
  assert.strictEqual(h.request(near).status, 'searching', '16 blocks is outside a 4-block radius');
  assert.strictEqual(h.request(near).radiusBlocks, 4);

  h.core.createRequest(walker, {});
  assert.strictEqual(h.request(walker).status, 'matched');
  assert.strictEqual(h.request(walker).radiusBlocks, null);
  assert.strictEqual(h.request(walker).spotDistanceBlocks, 16);
});

test('"I don\'t mind walking" can be chosen for a single request', () => {
  const h = harness();
  const leaver = h.person('Lee');
  const taker = h.person('Tess', { pin: at(16, 0), radius: 2 });
  h.warming(leaver, at(0, 0));
  h.core.createRequest(taker, { anyDistance: true });
  assert.strictEqual(h.request(taker).status, 'matched');
  assert.strictEqual(taker.anyDistance, false, 'the saved setting is unchanged');
});

test('a request can search around a one-off place instead of the saved pin', () => {
  const h = harness();
  const leaver = h.person('Lee');
  const taker = h.person('Tess', { pin: at(16, 0), radius: 2 });
  h.warming(leaver, at(0, 0));
  h.core.createRequest(taker, { center: at(0, 1.2) });
  const req = h.request(taker);
  assert.strictEqual(req.status, 'matched');
  assert.strictEqual(req.usesSavedPin, false);
  assert.deepStrictEqual(req.center, at(0, 1.2));
  assert.strictEqual(req.spotDistanceBlocks, 1.2, 'measured from where this request searched');
  assert.strictEqual(req.spotDirection, 'south');
  assert.deepStrictEqual(taker.pin, at(16, 0), 'the saved pin is untouched');
});

test('timing: no long waits, and no spot left sitting empty', () => {
  const h = harness();
  const leaver = h.person('Lee');
  const taker = h.person('Tess');
  h.leavingIn(leaver, 60);

  h.core.createRequest(taker, {});
  assert.strictEqual(h.request(taker).status, 'searching', 'an hour is too long to wait');

  h.advance(39);
  assert.strictEqual(h.request(taker).status, 'searching', '21 minutes is still too long');
  h.advance(1);
  assert.strictEqual(h.request(taker).status, 'matched', 'time passing alone brings them together at 20 minutes');
});

test('a longer grace period stays matchable from the moment someone starts warming up', () => {
  const h = harness({ gracePeriodMinutes: 30 });
  const taker = h.person('Tess');
  h.core.createRequest(taker, {});
  const spot = h.warming(h.person('Lee')); // leaves in 30 minutes
  assert.strictEqual(spot.leavingAt, h.clock.t + 30 * MIN);
  assert.strictEqual(spot.claimedBy, taker.id, 'not held back by the usual 20-minute waiting limit');
});

test('the nearest suitable spot wins, and a comfortable fit beats a tight one', () => {
  const h = harness();
  const taker = h.person('Tess', { make: 'Volkswagen', model: 'Golf', radius: 10 });
  const far = h.warming(h.person('Far', { make: 'Honda', model: 'Civic' }), at(0, 4));
  const near = h.warming(h.person('Near', { make: 'Honda', model: 'Civic' }), at(0, 1));
  h.core.createRequest(taker, {});
  assert.strictEqual(h.request(taker).spotId, near.id);
  assert.strictEqual(far.claimedBy, null);

  const h2 = harness();
  const taker2 = h2.person('Tess', { make: 'Volkswagen', model: 'Golf', radius: 10 });
  const tight = h2.warming(h2.person('Tight', { make: 'Honda', model: 'Fit' }), at(0, 1)); // 1 block, tight
  const roomy = h2.warming(h2.person('Roomy', { make: 'Honda', model: 'Civic' }), at(0, 2)); // 2 blocks, fits
  h2.core.createRequest(taker2, {});
  assert.strictEqual(h2.request(taker2).spotId, roomy.id, 'one more block is worth a spot that fits properly');
  assert.strictEqual(tight.claimedBy, null);
});

// ---------- the queue ----------

test('the queue is first come, first served', () => {
  const h = harness();
  const first = h.person('Ann');
  h.core.createRequest(first, {});
  h.clock.t += MIN;
  const second = h.person('Bo');
  h.core.createRequest(second, {});

  assert.strictEqual(h.request(first).queuePosition, 1);
  assert.strictEqual(h.request(second).queuePosition, 2);
  assert.strictEqual(h.request(second).queueLength, 2);

  h.warming(h.person('Lee'));
  assert.strictEqual(h.request(first).status, 'matched');
  assert.strictEqual(h.request(second).status, 'searching');
  assert.strictEqual(h.request(second).queuePosition, 1);
});

test('a spot goes to the first person in line who can actually use it', () => {
  const h = harness();
  const truck = h.person('Tom', { make: 'Ford', model: 'F-150' });
  h.core.createRequest(truck, {});
  h.clock.t += MIN;
  const small = h.person('Mia', { make: 'Mini', model: 'Cooper' });
  h.core.createRequest(small, {});

  h.warming(h.person('Lee', { make: 'Honda', model: 'Fit' }));
  assert.strictEqual(h.request(small).status, 'matched', 'the Mini takes the compact spot');
  assert.strictEqual(h.request(truck).status, 'searching', 'the truck keeps its place');
  assert.strictEqual(h.request(truck).queuePosition, 1);
});

test('one request at a time', () => {
  const h = harness();
  const taker = h.person('Tess');
  h.core.createRequest(taker, {});
  assert.throws(() => h.core.createRequest(taker, {}), (err) => err.status === 409 && err.code === 'REQUEST_EXISTS');
});

// ---------- completing a swap: Kudos ----------

test('a completed swap earns both people a Kudos, and either of them can confirm it', () => {
  const h = harness();
  const leaver = h.person('Lee');
  const taker = h.person('Tess');

  const first = h.warming(leaver);
  h.core.createRequest(taker, {});
  const byLeaver = h.core.completeSwap(leaver, first.id);
  assert.deepStrictEqual(byLeaver, { swapped: true, kudos: 1 });
  assert.strictEqual(leaver.kudos, 1);
  assert.strictEqual(taker.kudos, 1);
  assert.strictEqual(h.request(taker), null, 'the request is finished');
  assert.strictEqual(Object.keys(h.core.state.spots).length, 0, 'and the announcement is gone');
  assert.deepStrictEqual(
    { kind: taker.notice.kind, role: taker.notice.role, buddy: taker.notice.buddy, kudos: taker.notice.kudos },
    { kind: 'swap-completed', role: 'taker', buddy: 'Lee', kudos: 1 }
  );
  assert.strictEqual(leaver.notice.kind, 'swap-completed');

  const second = h.warming(leaver);
  h.core.createRequest(taker, {});
  h.core.completeSwap(taker, second.id); // this time the taker says "I'm parked"
  assert.strictEqual(leaver.kudos, 2);
  assert.strictEqual(taker.kudos, 2);
});

test('leaving with nobody matched ends the announcement and earns nothing', () => {
  const h = harness();
  const leaver = h.person('Lee');
  const spot = h.warming(leaver);
  assert.deepStrictEqual(h.core.completeSwap(leaver, spot.id), { swapped: false, kudos: 0 });
  assert.strictEqual(leaver.kudos, 0);
  assert.strictEqual(leaver.notice, null);
});

test('only the two people in a swap can end it', () => {
  const h = harness();
  const leaver = h.person('Lee');
  const taker = h.person('Tess');
  const stranger = h.person('Sam');
  const spot = h.warming(leaver);
  h.core.createRequest(taker, {});

  for (const act of [h.core.completeSwap, h.core.reportLost]) {
    assert.throws(() => act(stranger, spot.id), (err) => err.status === 403);
  }
  assert.throws(() => h.core.cancelAnnouncement(taker, spot.id), (err) => err.status === 403);
  assert.throws(() => h.core.completeSwap(leaver, 'no-such-spot'), (err) => err.status === 404);
  assert.strictEqual(spot.claimedBy, taker.id, 'nothing changed');
});

// ---------- the edge case: the spot is taken by someone else ----------

test('spot taken by someone else: no Kudos, and the taker is told and moved to the front of the line', () => {
  const h = harness();
  // Wanda has been waiting longest, but her truck cannot use Lee's compact spot.
  const wanda = h.person('Wanda', { make: 'Ford', model: 'F-150' });
  h.core.createRequest(wanda, {});
  h.clock.t += MIN;
  const tess = h.person('Tess', { make: 'Mini', model: 'Cooper' });
  h.core.createRequest(tess, {});
  h.clock.t += MIN;

  const lee = h.person('Lee', { make: 'Honda', model: 'Fit' });
  const spot = h.warming(lee);
  assert.strictEqual(h.request(tess).status, 'matched');

  // A driver who isn't on the app pulls into the spot.
  const result = h.core.reportLost(lee, spot.id, 'non-app');
  assert.deepStrictEqual(result, { rerouted: 'queued', buddy: 'Tess' });

  assert.strictEqual(lee.kudos, 0);
  assert.strictEqual(tess.kudos, 0);
  assert.strictEqual(Object.keys(h.core.state.spots).length, 0, 'the announcement is over');

  const req = h.request(tess);
  assert.strictEqual(req.status, 'searching', 'her request lives on');
  assert.strictEqual(req.priority, true);
  assert.strictEqual(req.rerouted, true);
  assert.strictEqual(req.queuePosition, 1, 'ahead of Wanda, who had been waiting longer');
  assert.strictEqual(h.request(wanda).queuePosition, 2);

  assert.deepStrictEqual(
    { kind: tess.notice.kind, role: tess.notice.role, by: tess.notice.by, reason: tess.notice.reason, rerouted: tess.notice.rerouted, buddy: tess.notice.buddy },
    { kind: 'spot-lost', role: 'taker', by: 'leaver', reason: 'non-app', rerouted: 'queued', buddy: 'Lee' }
  );
  assert.strictEqual(lee.notice, null, 'the person who reported it does not need telling');

  // The next spot both of them could use goes to Tess.
  const big = h.warming(h.person('Bea', { make: 'Ford', model: 'F-150' }));
  assert.strictEqual(big.claimedBy, tess.id, 'priority beats time in line');
  assert.strictEqual(h.request(wanda).status, 'searching');
});

test('spot taken by someone else: the taker is routed straight to the next spot when there is one', () => {
  const h = harness();
  const tess = h.person('Tess', { radius: 10 });
  const lee = h.person('Lee');
  const lou = h.person('Lou');
  const nearSpot = h.warming(lee, at(0, 1));
  const nextSpot = h.warming(lou, at(0, 3));

  h.core.createRequest(tess, {});
  assert.strictEqual(h.request(tess).spotId, nearSpot.id);

  const result = h.core.reportLost(lee, nearSpot.id, 'app-user');
  assert.deepStrictEqual(result, { rerouted: 'matched', buddy: 'Tess' });
  assert.strictEqual(h.request(tess).status, 'matched');
  assert.strictEqual(h.request(tess).spotId, nextSpot.id);
  assert.strictEqual(tess.notice.rerouted, 'matched');
  assert.strictEqual(tess.notice.reason, 'app-user');

  const claimed = h.logs.filter((e) => e.event === 'claimed');
  assert.strictEqual(claimed[claimed.length - 1].rerouted, true);
  assert.strictEqual(h.logs.filter((e) => e.event === 'lost')[0].reason, 'app-user');
});

test('the taker can report the spot gone too; then the leaver is the one told', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const spot = h.warming(lee);
  h.core.createRequest(tess, {});

  const result = h.core.reportLost(tess, spot.id, 'something-else');
  assert.strictEqual(result.rerouted, 'queued');
  assert.strictEqual(tess.notice, null);
  assert.deepStrictEqual(
    { kind: lee.notice.kind, role: lee.notice.role, by: lee.notice.by, reason: lee.notice.reason, buddy: lee.notice.buddy },
    { kind: 'spot-lost', role: 'leaver', by: 'taker', reason: 'unknown', buddy: 'Tess' }
  );
  assert.strictEqual(lee.kudos + tess.kudos, 0);
  assert.strictEqual(h.request(tess).priority, true);
});

test('a leaver who changes their mind cancels the swap: no Kudos, and the taker keeps priority', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const spot = h.warming(lee);
  h.core.createRequest(tess, {});

  assert.deepStrictEqual(h.core.cancelAnnouncement(lee, spot.id), { rerouted: 'queued', buddy: 'Tess' });
  assert.strictEqual(tess.notice.kind, 'swap-cancelled');
  assert.strictEqual(tess.notice.by, 'leaver');
  assert.strictEqual(h.request(tess).priority, true);
  assert.strictEqual(lee.kudos + tess.kudos, 0);
});

test('a taker who cancels puts the spot back on offer for the next person in line', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const spot = h.warming(lee);
  h.core.createRequest(tess, {});
  h.clock.t += MIN;
  const next = h.person('Ned');
  h.core.createRequest(next, {});
  assert.strictEqual(h.request(next).status, 'searching');

  assert.deepStrictEqual(h.core.cancelRequest(tess), { cancelled: true });
  assert.strictEqual(h.request(tess), null);
  assert.strictEqual(spot.claimedBy, next.id, 'Ned gets it');
  assert.strictEqual(lee.notice.kind, 'swap-cancelled');
  assert.strictEqual(lee.notice.by, 'taker');
  assert.deepStrictEqual(h.core.cancelRequest(tess), { cancelled: false });
});

test('a spot picked by hand from the list gets the same protection', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const spot = h.leavingIn(lee, 90); // too far off for automatic matching, but she chooses it

  h.core.claimAnnouncement(tess, spot.id);
  assert.strictEqual(h.request(tess).status, 'matched');
  assert.strictEqual(h.logs.filter((e) => e.event === 'claimed')[0].via, 'manual');

  const other = h.leavingIn(h.person('Lou'), 90);
  assert.throws(() => h.core.claimAnnouncement(tess, other.id), (err) => err.code === 'ALREADY_MATCHED');
  assert.throws(() => h.core.claimAnnouncement(lee, spot.id), /own spot/);
  assert.throws(() => h.core.claimAnnouncement(h.person('Ned'), spot.id), /already claimed/);

  h.core.reportLost(lee, spot.id, 'non-app');
  assert.strictEqual(h.request(tess).status, 'searching');
  assert.strictEqual(h.request(tess).priority, true);
});

test('hand-picking a spot is still refused when the vehicle will not fit', () => {
  const h = harness();
  const spot = h.warming(h.person('Lee', { make: 'Honda', model: 'Fit' }));
  const truck = h.person('Tom', { make: 'Ford', model: 'F-150' });
  assert.throws(
    () => h.core.claimAnnouncement(truck, spot.id),
    (err) => err.status === 409 && err.code === 'TOO_SMALL' && /too small for your Ford F-150/.test(err.message)
  );
  assert.strictEqual(h.request(truck), null, 'no request is left behind');
});

// ---------- Pro: requesting before you arrive ----------

test('requesting a spot before you arrive is a Pro feature', () => {
  const h = harness();
  const free = h.person('Fay');
  assert.throws(
    () => h.core.createRequest(free, { arriveInMinutes: 15 }),
    (err) => err.status === 403 && err.code === 'PRO_REQUIRED'
  );
  assert.strictEqual(h.request(free), null);
  h.core.createRequest(free, { arriveInMinutes: 0 }); // "I'm here now" is for everyone
  assert.strictEqual(h.request(free).status, 'searching');
});

test('a pre-arrival request is matched to a spot that opens up around the arrival time', () => {
  const h = harness();
  const pro = h.person('Pru', { pro: true });
  const warmingNow = h.warming(h.person('Lee')); // leaves in 15

  h.core.createRequest(pro, { arriveInMinutes: 30 });
  assert.strictEqual(h.request(pro).status, 'searching', 'a spot that empties 15 minutes before she arrives is no use');
  assert.strictEqual(warmingNow.claimedBy, null);

  const later = h.leavingIn(h.person('Lou'), 33); // leaves 3 minutes after she arrives
  assert.strictEqual(h.request(pro).status, 'matched');
  assert.strictEqual(h.request(pro).spotId, later.id);
  assert.strictEqual(h.logs.filter((e) => e.event === 'claimed')[0].preArrival, true);
});

test('ten to twenty minutes out lines up with a neighbor who is warming up', () => {
  const h = harness();
  const pro = h.person('Pru', { pro: true });
  h.core.createRequest(pro, { arriveInMinutes: 15 });
  const spot = h.warming(h.person('Lee')); // leaves in 15, just as she arrives
  assert.strictEqual(spot.claimedBy, pro.id);
});

test('"start looking when I\'m N minutes away" holds the request until then', () => {
  const h = harness();
  const pro = h.person('Pru', { pro: true });
  const spot = h.leavingIn(h.person('Lee'), 45);

  h.core.createRequest(pro, { arriveInMinutes: 45, startWhenMinutesAway: 15 });
  let req = h.request(pro);
  assert.strictEqual(req.status, 'scheduled');
  assert.strictEqual(req.activeAt, req.arriveAt - 15 * MIN);
  assert.strictEqual(req.queuePosition, null, 'not in line yet');
  assert.strictEqual(spot.claimedBy, null, 'a perfectly timed spot is left alone until she starts looking');

  h.advance(29);
  assert.strictEqual(h.request(pro).status, 'scheduled');
  h.advance(1);
  assert.strictEqual(h.request(pro).status, 'matched');

  assert.throws(() => h.core.createRequest(h.person('Pat', { pro: true }), { arriveInMinutes: 45, startWhenMinutesAway: 7 }), /start looking/);
  assert.throws(() => h.core.createRequest(h.person('Pam', { pro: true }), { arriveInMinutes: 500 }), /arrival must be within/);
});

test('a short pre-arrival with a longer lead simply starts right away', () => {
  const h = harness();
  const pro = h.person('Pru', { pro: true });
  h.core.createRequest(pro, { arriveInMinutes: 10, startWhenMinutesAway: 20 });
  assert.strictEqual(h.request(pro).status, 'searching');
});

// ---------- real distances ----------

test('"I don\'t mind walking" still has an edge: nothing beyond the horizon is in your area', () => {
  const h = harness();
  const walker = h.person('Wes', { anyDistance: true });
  const beyond = h.warming(h.person('Far'), at(50, 0)); // 50 blocks is about 4 km
  const within = h.warming(h.person('Near'), at(30, 0));

  h.core.createRequest(walker, {});
  assert.strictEqual(h.request(walker).spotId, within.id);
  assert.strictEqual(beyond.claimedBy, null);

  const listed = h.core.stateFor(h.person('Looker', { anyDistance: true })).spots;
  assert.strictEqual(listed.length, 1, 'the spot past the horizon is not listed at all');
});

test('two places that happen to share a neighborhood name do not see each other', () => {
  const h = harness();
  const newYorker = h.person('Bo', { pin: HERE });
  const inOslo = h.person('Ola', { pin: { lat: 59.9139, lng: 10.7522 }, anyDistance: true });
  h.warming(newYorker, HERE);

  h.core.createRequest(inOslo, {});
  assert.strictEqual(h.request(inOslo).status, 'searching');
  assert.strictEqual(h.core.stateFor(inOslo).spots.length, 0);
});

// ---------- live arrival times ("always" location) ----------

test('a device can report how far away it is, and that is what starts a held request', () => {
  const h = harness();
  const lee = h.person('Lee');
  const pro = h.person('Pru', { pro: true });
  const spot = h.leavingIn(lee, 45);
  h.core.createRequest(pro, { arriveInMinutes: 45, startWhenMinutesAway: 15 });
  assert.strictEqual(h.request(pro).status, 'scheduled');
  assert.strictEqual(h.request(pro).liveEta, false);

  // Traffic. Ten minutes on, the device still makes it 40 minutes.
  h.advance(10);
  h.core.updateRequestEta(pro, { arriveInMinutes: 40 });
  let req = h.request(pro);
  assert.strictEqual(req.status, 'scheduled');
  assert.strictEqual(req.arriveAt, h.clock.t + 40 * MIN);
  assert.strictEqual(req.activeAt, req.arriveAt - 15 * MIN);
  assert.strictEqual(req.liveEta, true);

  // By the clock alone it would have started looking by now. Going by the
  // measured distance, it hasn't.
  h.advance(22);
  assert.strictEqual(h.request(pro).status, 'scheduled');

  // Then the device reports 14 minutes: inside the 15 it asked for.
  h.core.updateRequestEta(pro, { arriveInMinutes: 14 });
  req = h.request(pro);
  assert.strictEqual(req.status, 'matched', 'it starts looking at once, and the timing suits');
  assert.strictEqual(req.spotId, spot.id);

  // The leaver's "about N minutes away" follows the taker in.
  let mine = h.core.stateFor(lee).spots[0];
  assert.strictEqual(mine.claimerArriveAt, h.clock.t + 14 * MIN);
  assert.strictEqual(mine.claimerLiveEta, true);
  h.core.updateRequestEta(pro, { arriveInMinutes: 9 });
  mine = h.core.stateFor(lee).spots[0];
  assert.strictEqual(mine.claimerArriveAt, h.clock.t + 9 * MIN);
});

test('once a request has started looking, a longer estimate does not take it out of line', () => {
  const h = harness();
  const pro = h.person('Pru', { pro: true });
  h.core.createRequest(pro, { arriveInMinutes: 20, startWhenMinutesAway: 15 });
  assert.strictEqual(h.request(pro).status, 'scheduled');

  h.core.updateRequestEta(pro, { arriveInMinutes: 12 });
  assert.strictEqual(h.request(pro).status, 'searching');
  h.core.updateRequestEta(pro, { arriveInMinutes: 25 }); // a wrong turn
  assert.strictEqual(h.request(pro).status, 'searching');
  assert.strictEqual(h.request(pro).queuePosition, 1);
});

test('arrival times can only be updated on a request made before arriving', () => {
  const h = harness();
  const pro = h.person('Pru', { pro: true });
  assert.throws(() => h.core.updateRequestEta(pro, { arriveInMinutes: 10 }), (err) => err.status === 404);

  h.core.createRequest(pro, {}); // "I'm here now"
  assert.throws(
    () => h.core.updateRequestEta(pro, { arriveInMinutes: 10 }),
    (err) => err.status === 409 && err.code === 'NOT_PRE_ARRIVAL',
    'otherwise it would be a way to request ahead without asking to'
  );

  const ahead = h.person('Ada', { pro: true });
  h.core.createRequest(ahead, { arriveInMinutes: 30 });
  for (const bad of [-1, 500, 'soon', undefined]) {
    assert.throws(() => h.core.updateRequestEta(ahead, { arriveInMinutes: bad }), (err) => err.status === 400, String(bad));
  }
});

// ---------- time running out ----------

test('a matched swap that nobody confirms times out: no Kudos, both are told', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const spot = h.warming(lee);
  h.core.createRequest(tess, {});

  h.advance(15 + 14);
  assert.ok(h.core.state.spots[spot.id], 'still open for confirmation 14 minutes after the leaving time');
  h.core.completeSwap(tess, spot.id);
  assert.strictEqual(tess.kudos, 1, 'a late "I\'m parked" still counts');

  const again = h.warming(lee);
  h.core.createRequest(tess, {});
  h.advance(15 + 15);
  assert.strictEqual(h.core.state.spots[again.id], undefined);
  assert.strictEqual(h.request(tess), null);
  assert.strictEqual(tess.kudos, 1);
  assert.strictEqual(lee.kudos, 1);
  assert.strictEqual(tess.notice.kind, 'swap-timed-out');
  assert.strictEqual(lee.notice.kind, 'swap-timed-out');
});

test('a request that never finds a spot expires and says so', () => {
  const h = harness();
  const tess = h.person('Tess');
  h.core.createRequest(tess, {});
  h.advance(44);
  assert.strictEqual(h.request(tess).status, 'searching');
  h.advance(1);
  assert.strictEqual(h.request(tess), null);
  assert.strictEqual(tess.notice.kind, 'request-expired');
});

// ---------- settings changing mid-flight ----------

test('moving the saved pin moves a waiting search with it', () => {
  const h = harness();
  const tess = h.person('Tess', { pin: at(16, 0), radius: 2 });
  const spot = h.warming(h.person('Lee'), at(0, 0));
  h.core.createRequest(tess, {});
  assert.strictEqual(h.request(tess).status, 'searching');

  h.core.updateArea(tess, { pin: at(0, 1), radiusBlocks: 2, anyDistance: false });
  assert.strictEqual(h.request(tess).status, 'matched');
  assert.strictEqual(spot.claimedBy, tess.id);
});

test('changing vehicle withdraws your announcement and your match', () => {
  const h = harness();
  const lee = h.person('Lee');
  const mover = h.person('Mo');
  const theirs = h.warming(lee);
  h.core.createRequest(mover, {});
  assert.strictEqual(theirs.claimedBy, mover.id);
  h.warming(mover, at(2, 2));

  h.core.updateProfile(mover, { name: 'Mo', neighborhood: 'hood', vehicle: { make: 'Ford', model: 'F-150' } });

  const spots = Object.values(h.core.state.spots);
  assert.strictEqual(spots.length, 1, "Mo's own announcement is withdrawn");
  assert.strictEqual(spots[0].status, 'open', "and Lee's spot is back on offer");
  assert.strictEqual(spots[0].claimedBy, null);
  assert.strictEqual(h.request(mover), null);
  assert.strictEqual(lee.notice.kind, 'swap-cancelled');
});

test('deleting an account mid-swap frees the other person', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  h.warming(lee);
  h.core.createRequest(tess, {});

  h.core.deleteAccount(lee);
  assert.strictEqual(h.request(tess).status, 'searching');
  assert.strictEqual(h.request(tess).priority, true);
  assert.strictEqual(tess.notice.kind, 'swap-cancelled');
  assert.ok(!JSON.stringify(h.core.state).includes('lee@example.com'));
});

test('neighborhoods are separate worlds', () => {
  const h = harness();
  const tess = h.person('Tess', { neighborhood: 'north' });
  const spot = h.warming(h.person('Lee', { neighborhood: 'south' }));
  h.core.createRequest(tess, {});
  assert.strictEqual(h.request(tess).status, 'searching');
  assert.throws(() => h.core.claimAnnouncement(tess, spot.id), (err) => err.status === 404);
  assert.strictEqual(h.core.stateFor(tess).spots.length, 0);
});

// ---------- what each person is shown ----------

test('each side sees what they need about the other, and nothing private', () => {
  const h = harness();
  const lee = h.person('Lee', { pin: at(-3, -2) });
  const tess = h.person('Tess', { pin: at(0, 1), radius: 3 });
  lee.kudos = 7;
  tess.kudos = 2;
  h.core.setPro(tess, true);
  const carIsAt = geo.offset(HERE, 37, 53); // not on any round number
  const spot = h.core.createAnnouncement(lee, { mode: 'warming', pos: carIsAt, note: 'outside number 42' });
  h.core.createRequest(tess, { arriveInMinutes: 10 });

  const forTaker = h.core.stateFor(tess);
  const seen = forTaker.spots[0];
  assert.strictEqual(seen.ownerName, 'Lee');
  assert.strictEqual(seen.ownerKudos, 7);
  assert.strictEqual(seen.claimedByMe, true);
  assert.strictEqual(seen.inRange, true);
  assert.deepStrictEqual(seen.pos, spot.pos, 'the taker gets the exact position of the car');
  assert.strictEqual(seen.approximate, false);
  assert.strictEqual(seen.note, 'outside number 42');
  assert.strictEqual(seen.claimerKudos, undefined, 'only the leaver is told about the taker');

  const forLeaver = h.core.stateFor(lee);
  const mine = forLeaver.spots[0];
  assert.strictEqual(mine.isMine, true);
  assert.strictEqual(mine.claimerName, 'Tess');
  assert.strictEqual(mine.claimerKudos, 2);
  assert.strictEqual(mine.claimerArriveAt, h.clock.t + 10 * MIN);
  assert.strictEqual(mine.fit, null, 'no fit verdict on your own spot');

  // Neither side learns the other's email, account id or saved pin.
  for (const [view, other] of [[forTaker, lee], [forLeaver, tess]]) {
    const text = JSON.stringify({ spots: view.spots, request: view.request, notice: view.notice });
    assert.ok(!text.includes(other.email));
    assert.ok(!text.includes(`"${other.id}"`));
    assert.ok(!text.includes(JSON.stringify(other.pin)));
  }

  // A neighbor who isn't part of the swap sees that the spot is taken, not by
  // whom — and only roughly where it is.
  const bystander = h.person('Bea', { pin: at(0, 2) });
  const [taken] = h.core.stateFor(bystander).spots;
  assert.strictEqual(taken.status, 'claimed');
  assert.strictEqual(taken.claimerName, null);
  assert.strictEqual(taken.approximate, true);
  assert.deepStrictEqual(taken.pos, geo.coarsen(spot.pos), 'position to about a block');
  assert.notDeepStrictEqual(taken.pos, spot.pos);
  assert.strictEqual(taken.note, '', 'the note could give the exact place away, so it is withheld');
  assert.strictEqual(taken.distanceBlocks, geo.blocksBetween(bystander.pin, geo.coarsen(spot.pos)),
    'distance is worked out from the coarse position, so it cannot be used to pin the car down');

  const everythingBeaSees = JSON.stringify(h.core.stateFor(bystander));
  assert.ok(!everythingBeaSees.includes('Tess'));
  assert.ok(!everythingBeaSees.includes(String(spot.pos.lat)) && !everythingBeaSees.includes(String(spot.pos.lng)));
  assert.ok(!everythingBeaSees.includes('number 42'));
});

test('spots outside the saved radius are flagged, not hidden, so the app can count them', () => {
  const h = harness();
  const tess = h.person('Tess', { pin: at(16, 0), radius: 3 });
  h.warming(h.person('Lee'), at(0, 0));
  const [spot] = h.core.stateFor(tess).spots;
  assert.ok(Math.abs(spot.distanceBlocks - 16) <= 1, `about 16 blocks, got ${spot.distanceBlocks}`);
  assert.strictEqual(spot.direction, 'west');
  assert.strictEqual(spot.inRange, false);
});

test('a notice stays until it is dismissed by its id', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const spot = h.warming(lee);
  h.core.createRequest(tess, {});
  h.core.reportLost(lee, spot.id, 'non-app');

  const { notice } = h.core.stateFor(tess);
  h.core.dismissNotice(tess, 'some-other-id');
  assert.ok(h.core.stateFor(tess).notice, 'a stale dismissal does not clear a newer notice');
  h.core.dismissNotice(tess, notice.id);
  assert.strictEqual(h.core.stateFor(tess).notice, null);
});

// ---------- housekeeping ----------

test('the lifecycle log is anonymous', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess', { pro: true });
  const spot = h.core.createAnnouncement(lee, { mode: 'warming', pos: geo.offset(HERE, 37, 53), note: 'outside number 42' });
  h.core.createRequest(tess, { arriveInMinutes: 12 });
  h.core.updateRequestEta(tess, { arriveInMinutes: 9 });
  h.core.reportLost(lee, spot.id, 'non-app');
  h.advance(60);

  assert.ok(h.logs.length >= 4);
  const text = JSON.stringify(h.logs);
  const secrets = [
    lee.id, tess.id, lee.email, tess.email, 'Lee', 'Tess', spot.id, 'number 42',
    String(spot.pos.lat), String(spot.pos.lng), String(geo.coarsen(spot.pos).lat), String(HERE.lat),
  ];
  for (const secret of secrets) {
    assert.ok(!text.includes(secret), `log must not contain ${secret}`);
  }
  assert.ok(h.logs.every((e) => !('pos' in e) && !('center' in e) && !('lat' in e) && !('note' in e)));
});

test('every change announces its neighborhood so open screens can refresh', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  h.changes.length = 0;

  const spot = h.warming(lee);
  assert.ok(h.changes.includes('hood'));
  h.changes.length = 0;
  h.core.createRequest(tess, {});
  assert.ok(h.changes.includes('hood'));
  h.changes.length = 0;
  h.core.reportLost(lee, spot.id, 'non-app');
  assert.ok(h.changes.includes('hood'));

  h.changes.length = 0;
  assert.strictEqual(h.core.sweep(), false, 'a sweep with nothing to do reports no change');
  assert.strictEqual(h.changes.length, 0);
});

test('the whole state survives being saved and reloaded as JSON', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const spot = h.warming(lee);
  h.core.createRequest(tess, {});

  h.core.state = JSON.parse(JSON.stringify(h.core.state)); // what the standalone demo does on every call
  const reloadedLee = h.core.state.users[lee.id];
  const reloadedTess = h.core.state.users[tess.id];
  assert.deepStrictEqual(h.core.reportLost(reloadedLee, spot.id, 'non-app'), { rerouted: 'queued', buddy: 'Tess' });
  assert.strictEqual(h.core.stateFor(reloadedTess).request.priority, true);
});

// ---------- the terms ----------

test('the terms are accepted before a profile exists, and again when they change', () => {
  const h = harness();
  const { code } = h.core.requestLoginCode('newcomer@example.com');
  const { user } = h.core.verifyLoginCode('newcomer@example.com', code);
  const profile = { name: 'New', neighborhood: 'hood', vehicle: { make: 'Honda', model: 'Fit' } };

  assert.throws(() => h.core.updateProfile(user, profile), (err) => err.code === 'TERMS_REQUIRED');
  assert.strictEqual(user.name, '', 'nothing is saved until they are accepted');
  assert.throws(() => h.core.updateProfile(user, { ...profile, acceptTerms: 'yes' }), (err) => err.code === 'TERMS_REQUIRED',
    'only a plain true counts');

  h.core.updateProfile(user, { ...profile, acceptTerms: true });
  h.core.updateArea(user, { pin: at(0, 0), radiusBlocks: 4 });
  assert.deepStrictEqual(user.acceptedTerms, { version: h.core.config.termsVersion, at: h.clock.t });
  assert.strictEqual(h.core.selfView(user).termsAccepted, true);
  h.core.updateProfile(user, { ...profile, name: 'Newer' }); // not asked twice

  // New terms: until they are accepted, the account can look but not act.
  h.core.config.termsVersion = 'next';
  assert.strictEqual(h.core.selfView(user).termsAccepted, false);
  assert.strictEqual(h.core.selfView(user).profileComplete, false);
  assert.throws(() => h.warming(user), (err) => err.code === 'PROFILE_INCOMPLETE');
  h.core.updateProfile(user, { ...profile, acceptTerms: true });
  assert.strictEqual(h.core.selfView(user).profileComplete, true);
});

// ---------- reporting and blocking ----------

test('people who have blocked each other are not shown or matched to each other, either way', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const bea = h.person('Bea');

  const first = h.warming(lee);
  assert.deepStrictEqual(h.core.blockUser(tess, { spotId: first.id }), { blocked: true, name: 'Lee' });
  assert.deepStrictEqual(h.core.selfView(tess).blocked, [{ userId: lee.id, name: 'Lee' }]);
  assert.deepStrictEqual(h.core.selfView(lee).blocked, [], 'the person blocked is not told');

  // Tess no longer sees Lee's spot, cannot take it by hand, and is not matched with it.
  assert.deepStrictEqual(h.core.stateFor(tess).spots, []);
  assert.throws(() => h.core.claimAnnouncement(tess, first.id), /no longer available/);
  h.core.createRequest(tess, {});
  assert.strictEqual(h.request(tess).status, 'searching');
  assert.strictEqual(h.core.stateFor(bea).spots.length, 1, 'everyone else is unaffected');

  // And the other way round: Lee is not shown or given a spot of Tess's.
  h.core.cancelRequest(tess);
  h.core.cancelAnnouncement(lee, first.id);
  h.warming(tess);
  assert.deepStrictEqual(h.core.stateFor(lee).spots, []);
  h.core.createRequest(lee, {});
  assert.strictEqual(h.request(lee).status, 'searching');

  // Unblocking puts things back, and a request that was waiting is matched at once.
  assert.deepStrictEqual(h.core.unblockUser(tess, lee.id), { blocked: false });
  assert.strictEqual(h.request(lee).status, 'matched');
});

test('blocking the person you are swapping with ends the swap', () => {
  // The leaver blocks the taker: the announcement comes down and the taker,
  // who has done nothing wrong as far as the app can tell, goes to the front.
  let h = harness();
  let lee = h.person('Lee');
  let tess = h.person('Tess');
  let spot = h.warming(lee);
  h.core.createRequest(tess, {});
  h.core.blockUser(lee, { spotId: spot.id });
  assert.strictEqual(h.core.state.spots[spot.id], undefined);
  assert.strictEqual(h.request(tess).status, 'searching');
  assert.strictEqual(h.request(tess).priority, true);
  assert.strictEqual(lee.kudos, 0);
  h.warming(lee);
  assert.strictEqual(h.request(tess).status, 'searching', 'and they are not matched with each other again');

  // The taker blocks the leaver: the taker's request ends and the spot is offered again.
  h = harness();
  lee = h.person('Lee');
  tess = h.person('Tess');
  spot = h.warming(lee);
  h.core.createRequest(tess, {});
  h.core.blockUser(tess, { spotId: spot.id });
  assert.strictEqual(h.request(tess), null);
  assert.strictEqual(h.core.state.spots[spot.id].status, 'open');
  assert.strictEqual(h.core.stateFor(lee).notice.kind, 'swap-cancelled');
});

test('only someone you can see can be reported or blocked', () => {
  const h = harness();
  const lee = h.person('Lee');
  const far = h.person('Far', { pin: at(100, 0) }); // same neighborhood name, another part of town
  const elsewhere = h.person('Else', { neighborhood: 'other-hood' });
  const spot = h.warming(lee);

  for (const stranger of [far, elsewhere]) {
    assert.throws(() => h.core.blockUser(stranger, { spotId: spot.id }), (err) => err.status === 404);
    assert.throws(() => h.core.reportUser(stranger, { spotId: spot.id, reason: 'fake' }), (err) => err.status === 404);
  }
  // Nobody is taking Lee's spot, so Lee has nobody to report on it.
  assert.throws(() => h.core.reportUser(lee, { spotId: spot.id, reason: 'unsafe' }), (err) => err.status === 404);
  // An account id on its own names nobody.
  assert.throws(() => h.core.blockUser(far, { userId: lee.id }), (err) => err.status === 404);
  assert.throws(() => h.core.reportUser(far, { userId: lee.id, reason: 'other' }), (err) => err.status === 404);
});

test('a report keeps what was seen, is limited per day, and can block at the same time', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const bea = h.person('Bea');
  const spot = h.core.createAnnouncement(lee, { mode: 'warming', pos: at(0, 0), note: 'rude note' });

  assert.throws(() => h.core.reportUser(bea, { spotId: spot.id, reason: 'because' }), /say what is wrong/);

  // A neighbor who only sees the card reports the name; the note was never shown to them.
  h.core.reportUser(bea, { spotId: spot.id, reason: 'offensive', details: '  the name  ' });
  // The person matched with the spot did see the note.
  h.core.createRequest(tess, {});
  assert.deepStrictEqual(
    h.core.reportUser(tess, { spotId: spot.id, reason: 'offensive', block: true }),
    { reported: true, blocked: true, name: 'Lee' }
  );
  assert.strictEqual(h.request(tess), null, 'blocking ended the swap');

  const reports = h.core.listReports();
  assert.strictEqual(reports.length, 2);
  const fromBea = reports.find((r) => r.reporter.id === bea.id);
  const fromTess = reports.find((r) => r.reporter.id === tess.id);
  assert.deepStrictEqual(fromBea.seen, { name: 'Lee', car: 'Honda Civic', note: '' });
  assert.strictEqual(fromBea.details, 'the name');
  assert.strictEqual(fromTess.seen.note, 'rude note');
  assert.strictEqual(fromBea.target.email, 'lee@example.com', 'the operator can tell which account it is');
  assert.strictEqual(fromBea.reportsAboutTarget, 2);
  assert.strictEqual(fromBea.status, 'open');

  // Lee, the person reported, is told nothing.
  assert.ok(!JSON.stringify(h.core.stateFor(lee)).includes('report'));

  // The leaver can report the person taking their spot, too.
  h.core.cancelAnnouncement(lee, spot.id);
  const again = h.warming(lee);
  h.core.createRequest(bea, {});
  h.core.reportUser(lee, { spotId: again.id, reason: 'unsafe' });
  assert.strictEqual(h.core.listReports().find((r) => r.reporter.id === lee.id).target.id, bea.id);

  // No more than ten a day from one person.
  for (let i = 0; i < 9; i++) h.core.reportUser(lee, { spotId: again.id, reason: 'other' });
  assert.throws(() => h.core.reportUser(lee, { spotId: again.id, reason: 'other' }), (err) => err.status === 429);
  h.advance(24 * 60);
  // (a day later the spot has long gone, so there is nothing left to report on)
  assert.throws(() => h.core.reportUser(lee, { spotId: again.id, reason: 'other' }), (err) => err.status === 404);
});

test('after a swap, the other person can still be reported or blocked for a day', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const spot = h.warming(lee);
  h.core.createRequest(tess, {});
  h.core.completeSwap(tess, spot.id);

  assert.deepStrictEqual(h.core.selfView(lee).lastBuddy, { userId: tess.id, name: 'Tess', blocked: false });
  assert.deepStrictEqual(h.core.selfView(tess).lastBuddy, { userId: lee.id, name: 'Lee', blocked: false });

  h.core.reportUser(lee, { userId: tess.id, reason: 'unsafe', details: 'shouted at me' });
  h.core.blockUser(lee, { userId: tess.id });
  assert.strictEqual(h.core.selfView(lee).lastBuddy.blocked, true);
  assert.strictEqual(h.core.listReports()[0].seen.name, 'Tess');

  h.advance(24 * 60);
  assert.strictEqual(h.core.selfView(tess).lastBuddy, null, 'then who it was is forgotten');
  assert.strictEqual(tess.lastBuddy, null);
  assert.throws(() => h.core.reportUser(tess, { userId: lee.id, reason: 'other' }), (err) => err.status === 404);
  assert.deepStrictEqual(h.core.selfView(lee).blocked, [{ userId: tess.id, name: 'Tess' }], 'the block itself stays');
});

test('every way a swap can end leaves the two able to report each other', () => {
  for (const end of ['lost', 'leaver cancels', 'taker cancels', 'nobody confirms']) {
    const h = harness();
    const lee = h.person('Lee');
    const tess = h.person('Tess');
    const spot = h.warming(lee);
    h.core.createRequest(tess, {});
    if (end === 'lost') h.core.reportLost(lee, spot.id, 'non-app');
    if (end === 'leaver cancels') h.core.cancelAnnouncement(lee, spot.id);
    if (end === 'taker cancels') h.core.cancelRequest(tess);
    if (end === 'nobody confirms') h.advance(31);
    assert.strictEqual(h.core.selfView(lee).lastBuddy.name, 'Tess', end);
    assert.strictEqual(h.core.selfView(tess).lastBuddy.name, 'Lee', end);
  }
});

// ---------- the operator's side ----------

test('a suspended account loses what it had in play and stays suspended if started again', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const spot = h.warming(lee);
  h.core.createRequest(tess, {});

  const summary = h.core.suspendUser(lee.id, 'abusive notes');
  assert.strictEqual(summary.suspended, true);
  assert.strictEqual(h.core.selfView(lee).suspended, true);
  assert.strictEqual(h.core.state.spots[spot.id], undefined, 'their announcement is taken down');
  assert.strictEqual(h.request(tess).priority, true, 'and the person matched with it is looked after');

  // Deleting the account and signing up again with the same email does not shake it off...
  h.core.deleteAccount(lee);
  assert.deepStrictEqual(Object.keys(h.core.state.banned), ['hash(ban:lee@example.com)'], 'what is kept is a hash of the address');
  assert.deepStrictEqual(h.core.state.logins, { 'tess@example.com': tess.id });
  const { code } = h.core.requestLoginCode('lee@example.com');
  const { user: again, isNew } = h.core.verifyLoginCode('lee@example.com', code);
  assert.strictEqual(isNew, true);
  assert.strictEqual(h.core.selfView(again).suspended, true);

  // ...until the operator lifts it.
  assert.strictEqual(h.core.unsuspendUser(again.id).suspended, false);
  h.core.deleteAccount(again);
  const second = h.core.requestLoginCode('lee@example.com');
  assert.strictEqual(h.core.selfView(h.core.verifyLoginCode('lee@example.com', second.code).user).suspended, false);

  assert.throws(() => h.core.suspendUser('nobody', ''), (err) => err.status === 404);
});

test('the operator can take one spot down and close a report; closed reports age out', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const spot = h.core.createAnnouncement(lee, { mode: 'warming', pos: at(0, 0), note: 'something unpleasant' });
  h.core.createRequest(tess, {});
  h.core.reportUser(tess, { spotId: spot.id, reason: 'offensive' });

  assert.deepStrictEqual(h.core.removeSpot(spot.id), { removed: true });
  assert.strictEqual(h.core.state.spots[spot.id], undefined);
  assert.strictEqual(h.core.stateFor(lee).notice.kind, 'spot-removed');
  assert.strictEqual(h.core.stateFor(tess).notice.kind, 'swap-cancelled');
  assert.strictEqual(h.request(tess).priority, true);
  assert.strictEqual(h.core.selfView(lee).suspended, false, 'taking a spot down suspends nobody');

  const [report] = h.core.listReports();
  const closed = h.core.resolveReport(report.id, 'note removed, warned');
  assert.strictEqual(closed.status, 'resolved');
  assert.strictEqual(closed.resolution, 'note removed, warned');
  assert.throws(() => h.core.resolveReport('nope', ''), (err) => err.status === 404);

  h.clock.t += 89 * 24 * 60 * MIN;
  h.core.sweep();
  assert.strictEqual(h.core.listReports().length, 1);
  h.clock.t += 2 * 24 * 60 * MIN;
  h.core.sweep();
  assert.strictEqual(h.core.listReports().length, 0, 'a dealt-with report is deleted after 90 days');
});

test('deleting an account takes its name off block lists and reports', () => {
  const h = harness();
  const lee = h.person('Lee');
  const tess = h.person('Tess');
  const bea = h.person('Bea');
  const spot = h.warming(lee);
  h.core.reportUser(tess, { spotId: spot.id, reason: 'fake', block: true }); // about Lee
  h.core.createRequest(bea, {});
  h.core.reportUser(lee, { spotId: spot.id, reason: 'unsafe' }); // by Lee, about Bea
  h.core.completeSwap(lee, spot.id);
  assert.strictEqual(h.core.selfView(bea).lastBuddy.name, 'Lee');

  h.core.deleteAccount(lee);
  assert.deepStrictEqual(h.core.selfView(tess).blocked, []);
  assert.strictEqual(h.core.selfView(bea).lastBuddy, null);
  const reports = h.core.listReports();
  assert.strictEqual(reports.length, 1, 'the report about them is gone with them');
  assert.strictEqual(reports[0].target.id, bea.id);
  assert.strictEqual(reports[0].reporter, null, 'the report they made stays, without their name on it');
  assert.deepStrictEqual(
    { kind: h.core.stateFor(bea).notice.kind, buddy: h.core.stateFor(bea).notice.buddy },
    { kind: 'swap-completed', buddy: '' },
    'Bea still knows the swap happened, but not with whom'
  );
  const everything = JSON.stringify(h.core.state);
  for (const trace of [`"${lee.id}"`, 'lee@example.com', '"Lee"']) {
    assert.ok(!everything.includes(trace), `no ${trace} left anywhere`);
  }
});

test('data saved by an earlier version is brought up to date', () => {
  const { upgradeState } = require('../server/core');
  const old = {
    users: { u1: { id: 'u1', email: 'old@example.com', name: 'Old', neighborhood: 'hood', vehicle: null, pin: null, kudos: 3 } },
    emailIndex: { 'old@example.com': 'u1' },
    loginCodes: {}, codeRequests: {}, sessions: {}, streamTickets: {}, spots: {}, requests: {},
  };
  const state = upgradeState(JSON.parse(JSON.stringify(old)));
  assert.deepStrictEqual(state.logins, { 'old@example.com': 'u1' });
  assert.strictEqual(state.emailIndex, undefined);
  assert.deepStrictEqual(state.reports, {});
  assert.deepStrictEqual(state.banned, {});
  assert.deepStrictEqual(
    { phone: state.users.u1.phone, blocked: state.users.u1.blocked, acceptedTerms: state.users.u1.acceptedTerms, suspended: state.users.u1.suspended, lastBuddy: state.users.u1.lastBuddy },
    { phone: null, blocked: [], acceptedTerms: null, suspended: null, lastBuddy: null }
  );
  assert.strictEqual(state.users.u1.kudos, 3, 'nothing that was there is lost');

  // The account still works: it signs in, and is asked to accept the terms.
  const h = harness();
  h.core.state = state;
  const { code } = h.core.requestLoginCode('old@example.com');
  const { user, isNew } = h.core.verifyLoginCode('old@example.com', code);
  assert.strictEqual(isNew, false);
  assert.strictEqual(h.core.selfView(user).termsAccepted, false);
});

// ---------- the review account ----------

test('the review account signs in with a fixed code, and only that account does', () => {
  const h = harness({ reviewLogin: 'reviewer@example.com', reviewCode: '424242' });

  const asked = h.core.requestLoginCode(' Reviewer@Example.com ');
  assert.deepStrictEqual(asked, { kind: 'email', to: 'reviewer@example.com', code: null, review: true, email: 'reviewer@example.com' });
  assert.deepStrictEqual(h.core.state.loginCodes, {}, 'nothing is created, so nothing is sent');

  // It works again and again, with no waiting and no hourly cap.
  let id;
  for (let i = 0; i < 12; i++) {
    h.core.requestLoginCode('reviewer@example.com');
    const { user, isNew } = h.core.verifyLoginCode('reviewer@example.com', '424242');
    assert.strictEqual(isNew, i === 0);
    id = id || user.id;
    assert.strictEqual(user.id, id);
  }

  // The fixed code is no use for anyone else.
  const other = h.core.requestLoginCode('someone@example.com');
  assert.strictEqual(other.code, '123456');
  assert.throws(() => h.core.verifyLoginCode('someone@example.com', '424242'), /incorrect or has expired/);

  // Guessing at it is cut off, even for the right answer, until the hour is up.
  for (let i = 0; i < 10; i++) {
    assert.throws(() => h.core.verifyLoginCode('reviewer@example.com', '000000'), (err) => err.status === 401);
  }
  assert.throws(() => h.core.verifyLoginCode('reviewer@example.com', '424242'), (err) => err.status === 429);
  h.advance(61);
  assert.strictEqual(h.core.verifyLoginCode('reviewer@example.com', '424242').user.id, id);
});

test('with no review account configured, no login is special', () => {
  const h = harness();
  const asked = h.core.requestLoginCode('reviewer@example.com');
  assert.strictEqual(asked.review, undefined);
  assert.strictEqual(asked.code, '123456');
  assert.throws(() => h.core.verifyLoginCode('reviewer@example.com', ''), /incorrect or has expired/);
  // A code alone, without a login, configures nothing either.
  const half = harness({ reviewCode: '424242' });
  assert.strictEqual(half.core.requestLoginCode('reviewer@example.com').review, undefined);
});
