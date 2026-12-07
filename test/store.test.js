'use strict';

// Accounts, sign-in and profiles, exercised on the server's real store (real
// cryptography, real clock). The matching rules are in matching.test.js.

const test = require('node:test');
const assert = require('node:assert');
const store = require('../server/store');

let counter = 0;

// Signs a new user in and gives them a complete profile.
function makeUser(name, { neighborhood = 'testville', make = 'Honda', model = 'Civic', color = '', pin = { x: 5, y: 5 } } = {}) {
  const email = `${name.toLowerCase()}-${counter++}@example.com`;
  const { code } = store.requestLoginCode(email);
  const { token, user } = store.verifyLoginCode(email, code);
  store.updateProfile(user, { name, neighborhood, vehicle: { make, model, color } });
  store.updateArea(user, { pin, radiusBlocks: 4, anyDistance: false });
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
  assert.strictEqual(signup.user.kudos, 0);
  assert.strictEqual(signup.user.pro, false);

  const second = store.requestLoginCode('jess@example.com');
  const login = store.verifyLoginCode('JESS@example.com', second.code);
  assert.strictEqual(login.isNew, false);
  assert.strictEqual(login.user.id, signup.user.id, 'same account, not a duplicate');
});

test('codes and tokens are stored only as hashes', () => {
  const { code } = store.requestLoginCode('hashed@example.com');
  const { token } = store.verifyLoginCode('hashed@example.com', code);
  const stored = JSON.stringify(store.state);
  assert.ok(!stored.includes(token), 'the session token itself is not kept');

  const pending = store.requestLoginCode('pending@example.com');
  const entry = store.state.loginCodes['pending@example.com'];
  assert.match(entry.hash, /^[0-9a-f]{64}$/, 'a pending code is kept as a keyed hash');
  assert.ok(!Object.values(entry).includes(pending.code), 'never as the code itself');
});

test('codes are single-use, expire, and lock out after too many guesses', () => {
  const a = store.requestLoginCode('single@example.com');
  store.verifyLoginCode('single@example.com', a.code);
  assert.throws(() => store.verifyLoginCode('single@example.com', a.code), /incorrect or has expired/);

  const b = store.requestLoginCode('expired@example.com');
  store.state.loginCodes['expired@example.com'].expiresAt = Date.now() - 1;
  assert.throws(() => store.verifyLoginCode('expired@example.com', b.code), /incorrect or has expired/);

  const c = store.requestLoginCode('guesser@example.com');
  const wrong = c.code === '000000' ? '111111' : '000000';
  for (let i = 0; i < store.config.loginCodeMaxAttempts; i++) {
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
  for (let i = 0; i < store.config.loginCodeMaxPerHour; i++) {
    store.requestLoginCode(email);
    delete store.state.loginCodes[email]; // pretend the 30-second resend wait has passed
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

test('the profile is not complete until a parking pin is saved', () => {
  const { code } = store.requestLoginCode('nopin@example.com');
  const { user } = store.verifyLoginCode('nopin@example.com', code);
  assert.throws(() => store.updateArea(user, { pin: { x: 1, y: 1 }, radiusBlocks: 3 }), (err) => err.code === 'PROFILE_INCOMPLETE',
    'the area belongs to a neighborhood, so the profile comes first');

  store.updateProfile(user, { name: 'NoPin', neighborhood: 'pinville', vehicle: { make: 'Honda', model: 'Fit' } });
  assert.strictEqual(store.isProfileComplete(user), false);
  assert.throws(() => store.createAnnouncement(user, { mode: 'warming', pos: { x: 1, y: 1 } }), (err) => err.code === 'PROFILE_INCOMPLETE');
  assert.throws(() => store.createRequest(user, {}), (err) => err.code === 'PROFILE_INCOMPLETE');

  store.updateArea(user, { pin: { x: 3.4, y: 5.1 }, radiusBlocks: 3, anyDistance: true });
  assert.deepStrictEqual(user.pin, { x: 3.4, y: 5 }, 'the pin snaps to a street');
  assert.strictEqual(user.pinLabel, '6th St between Elm & Fir Ave');
  assert.strictEqual(user.radiusBlocks, 3);
  assert.strictEqual(user.anyDistance, true);
  assert.strictEqual(store.isProfileComplete(user), true);
});

test('the parking area validates its pin and radius', () => {
  const user = makeUser('Area');
  assert.throws(() => store.updateArea(user, { pin: null, radiusBlocks: 3 }), /pick a location/);
  assert.throws(() => store.updateArea(user, { pin: { x: 1, y: 1 }, radiusBlocks: 0 }), /radius must be/);
  assert.throws(() => store.updateArea(user, { pin: { x: 1, y: 1 }, radiusBlocks: 99 }), /radius must be/);
  assert.deepStrictEqual(user.pin, { x: 5, y: 5 }, 'a refused change leaves the saved area alone');
});

test('moving to another neighborhood clears the pin, which belonged to the old map', () => {
  const user = makeUser('Mover');
  store.updateProfile(user, { name: 'Mover', neighborhood: 'elsewhere', vehicle: { make: 'Honda', model: 'Civic' } });
  assert.strictEqual(user.pin, null);
  assert.strictEqual(store.isProfileComplete(user), false);

  const stayer = makeUser('Stayer');
  store.updateProfile(stayer, { name: 'Stayer', neighborhood: 'testville', vehicle: { make: 'Honda', model: 'Fit' } });
  assert.deepStrictEqual(stayer.pin, { x: 5, y: 5 }, 'changing only the vehicle keeps the pin');
});

test('Pro is a per-account switch', () => {
  const user = makeUser('Pro');
  assert.strictEqual(store.selfView(user).pro, false);
  store.setPro(user, true);
  assert.strictEqual(store.selfView(user).pro, true);
});

// ---------- deletion ----------

test('deleting an account removes the user, their session and what they had in play', () => {
  const user = makeUser('Leaver', { neighborhood: 'hood-delete' });
  store.createAnnouncement(user, { mode: 'warming', pos: { x: 2, y: 2 } });
  assert.strictEqual(store.stateFor(user).spots.length, 1);
  store.deleteAccount(user);

  assert.strictEqual(store.getUserByToken(user.token), null);
  assert.ok(!JSON.stringify(store.state).includes(user.email), 'no trace of the email is left');
  assert.ok(!Object.values(store.state.spots).some((s) => s.userId === user.id));

  // The email is free again and starts a brand-new account.
  const { code } = store.requestLoginCode(user.email);
  const again = store.verifyLoginCode(user.email, code);
  assert.strictEqual(again.isNew, true);
  assert.notStrictEqual(again.user.id, user.id);
});
