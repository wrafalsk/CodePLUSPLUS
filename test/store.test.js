'use strict';

const test = require('node:test');
const assert = require('node:assert');

process.env.GRACE_PERIOD_MINUTES = '15';
const store = require('../server/store');

let counter = 0;

// Signs a new user in and gives them a complete profile.
function makeUser(name, { neighborhood = 'testville', make = 'Honda', model = 'Civic', color = '' } = {}) {
  const email = `${name.toLowerCase()}-${counter++}@example.com`;
  const { code } = store.requestLoginCode(email);
  const { token, user } = store.verifyLoginCode(email, code);
  store.updateProfile(user, { name, neighborhood, vehicle: { make, model, color } });
  return Object.assign(user, { token });
}

// ---------- sign-in ----------

test('a login code signs a new user up, then signs the same account in again', () => {
  const first = store.requestLoginCode('  Jess@Example.com ');
  assert.strictEqual(first.email, 'jess@example.com', 'email is normalized');
  assert.match(first.code, /^\d{6}$/);

  const signup = store.verifyLoginCode('jess@example.com', first.code);
  assert.strictEqual(signup.isNew, true);
  assert.strictEqual(store.isProfileComplete(signup.user), false);
  assert.strictEqual(store.getUserByToken(signup.token), signup.user);

  const second = store.requestLoginCode('jess@example.com');
  const login = store.verifyLoginCode('JESS@example.com', second.code);
  assert.strictEqual(login.isNew, false);
  assert.strictEqual(login.user.id, signup.user.id, 'same account, not a duplicate');
});

test('codes are single-use, expire, and lock out after too many guesses', () => {
  const a = store.requestLoginCode('single@example.com');
  store.verifyLoginCode('single@example.com', a.code);
  assert.throws(() => store.verifyLoginCode('single@example.com', a.code), /incorrect or has expired/);

  const b = store.requestLoginCode('expired@example.com');
  store._loginCodes.get('expired@example.com').expiresAt = Date.now() - 1;
  assert.throws(() => store.verifyLoginCode('expired@example.com', b.code), /incorrect or has expired/);

  const c = store.requestLoginCode('guesser@example.com');
  const wrong = c.code === '000000' ? '111111' : '000000';
  for (let i = 0; i < store.LOGIN_CODE_MAX_ATTEMPTS; i++) {
    assert.throws(() => store.verifyLoginCode('guesser@example.com', wrong), /incorrect or has expired/);
  }
  assert.throws(() => store.verifyLoginCode('guesser@example.com', c.code), /too many attempts/);
  assert.throws(() => store.verifyLoginCode('guesser@example.com', c.code), /incorrect or has expired/,
    'the code is gone after lockout, even if guessed right');
});

test('sign-in rejects bad emails and rapid re-requests', () => {
  assert.throws(() => store.requestLoginCode('not-an-email'), /valid email/);
  assert.throws(() => store.requestLoginCode(''), /valid email/);
  store.requestLoginCode('eager@example.com');
  assert.throws(() => store.requestLoginCode('eager@example.com'), (err) => err.status === 429);
});

test('code requests are capped per email per hour, bounding how fast codes can be guessed', () => {
  const email = 'capped@example.com';
  for (let i = 0; i < store.LOGIN_CODE_MAX_PER_HOUR; i++) {
    store.requestLoginCode(email);
    store._loginCodes.delete(email); // pretend the 30-second resend wait has passed
  }
  assert.throws(
    () => store.requestLoginCode(email),
    (err) => err.status === 429 && /too many codes/.test(err.message)
  );
  store.requestLoginCode('someone-else@example.com'); // other emails are unaffected
});

test('sessions can be revoked, and stream tickets work exactly once', () => {
  const user = makeUser('Sess');
  assert.strictEqual(store.getUserByToken(user.token).id, user.id);
  assert.strictEqual(store.getUserByToken('made-up-token'), null);

  const ticket = store.createStreamTicket(user);
  assert.strictEqual(store.redeemStreamTicket(ticket).id, user.id);
  assert.strictEqual(store.redeemStreamTicket(ticket), null, 'ticket is single-use');

  store.revokeSession(user.token);
  assert.strictEqual(store.getUserByToken(user.token), null);
});

// ---------- profile ----------

