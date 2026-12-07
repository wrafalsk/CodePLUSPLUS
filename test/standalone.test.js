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
  assert.ok(html.includes('window.SpotVehicles'), 'sizing rules are inlined');
});
