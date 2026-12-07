'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const { createCore } = require('./core');

// The server's one instance of the rules in core.js, wired to real
// cryptography and kept in memory.

// Fires 'change' with the neighborhood name whenever matching state mutates,
// so the server can push live updates to connected clients.
const bus = new EventEmitter();
bus.setMaxListeners(0);

// Keys the hashes of sign-in codes and session tokens. Regenerated on every
// start, so those hashes are useless outside this process.
const SERVER_SECRET = crypto.randomBytes(32);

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
  })
);

const sweeper = setInterval(() => core.sweep(), SWEEP_INTERVAL_MS);
sweeper.unref();

module.exports = Object.assign(core, { bus });
