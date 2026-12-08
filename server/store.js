'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const { createCore, upgradeState } = require('./core');
const persist = require('./persist');
const sms = require('./sms');

// The server's one instance of the rules in core.js, wired to real
// cryptography. The data is in memory; with DATA_FILE set it is also kept on
// disk, so it is still there after a restart.

// Fires 'change' with the neighborhood name whenever matching state mutates,
// so the server can push live updates to connected clients.
const bus = new EventEmitter();
bus.setMaxListeners(0);

const DATA_FILE = process.env.DATA_FILE || '';

// Keys the hashes of sign-in codes and session tokens, so that a copy of the
// stored data is not enough to sign in as anyone.
const SERVER_SECRET = persist.secretKey(DATA_FILE);

const SWEEP_INTERVAL_MS = 10 * 1000;

function envNumber(name) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function defined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

const core = createCore(
  {
    now: () => Date.now(),
    randomId: () => crypto.randomBytes(9).toString('base64url'),
    randomToken: () => crypto.randomBytes(32).toString('base64url'),
    randomCode: () => String(crypto.randomInt(0, 1000000)).padStart(6, '0'),
    hash: (value) => crypto.createHmac('sha256', SERVER_SECRET).update(String(value)).digest('hex'),
    safeEqual: (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)),
    log: (event) => console.log(JSON.stringify(Object.assign({ at: new Date().toISOString() }, event))),
    onChange: (neighborhood) => bus.emit('change', neighborhood),
  },
  defined({
    gracePeriodMinutes: envNumber('GRACE_PERIOD_MINUTES'),
    scheduledTtlMinutes: envNumber('SCHEDULED_TTL_MINUTES'),
    // Signing in with a mobile number needs a way to send texts.
    phoneSignIn: sms.available(),
    phoneDefaultCountryCode: /^\d{1,3}$/.test(process.env.PHONE_DEFAULT_COUNTRY_CODE || '')
      ? process.env.PHONE_DEFAULT_COUNTRY_CODE
      : undefined,
  })
);

// The account app-store reviewers use: it signs in with a fixed code, because
// they cannot receive one. Off unless both are set.
if (process.env.REVIEW_LOGIN || process.env.REVIEW_CODE) {
  if (!/^\d{6}$/.test(process.env.REVIEW_CODE || '')) throw new Error('REVIEW_CODE must be exactly 6 digits');
  const { kind, to } = core.normalizeLogin(process.env.REVIEW_LOGIN);
  if (kind !== 'email') throw new Error('REVIEW_LOGIN must be an email address');
  core.config.reviewLogin = to;
  core.config.reviewCode = process.env.REVIEW_CODE;
}

// ---------- keeping it on disk ----------

// Sign-in codes are good for ten minutes and guessable from their hash by
// anyone holding the key, and stream tickets for one minute: neither is worth
// writing down, so neither ever is.
const forDisk = () => Object.assign({}, core.state, { loginCodes: {}, streamTickets: {} });

let saver = null;
if (DATA_FILE) {
  const saved = persist.load(DATA_FILE);
  if (saved) core.state = upgradeState(saved);
  saver = persist.createSaver(DATA_FILE, forDisk);
  bus.on('change', () => saver.soon());
}

// Ask for a save shortly. Called after anything that may have changed data.
const saveSoon = () => {
  if (saver) saver.soon();
};
// Save and wait for it to be on disk. Called when shutting down.
const saveNow = () => {
  if (saver) saver.now();
};

const sweeper = setInterval(() => {
  if (core.sweep()) saveSoon();
}, SWEEP_INTERVAL_MS);
sweeper.unref();

module.exports = Object.assign(core, { bus, saveSoon, saveNow, dataFile: DATA_FILE });
