'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Keeps the server's data in one JSON file, so accounts survive a restart.
//
// The rules in core.js work on a single plain object, so "saving" is writing
// that object out and "loading" is reading it back. This is deliberately the
// simplest thing that is safe: one process, one file, replaced whole each
// time and never left half-written. It suits a service the size of a few
// neighborhoods. It is not a database: there can only be one server process,
// and every save rewrites everything.
//
// The file holds personal data — emails, numbers, parking pins — so it is
// created readable only by the user the server runs as.

const FORMAT = 1;

// Returns the saved state, or null if nothing has been saved yet. A file that
// exists but can't be understood stops the server: starting empty would mean
// overwriting everyone's accounts a moment later.
function load(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  let saved;
  try {
    saved = JSON.parse(text);
  } catch (err) {
    throw new Error(`${file} is not valid JSON (${err.message}). Refusing to start rather than overwrite it.`);
  }
  if (!saved || saved.format !== FORMAT || !saved.state || typeof saved.state !== 'object') {
    throw new Error(`${file} is not a SpotSwap data file this version understands. Refusing to start rather than overwrite it.`);
  }
  return saved.state;
}

function serialize(state) {
  return JSON.stringify({ format: FORMAT, savedAt: new Date().toISOString(), state });
}

// A write lands in a temporary file first and is then renamed over the real
// one, which the operating system does in one step: a crash mid-save leaves
// the previous version intact.
function writeSync(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

async function write(file, text) {
  const tmp = `${file}.tmp`;
  await fs.promises.writeFile(tmp, text, { mode: 0o600 });
  await fs.promises.rename(tmp, file);
}

// getState() returns the object to save. soon() asks for a save shortly, and
// many calls in quick succession become one write; now() saves at once and
// only returns when it is on disk (for shutting down).
function createSaver(file, getState, { delayMs = 250, onError = console.error } = {}) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  let timer = null;
  let writing = false;
  let again = false;

  async function run() {
    timer = null;
    if (writing) {
      again = true; // something changed while the last save was being written
      return;
    }
    writing = true;
    try {
      await write(file, serialize(getState()));
    } catch (err) {
      onError(err);
    } finally {
      writing = false;
      if (again) {
        again = false;
        soon();
      }
    }
  }

  function soon() {
    if (!timer) {
      timer = setTimeout(run, delayMs);
      timer.unref();
    }
  }

  function now() {
    clearTimeout(timer);
    timer = null;
    again = false;
    writeSync(file, serialize(getState()));
  }

  return { soon, now };
}

// The key that sign-in codes and session tokens are hashed with. It has to be
// the same after a restart or everyone would be signed out, so:
//   1. SECRET_KEY, if set — the better choice, kept in the host's secret store;
//   2. otherwise a key file next to the data, made on first start;
//   3. with no data file there is nothing to stay consistent with, and a new
//      random key is used each time.
function secretKey(dataFile) {
  const fromEnv = process.env.SECRET_KEY || '';
  if (fromEnv) {
    if (fromEnv.length < 32) throw new Error('SECRET_KEY must be at least 32 characters');
    return crypto.createHash('sha256').update(fromEnv).digest();
  }
  if (!dataFile) return crypto.randomBytes(32);
  const keyFile = `${dataFile}.key`;
  try {
    const key = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
    if (key.length === 32) return key;
    throw new Error(`${keyFile} does not hold a key`);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(path.resolve(keyFile)), { recursive: true });
  fs.writeFileSync(keyFile, `${key.toString('hex')}\n`, { mode: 0o600 });
  return key;
}

module.exports = { load, createSaver, secretKey, serialize, FORMAT };