test('profile stores the resolved vehicle and normalizes the neighborhood', () => {
  const user = makeUser('Prof', { neighborhood: '  Maple Wood North ', make: 'honda', model: 'fit', color: 'Blue' });
  assert.strictEqual(user.neighborhood, 'maple-wood-north');
  assert.strictEqual(user.vehicle.label, 'Blue Honda Fit');
  assert.strictEqual(user.vehicle.sizeClass, 'compact');
  assert.strictEqual(store.isProfileComplete(user), true);

  assert.throws(() => store.updateProfile(user, { name: '', neighborhood: 'x', vehicle: { make: 'Honda', model: 'Fit' } }), /display name/);
  assert.throws(
    () => store.updateProfile(user, { name: 'Prof', neighborhood: 'x', vehicle: { make: 'DeLorean', model: 'DMC-12' } }),
    (err) => err.code === 'UNKNOWN_VEHICLE'
  );
});

test('an incomplete profile cannot announce or claim', () => {
  const { code } = store.requestLoginCode('fresh@example.com');
  const { user } = store.verifyLoginCode('fresh@example.com', code);
  assert.throws(() => store.createAnnouncement(user, { mode: 'warming' }), (err) => err.code === 'PROFILE_INCOMPLETE');
});

// ---------- announcements ----------

test('warming announcement expires exactly at the grace period', () => {
  const u = makeUser('Warmer', { neighborhood: 'hood-a' });
  const before = Date.now();
  const ann = store.createAnnouncement(u, { mode: 'warming', locationText: 'Elm & 3rd' });
  const graceMs = 15 * 60 * 1000;
  assert.strictEqual(ann.mode, 'warming');
  assert.ok(ann.leavingAt >= before + graceMs && ann.leavingAt <= Date.now() + graceMs);
  assert.strictEqual(ann.expiresAt, ann.leavingAt);
  assert.strictEqual(ann.sizeClass, 'midsize', 'announcement carries the departing vehicle size');
  assert.strictEqual(ann.vehicleLengthM, 4.67);
});

test('scheduled announcement rejects past and too-distant times', () => {
  const u = makeUser('Scheduler', { neighborhood: 'hood-b' });
  assert.throws(() => store.createAnnouncement(u, { mode: 'scheduled', leavingAt: Date.now() - 1000 }), /future/);
  assert.throws(
    () => store.createAnnouncement(u, { mode: 'scheduled', leavingAt: Date.now() + 999 * 60 * 60 * 1000 }),
    /within/
  );
  const ann = store.createAnnouncement(u, { mode: 'scheduled', leavingAt: Date.now() + 30 * 60 * 1000 });
  assert.ok(ann.expiresAt > ann.leavingAt, 'stays visible through grace window after stated time');
});

test('feed is scoped to the neighborhood and sorted soonest-first', () => {
  const a = makeUser('A', { neighborhood: 'hood-feed' });
  const b = makeUser('B', { neighborhood: 'hood-feed' });
  const outsider = makeUser('C', { neighborhood: 'other-hood' });
  store.createAnnouncement(a, { mode: 'scheduled', leavingAt: Date.now() + 60 * 60 * 1000 });
  store.createAnnouncement(b, { mode: 'warming' });
  const elsewhere = store.createAnnouncement(outsider, { mode: 'warming' });

  const feed = store.listAnnouncements('hood-feed');
  assert.strictEqual(feed.length, 2);
  assert.strictEqual(feed[0].ownerName, 'B', 'warming (sooner) sorts first');
  assert.throws(() => store.claimAnnouncement(elsewhere.id, a), /not found/, "can't claim outside your neighborhood");
});

test('claim lifecycle: no self-claim, no double-claim, complete deletes', () => {
  const owner = makeUser('Owner', { neighborhood: 'hood-claim' });
  const claimer = makeUser('Claimer', { neighborhood: 'hood-claim' });
  const rival = makeUser('Rival', { neighborhood: 'hood-claim' });
  const ann = store.createAnnouncement(owner, { mode: 'warming' });

  assert.throws(() => store.claimAnnouncement(ann.id, owner), /own spot/);
  assert.strictEqual(store.claimAnnouncement(ann.id, claimer).status, 'claimed');
  assert.throws(() => store.claimAnnouncement(ann.id, rival), /already claimed/);

  assert.throws(() => store.completeAnnouncement(ann.id, claimer.id), /only the announcer/);
  store.completeAnnouncement(ann.id, owner.id);
  assert.strictEqual(store.listAnnouncements('hood-claim').length, 0, 'deleted on completion');
});

