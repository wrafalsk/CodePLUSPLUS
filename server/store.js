'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const vehicles = require('./vehicles');

// Fires 'change' with the neighborhood name whenever matching state mutates,
// so the server can push live updates to connected clients.
const bus = new EventEmitter();
bus.setMaxListeners(0);

const GRACE_PERIOD_MINUTES = Number(process.env.GRACE_PERIOD_MINUTES) || 15;
const SCHEDULED_TTL_MINUTES = Number(process.env.SCHEDULED_TTL_MINUTES) || 240;
const SWEEP_INTERVAL_MS = 30 * 1000;

// Sign-in code limits. Together they bound guessing to
// LOGIN_CODE_MAX_PER_HOUR x LOGIN_CODE_MAX_ATTEMPTS tries per hour per email,
// out of a million possible codes.
const LOGIN_CODE_TTL_MS = 10 * 60 * 1000;
const LOGIN_CODE_RESEND_MS = 30 * 1000;
const LOGIN_CODE_MAX_ATTEMPTS = 5;
const LOGIN_CODE_MAX_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const STREAM_TICKET_TTL_MS = 60 * 1000;

// Keys the HMACs below. Regenerated on every start, so a dump of this
// process's memory is the only place stored codes/tokens could be checked.
const SERVER_SECRET = crypto.randomBytes(32);

// Persistent accounts.
// id -> { id, email, name, neighborhood, vehicle, createdAt }
const users = new Map();
const userIdByEmail = new Map();

// Short-lived auth state. Codes and tokens are stored only as HMACs.
const loginCodes = new Map(); // email -> { hash, expiresAt, attempts, sentAt }
const codeRequests = new Map(); // email -> [timestamps of codes requested in the last hour]
const sessions = new Map(); // hmac(token) -> { userId, expiresAt }
const streamTickets = new Map(); // ticket -> { userId, expiresAt }

// Ephemeral matching state: deleted on completion, cancellation or expiry.
// id -> { id, userId, neighborhood, car, vehicleLengthM, sizeClass, ownerName,
//         locationText, mode, leavingAt, expiresAt, createdAt, claimedBy,
//         claimerName, claimFit, status }
const announcements = new Map();

function id() {
  return crypto.randomBytes(9).toString('base64url');
}

function fail(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

function hmac(value) {
  return crypto.createHmac('sha256', SERVER_SECRET).update(String(value)).digest();
}

// Anonymous lifecycle log — the raw material for tuning the grace period and
// the sizing margin. No user ids, emails or locations.
function logEvent(event, ann) {
  console.log(JSON.stringify({
    at: new Date().toISOString(),
    event, // created | claimed | unclaimed | completed | expired
    mode: ann.mode,
    neighborhood: ann.neighborhood,
    sizeClass: ann.sizeClass,
    gracePeriodMinutes: GRACE_PERIOD_MINUTES,
    msSinceCreated: Date.now() - ann.createdAt,
    wasClaimed: !!ann.claimedBy,
    // 'fits' | 'tight' for a claimed spot: lets completed vs. expired
    // handoffs be compared by how snug the match was.
    claimFit: ann.claimFit || null,
  }));
}

// ---------- accounts & sign-in ----------

function normalizeEmail(email) {
  const value = String(email || '').trim().toLowerCase();
  if (value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    throw fail(400, 'enter a valid email address');
  }
  return value;
}

function normalizeNeighborhood(n) {
  return String(n || '').toLowerCase().trim().replace(/\s+/g, '-').slice(0, 60);
}

// Step 1 of sign-in. Returns the plain code so the caller can deliver it;
// only its HMAC is kept. Works the same whether or not an account exists,
// so it can't be used to discover who has signed up.
function requestLoginCode(rawEmail) {
  const email = normalizeEmail(rawEmail);
  const now = Date.now();
  const existing = loginCodes.get(email);
  if (existing && now - existing.sentAt < LOGIN_CODE_RESEND_MS) {
    throw fail(429, 'a code was just sent — wait a moment before requesting another');
  }
  const recent = (codeRequests.get(email) || []).filter((sentAt) => now - sentAt < HOUR_MS);
  if (recent.length >= LOGIN_CODE_MAX_PER_HOUR) {
    throw fail(429, 'too many codes requested for this email — try again in an hour');
  }
  recent.push(now);
  codeRequests.set(email, recent);

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  loginCodes.set(email, {
    hash: hmac(`${email}:${code}`),
    expiresAt: now + LOGIN_CODE_TTL_MS,
    attempts: 0,
    sentAt: now,
  });
  return { email, code };
}

// Step 2 of sign-in. Creates the account on first use.
function verifyLoginCode(rawEmail, rawCode) {
  const email = normalizeEmail(rawEmail);
  const entry = loginCodes.get(email);
  if (!entry || entry.expiresAt <= Date.now()) {
    loginCodes.delete(email);
    throw fail(401, 'that code is incorrect or has expired');
  }
  entry.attempts += 1;
  if (entry.attempts > LOGIN_CODE_MAX_ATTEMPTS) {
    loginCodes.delete(email);
    throw fail(429, 'too many attempts — request a new code');
  }
  const candidate = hmac(`${email}:${String(rawCode || '').trim()}`);
  if (!crypto.timingSafeEqual(candidate, entry.hash)) {
    throw fail(401, 'that code is incorrect or has expired');
  }
  loginCodes.delete(email); // single use

  let user = users.get(userIdByEmail.get(email));
  const isNew = !user;
  if (!user) {
    user = { id: id(), email, name: '', neighborhood: '', vehicle: null, createdAt: Date.now() };
    users.set(user.id, user);
    userIdByEmail.set(email, user.id);
  }

  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(hmac(token).toString('hex'), { userId: user.id, expiresAt: Date.now() + SESSION_TTL_MS });
  return { token, user, isNew };
}

function getUserByToken(token) {
  if (!token) return null;
  const key = hmac(token).toString('hex');
  const session = sessions.get(key);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(key);
    return null;
  }
  return users.get(session.userId) || null;
}

