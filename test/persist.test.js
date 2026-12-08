'use strict';

// Keeping the data in a file: what is written, how, and what happens when the
// file is missing or damaged.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const persist = require('../server/persist');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'spotswap-persist-'));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('nothing saved yet is not an error', () => {
  assert.strictEqual(persist.load(path.join(tmp(), 'none.json')), null);
});

test('a save is readable only by its owner and comes back exactly as it went in', () => {
  const file = path.join(tmp(), 'nested', 'dir', 'data.json');
  const state = { users: { u1: { id: 'u1', email: 'a@example.com', pin: { lat: 40.7, lng: -73.9 } } }, spots: {} };
  const saver = persist.createSaver(file, () => state);
  saver.now();

  assert.deepStrictEqual(persist.load(file), state);
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600, 'it holds personal data');
  assert.ok(!fs.existsSync(`${file}.tmp`), 'the temporary file is gone once the save is complete');
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(onDisk.format, persist.FORMAT);
  assert.ok(!Number.isNaN(Date.parse(onDisk.savedAt)));
});

test('many changes in quick succession become one write, and the last state wins', async () => {
  const file = path.join(tmp(), 'data.json');
  let state = { n: 0 };
  let reads = 0;
  const saver = persist.createSaver(file, () => { reads += 1; return state; }, { delayMs: 20 });
  for (let i = 1; i <= 50; i++) {
    state = { n: i };
    saver.soon();
  }
  assert.ok(!fs.existsSync(file), 'nothing is written until the pause');
  await wait(120);
  assert.deepStrictEqual(persist.load(file), { n: 50 });
  assert.strictEqual(reads, 1);

  // A change that arrives later is saved too.
  state = { n: 51 };
  saver.soon();
  await wait(120);
  assert.deepStrictEqual(persist.load(file), { n: 51 });
});

test('a damaged file stops the server rather than being overwritten', () => {
  const file = path.join(tmp(), 'data.json');
  fs.writeFileSync(file, '{"format":1,"state":{"users":');
  assert.throws(() => persist.load(file), /not valid JSON.*Refusing to start/s);
  fs.writeFileSync(file, JSON.stringify({ something: 'else' }));
  assert.throws(() => persist.load(file), /not a SpotSwap data file.*Refusing to start/s);
  fs.writeFileSync(file, JSON.stringify({ format: 999, state: {} }));
  assert.throws(() => persist.load(file), /Refusing to start/);
});

test('a write that fails is reported and does not damage what was saved before', async () => {
  const dir = tmp();
  const file = path.join(dir, 'data.json');
  let state = { ok: true };
  const errors = [];
  const saver = persist.createSaver(file, () => state, { delayMs: 10, onError: (err) => errors.push(err) });
  saver.now();

  const circular = {};
  circular.self = circular; // cannot be written as JSON
  state = circular;
  saver.soon();
  await wait(80);
  assert.strictEqual(errors.length, 1);
  assert.deepStrictEqual(persist.load(file), { ok: true }, 'the last good save is intact');
});

test('the hashing key is stable for a data file, and comes from SECRET_KEY when that is set', () => {
  const file = path.join(tmp(), 'data.json');
  const saved = process.env.SECRET_KEY;
  delete process.env.SECRET_KEY;
  try {
    const first = persist.secretKey(file);
    assert.strictEqual(first.length, 32);
    assert.deepStrictEqual(persist.secretKey(file), first, 'the same key after a restart');
    assert.strictEqual(fs.statSync(`${file}.key`).mode & 0o777, 0o600);
    assert.notDeepStrictEqual(persist.secretKey(''), persist.secretKey(''), 'with no data file, a new key each time');

    process.env.SECRET_KEY = 'a-long-secret-kept-in-the-hosts-secret-store';
    const fromEnv = persist.secretKey(file);
    assert.notDeepStrictEqual(fromEnv, first);
    assert.deepStrictEqual(persist.secretKey(''), fromEnv, 'and it does not depend on the file');
    process.env.SECRET_KEY = 'too-short';
    assert.throws(() => persist.secretKey(file), /at least 32 characters/);
  } finally {
    if (saved === undefined) delete process.env.SECRET_KEY;
    else process.env.SECRET_KEY = saved;
  }
});
