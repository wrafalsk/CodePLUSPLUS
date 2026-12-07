'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { build, OUTPUT } = require('../tools/build-standalone');

test('spotswap-standalone.html is up to date with its sources', () => {
  assert.strictEqual(
    fs.readFileSync(OUTPUT, 'utf8'),
    build(),
    'run `npm run build:standalone` and commit the result'
  );
});

test('the standalone file is self-contained', () => {
  const html = build();
  assert.ok(!/<script[^>]+src=/.test(html), 'no external scripts');
  assert.ok(!/<link[^>]+href=/.test(html), 'no external stylesheets, icons or manifests');
  for (const piece of ['window.SpotSwapModules', 'function createCore', 'function createApi', 'const SpotMap', 'class ConnectingAnimation', 'MapLibre GL JS']) {
    assert.ok(html.includes(piece), `${piece} is inlined`);
  }
});

test('the standalone file runs the same rules files as the server, unmodified', () => {
  const html = build();
  for (const file of ['core', 'api', 'geo', 'vehicles']) {
    const source = fs.readFileSync(require.resolve(`../server/${file}.js`), 'utf8');
    assert.ok(html.includes(source), `server/${file}.js is included verbatim`);
  }
});