function revokeSession(token) {
  if (token) sessions.delete(hmac(token).toString('hex'));
}

// EventSource can't send headers, so the live stream is opened with a
// single-use, 60-second ticket instead of putting the session token in a URL.
function createStreamTicket(user) {
  const ticket = id() + id();
  streamTickets.set(ticket, { userId: user.id, expiresAt: Date.now() + STREAM_TICKET_TTL_MS });
  return ticket;
}

function redeemStreamTicket(ticket) {
  const entry = streamTickets.get(ticket);
  streamTickets.delete(ticket);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return users.get(entry.userId) || null;
}

function isProfileComplete(user) {
  return !!(user && user.name && user.neighborhood && user.vehicle);
}

// Drops everything a user has in play: their own announcement and any claims
// they hold on other people's spots.
function releaseUserState(userId) {
  for (const ann of announcements.values()) {
    if (ann.userId === userId) {
      logEvent('unclaimed', ann);
      announcements.delete(ann.id);
      bus.emit('change', ann.neighborhood);
    } else if (ann.claimedBy === userId) {
      ann.claimedBy = null;
      ann.claimerName = null;
      ann.claimFit = null;
      ann.status = 'open';
      bus.emit('change', ann.neighborhood);
    }
  }
}

function updateProfile(user, input) {
  const name = String((input && input.name) || '').trim().slice(0, 40);
  const neighborhood = normalizeNeighborhood(input && input.neighborhood);
  if (!name) throw fail(400, 'display name is required');
  if (!neighborhood) throw fail(400, 'neighborhood is required');
  const vehicle = vehicles.resolveVehicle((input && input.vehicle) || {});

  // A different car or neighborhood can invalidate a spot or a claim.
  releaseUserState(user.id);
  user.name = name;
  user.neighborhood = neighborhood;
  user.vehicle = vehicle;
  return user;
}

function deleteAccount(user) {
  releaseUserState(user.id);
  for (const [key, session] of sessions) {
    if (session.userId === user.id) sessions.delete(key);
  }
  for (const [ticket, entry] of streamTickets) {
    if (entry.userId === user.id) streamTickets.delete(ticket);
  }
  loginCodes.delete(user.email);
  codeRequests.delete(user.email);
  userIdByEmail.delete(user.email);
  users.delete(user.id);
}

// ---------- announcements ----------

function requireProfile(user) {
  if (!isProfileComplete(user)) throw fail(409, 'finish setting up your profile first', 'PROFILE_INCOMPLETE');
}

