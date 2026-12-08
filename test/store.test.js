'use strict';

// Accounts, sign-in and profiles, exercised on the server's real store (real
// cryptography, real clock). The matching rules are in matching.test.js.

const test = require('node:test');
const assert = require('node:assert');
const store = require('../server/store');

const HOME = { lat: 40.7484, lng: -73.9857 };

let counter = 0;

// Signs a new user in and gives them a complete profile.
function makeUser(name, { neighborhood = 'testville', make = 'Honda', model = 'Civic', color = '', pin = HOME } = {}) {
  const email = `${name.toLowerCase()}-${counter++}@example.com`;
  const { code } = store.requestLoginCode(email);
  const { token, user } = store.verifyLoginCode(email, code);
  store.updateProfile(user, { name, neighborhood, vehicle: { make, model, color }, acceptTerms: true });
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
  assert.throws(() => store.updateArea(user, { pin: HOME, radiusBlocks: 3 }), (err) => err.code === 'PROFILE_INCOMPLETE',
    'the profile comes first');

  store.updateProfile(user, { name: 'NoPin', neighborhood: 'pinville', vehicle: { make: 'Honda', model: 'Fit' }, acceptTerms: true });
  assert.strictEqual(store.isProfileComplete(user), false);
  assert.throws(() => store.createAnnouncement(user, { mode: 'warming', pos: HOME }), (err) => err.code === 'PROFILE_INCOMPLETE');
  assert.throws(() => store.createRequest(user, {}), (err) => err.code === 'PROFILE_INCOMPLETE');

  store.updateArea(user, { pin: { lat: '40.748441234', lng: -73.985664321 }, radiusBlocks: 3, anyDistance: true });
  assert.deepStrictEqual(user.pin, { lat: 40.74844, lng: -73.98566 }, 'a real position, kept to about a meter');
  assert.strictEqual(user.radiusBlocks, 3);
  assert.strictEqual(user.anyDistance, true);
  assert.strictEqual(store.isProfileComplete(user), true);
});

test('the parking area validates its pin and radius', () => {
  const user = makeUser('Area');
  const elsewhere = { lat: 40.75, lng: -73.99 };
  assert.throws(() => store.updateArea(user, { pin: null, radiusBlocks: 3 }), /pick a location/);
  assert.throws(() => store.updateArea(user, { pin: { lat: 95, lng: -73.99 }, radiusBlocks: 3 }), /pick a location/);
  assert.throws(() => store.updateArea(user, { pin: { lat: 0, lng: 0 }, radiusBlocks: 3 }), /pick a location/);
  assert.throws(() => store.updateArea(user, { pin: elsewhere, radiusBlocks: 0 }), /radius must be/);
  assert.throws(() => store.updateArea(user, { pin: elsewhere, radiusBlocks: 99 }), /radius must be/);
  assert.deepStrictEqual(user.pin, HOME, 'a refused change leaves the saved area alone');
});

test('the pin is a real place, so it survives a change of vehicle or neighborhood name', () => {
  const user = makeUser('Mover');
  store.updateProfile(user, { name: 'Mover', neighborhood: 'elsewhere', vehicle: { make: 'Honda', model: 'Fit' } });
  assert.deepStrictEqual(user.pin, HOME);
  assert.strictEqual(store.isProfileComplete(user), true);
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
  store.createAnnouncement(user, { mode: 'warming', pos: HOME });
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

// ---------- signing in with a mobile number ----------

test('a mobile number signs in like an email does, however it is typed', () => {
  const first = store.requestLoginCode('(415) 555-0132');
  assert.deepStrictEqual(
    { kind: first.kind, to: first.to, phone: first.phone },
    { kind: 'phone', to: '+14155550132', phone: '+14155550132' },
    'a number without a country code is taken to be a US one'
  );
  assert.match(first.code, /^\d{6}$/);

  const signup = store.verifyLoginCode('+1 415 555 0132', first.code);
  assert.strictEqual(signup.isNew, true);
  assert.strictEqual(signup.user.phone, '+14155550132');
  assert.strictEqual(signup.user.email, null);
  assert.strictEqual(store.selfView(signup.user).phone, '+14155550132');

  delete store.state.loginCodes['+14155550132']; // pretend the resend wait has passed
  const second = store.requestLoginCode('1-415-555-0132');
  const login = store.verifyLoginCode('4155550132', second.code);
  assert.strictEqual(login.isNew, false);
  assert.strictEqual(login.user.id, signup.user.id, 'the same number in another format is the same account');
});

test('numbers from other countries are accepted with a country code; nonsense is not', () => {
  assert.strictEqual(store.requestLoginCode('+44 20 7946 0958').to, '+442079460958');
  assert.strictEqual(store.normalizeLogin('0044 20 7946 0958').to, '+442079460958', '00 is "+" in most of the world');
  assert.strictEqual(store.normalizeLogin('+81 3-1234-5678').to, '+81312345678');

  for (const bad of ['555-0132', '+1 055 555 0100', '415 155 0100', '12345', '+', 'call me', '+44 20 7946 0958 ext 2', '']) {
    assert.throws(() => store.requestLoginCode(bad), /valid email address or mobile number/, `"${bad}" is refused`);
  }
  // Anything with an @ is treated as an email address, and held to that standard.
  assert.throws(() => store.requestLoginCode('415@555'), /valid email address/);
});

test('an email and a number are separate accounts, each with its own limits', () => {
  const byEmail = store.requestLoginCode('twoways@example.com');
  const byPhone = store.requestLoginCode('212-555-0147');
  const a = store.verifyLoginCode('twoways@example.com', byEmail.code).user;
  const b = store.verifyLoginCode('212-555-0147', byPhone.code).user;
  assert.notStrictEqual(a.id, b.id);

  // A code sent to one is no use for the other.
  delete store.state.loginCodes['+12125550147'];
  const again = store.requestLoginCode('212-555-0147');
  assert.throws(() => store.verifyLoginCode('twoways@example.com', again.code), /incorrect or has expired/);

  // The 30-second wait and the hourly cap apply to a number just as to an email.
  assert.throws(() => store.requestLoginCode('(212) 555-0147'), (err) => err.status === 429);
  for (let i = 0; i < 3; i++) {
    delete store.state.loginCodes['+12125550147'];
    store.requestLoginCode('212-555-0147');
  }
  delete store.state.loginCodes['+12125550147'];
  assert.throws(() => store.requestLoginCode('212-555-0147'), /too many codes requested for this number/);
});

test('a code that could not be delivered is thrown away', () => {
  const { to } = store.requestLoginCode('646-555-0119');
  assert.ok(store.state.loginCodes[to]);
  store.discardLoginCode('646 555 0119');
  assert.strictEqual(store.state.loginCodes[to], undefined);
  store.requestLoginCode('646-555-0119'); // no 30-second wait after a failed delivery
});

test('deleting an account that signs in by number erases the number', () => {
  const { code } = store.requestLoginCode('718-555-0164');
  const { user } = store.verifyLoginCode('718-555-0164', code);
  store.deleteAccount(user);
  assert.ok(!JSON.stringify(store.state).includes('7185550164'));
  delete store.state.loginCodes['+17185550164'];
  const fresh = store.requestLoginCode('718-555-0164');
  assert.strictEqual(store.verifyLoginCode('718-555-0164', fresh.code).isNew, true);
});