// ---------- sizing ----------

test('a spot can only be claimed by a vehicle that fits it', () => {
  const hood = { neighborhood: 'hood-size' };
  const fitOwner = makeUser('FitOwner', { ...hood, make: 'Honda', model: 'Fit' }); // 4.10 m
  const truck = makeUser('Truck', { ...hood, make: 'Ford', model: 'F-150' }); // 5.89 m
  const golf = makeUser('Golf', { ...hood, make: 'Volkswagen', model: 'Golf' }); // 4.28 m
  const mini = makeUser('Mini', { ...hood, make: 'Mini', model: 'Cooper' }); // 3.86 m

  const small = store.createAnnouncement(fitOwner, { mode: 'warming' });
  assert.strictEqual(store.fitForUser(small, truck).fit, 'too-big');
  assert.strictEqual(store.fitForUser(small, golf).fit, 'tight');
  assert.strictEqual(store.fitForUser(small, mini).fit, 'fits');

  assert.throws(
    () => store.claimAnnouncement(small.id, truck),
    (err) => err.status === 409 && err.code === 'TOO_SMALL' && /too small for your Ford F-150/.test(err.message)
  );
  assert.strictEqual(store.listAnnouncements('hood-size')[0].status, 'open', 'a refused claim changes nothing');
  assert.strictEqual(store.claimAnnouncement(small.id, golf).status, 'claimed', 'a tight fit may still claim');

  // The reverse direction always works: a small car fits a big car's spot.
  const big = store.createAnnouncement(truck, { mode: 'warming' });
  assert.strictEqual(store.claimAnnouncement(big.id, mini).status, 'claimed');
});

test('changing vehicle releases the spot you announced and the spot you claimed', () => {
  const hood = { neighborhood: 'hood-change' };
  const owner = makeUser('Owner2', hood);
  const mover = makeUser('Mover', hood);
  const theirs = store.createAnnouncement(owner, { mode: 'warming' });
  store.claimAnnouncement(theirs.id, mover);
  store.createAnnouncement(mover, { mode: 'warming' });
  assert.strictEqual(store.listAnnouncements('hood-change').length, 2);

  store.updateProfile(mover, { name: 'Mover', neighborhood: 'hood-change', vehicle: { make: 'Ford', model: 'F-150' } });

  const feed = store.listAnnouncements('hood-change');
  assert.strictEqual(feed.length, 1, "mover's own announcement is withdrawn");
  assert.strictEqual(feed[0].status, 'open', "mover's claim is released");
  assert.strictEqual(feed[0].claimedBy, null);
});

test('deleting an account removes the user, their session and their spots', () => {
  const user = makeUser('Leaver', { neighborhood: 'hood-delete' });
  store.createAnnouncement(user, { mode: 'warming' });
  store.deleteAccount(user);

  assert.strictEqual(store.getUserByToken(user.token), null);
  assert.strictEqual(store.listAnnouncements('hood-delete').length, 0);

  // The email is free again and starts a brand-new account.
  const { code } = store.requestLoginCode(user.email);
  const again = store.verifyLoginCode(user.email, code);
  assert.strictEqual(again.isNew, true);
  assert.notStrictEqual(again.user.id, user.id);
});

// ---------- expiry ----------

test("a new announcement replaces the user's previous one", () => {
  const u = makeUser('Replacer', { neighborhood: 'hood-replace' });
  store.createAnnouncement(u, { mode: 'warming' });
  store.createAnnouncement(u, { mode: 'scheduled', leavingAt: Date.now() + 20 * 60 * 1000 });
  assert.strictEqual(store.listAnnouncements('hood-replace').length, 1);
});

test('sweeper hard-deletes expired announcements', () => {
  const u = makeUser('Expirer', { neighborhood: 'hood-expire' });
  const ann = store.createAnnouncement(u, { mode: 'warming' });
  ann.expiresAt = Date.now() - 1; // simulate the grace period elapsing
  store.sweep();
  assert.strictEqual(store.listAnnouncements('hood-expire').length, 0);
});