function createAnnouncement(user, { mode, leavingAt, locationText } = {}) {
  requireProfile(user);

  // One active announcement per user — replace any existing one.
  for (const ann of announcements.values()) {
    if (ann.userId === user.id) announcements.delete(ann.id);
  }

  const now = Date.now();
  let leaving, expires;
  if (mode === 'warming') {
    leaving = now + GRACE_PERIOD_MINUTES * 60 * 1000;
    expires = leaving;
  } else {
    leaving = Number(leavingAt);
    if (!Number.isFinite(leaving) || leaving <= now) {
      throw fail(400, 'leavingAt must be a future timestamp');
    }
    if (leaving - now > SCHEDULED_TTL_MINUTES * 60 * 1000) {
      throw fail(400, `leavingAt must be within ${SCHEDULED_TTL_MINUTES} minutes`);
    }
    // Keep it visible through the grace window after the stated time.
    expires = leaving + GRACE_PERIOD_MINUTES * 60 * 1000;
  }

  const ann = {
    id: id(),
    userId: user.id,
    neighborhood: user.neighborhood,
    car: user.vehicle.label,
    vehicleLengthM: user.vehicle.lengthM,
    sizeClass: user.vehicle.sizeClass,
    ownerName: user.name,
    locationText: String(locationText || '').slice(0, 100),
    mode: mode === 'warming' ? 'warming' : 'scheduled',
    leavingAt: leaving,
    expiresAt: expires,
    createdAt: now,
    claimedBy: null,
    claimerName: null,
    claimFit: null,
    status: 'open',
  };
  announcements.set(ann.id, ann);
  logEvent('created', ann);
  bus.emit('change', ann.neighborhood);
  return ann;
}

function listAnnouncements(neighborhood) {
  const hood = normalizeNeighborhood(neighborhood);
  return [...announcements.values()]
    .filter((a) => a.neighborhood === hood)
    .sort((a, b) => a.leavingAt - b.leavingAt);
}

// How well would this user's vehicle fit the spot being vacated?
function fitForUser(ann, user) {
  if (!user || !user.vehicle) return null;
  return vehicles.fitFor(ann.vehicleLengthM, user.vehicle.lengthM);
}

function claimAnnouncement(annId, claimer) {
  requireProfile(claimer);
  const ann = announcements.get(annId);
  if (!ann || ann.neighborhood !== claimer.neighborhood) throw fail(404, 'announcement not found');
  if (ann.userId === claimer.id) throw fail(400, "you can't claim your own spot");
  if (ann.claimedBy && ann.claimedBy !== claimer.id) throw fail(409, 'spot already claimed');

  const { fit } = fitForUser(ann, claimer);
  if (fit === 'too-big') {
    throw fail(409, `this spot is too small for your ${claimer.vehicle.make} ${claimer.vehicle.model}`, 'TOO_SMALL');
  }

  ann.claimedBy = claimer.id;
  ann.claimerName = claimer.name;
  ann.claimFit = fit;
  ann.status = 'claimed';
  logEvent('claimed', ann);
  bus.emit('change', ann.neighborhood);
  return ann;
}

function completeAnnouncement(annId, userId) {
  const ann = announcements.get(annId);
  if (!ann) throw fail(404, 'announcement not found');
  if (ann.userId !== userId) throw fail(403, 'only the announcer can complete a handoff');
  ann.status = 'completed';
  logEvent('completed', ann);
  announcements.delete(ann.id); // gone the moment it's done
  bus.emit('change', ann.neighborhood);
  return ann;
}

function cancelAnnouncement(annId, userId) {
  const ann = announcements.get(annId);
  if (!ann) return;
  if (ann.userId !== userId) throw fail(403, 'only the announcer can cancel');
  logEvent('unclaimed', ann);
  announcements.delete(ann.id);
  bus.emit('change', ann.neighborhood);
}

// TTL sweeper — deletion is the default state of everything short-lived.
function sweep() {
  const now = Date.now();
  for (const ann of announcements.values()) {
    if (ann.expiresAt <= now) {
      logEvent('expired', ann);
      announcements.delete(ann.id);
      bus.emit('change', ann.neighborhood);
    }
  }
  for (const [email, entry] of loginCodes) {
    if (entry.expiresAt <= now) loginCodes.delete(email);
  }
  for (const [email, sent] of codeRequests) {
    if (sent.every((sentAt) => now - sentAt >= HOUR_MS)) codeRequests.delete(email);
  }
  for (const [key, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(key);
  }
  for (const [ticket, entry] of streamTickets) {
    if (entry.expiresAt <= now) streamTickets.delete(ticket);
  }
}

const sweeper = setInterval(sweep, SWEEP_INTERVAL_MS);
sweeper.unref();

module.exports = {
  GRACE_PERIOD_MINUTES,
  LOGIN_CODE_MAX_ATTEMPTS,
  LOGIN_CODE_MAX_PER_HOUR,
  bus,
  requestLoginCode,
  verifyLoginCode,
  getUserByToken,
  revokeSession,
  createStreamTicket,
  redeemStreamTicket,
  isProfileComplete,
  updateProfile,
  deleteAccount,
  createAnnouncement,
  listAnnouncements,
  fitForUser,
  claimAnnouncement,
  completeAnnouncement,
  cancelAnnouncement,
  sweep, // exported for tests
  _loginCodes: loginCodes, // exported for tests (expiry simulation)
};
