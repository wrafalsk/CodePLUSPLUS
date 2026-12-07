'use strict';

const test = require('node:test');
const assert = require('node:assert');
const grid = require('../server/grid');

test('points snap onto the nearest street or avenue', () => {
  assert.deepStrictEqual(grid.snapToStreet({ x: 3.4, y: 5.1 }), { x: 3.4, y: 5 }, 'closer to a street');
  assert.deepStrictEqual(grid.snapToStreet({ x: 3.1, y: 5.4 }), { x: 3, y: 5.4 }, 'closer to an avenue');
  assert.deepStrictEqual(grid.snapToStreet({ x: 2.96, y: 7.02 }), { x: 3, y: 7 }, 'near a corner becomes the corner');
  assert.deepStrictEqual(grid.snapToStreet({ x: '4', y: '6.5' }), { x: 4, y: 6.5 }, 'strings from a query are fine');
});

test('points outside the map are pulled to its edge', () => {
  assert.deepStrictEqual(grid.snapToStreet({ x: -3, y: 4.5 }), { x: 0, y: 4.5 });
  assert.deepStrictEqual(grid.snapToStreet({ x: 99, y: 99 }), { x: grid.SIZE, y: grid.SIZE });
});

test('missing or nonsense coordinates are refused, not treated as the origin', () => {
  for (const bad of [null, undefined, {}, { x: 1 }, { x: null, y: null }, { x: '', y: '' }, { x: 'a', y: 2 }, { x: Infinity, y: 1 }]) {
    assert.throws(() => grid.snapToStreet(bad), (err) => err.status === 400, JSON.stringify(bad));
  }
});

test('labels are block-level: a street between two avenues, or a corner', () => {
  assert.strictEqual(grid.labelFor({ x: 3.4, y: 5 }), '6th St between Elm & Fir Ave');
  assert.strictEqual(grid.labelFor({ x: 3, y: 5.4 }), 'Elm Ave between 6th & 7th St');
  assert.strictEqual(grid.labelFor({ x: 3, y: 5 }), 'Elm Ave & 6th St');
  assert.strictEqual(grid.labelFor({ x: 0, y: 0 }), 'Ash Ave & 1st St');
  assert.strictEqual(grid.labelFor({ x: grid.SIZE, y: grid.SIZE }), 'Willow Ave & 11th St');
});

test('every snapped point on the map has a label with real street names', () => {
  for (let x = 0; x <= grid.SIZE; x += 0.3) {
    for (let y = 0; y <= grid.SIZE; y += 0.7) {
      const { pos, label } = grid.describe({ x, y });
      assert.ok(Number.isInteger(pos.x) || Number.isInteger(pos.y), 'on a street');
      assert.ok(!/undefined/.test(label), `${JSON.stringify(pos)} -> ${label}`);
    }
  }
});

test('distance is counted in blocks walked along the streets', () => {
  assert.strictEqual(grid.blocksBetween({ x: 2, y: 2 }, { x: 5, y: 6 }), 7);
  assert.strictEqual(grid.blocksBetween({ x: 2, y: 2 }, { x: 2, y: 2 }), 0);
  assert.strictEqual(grid.blocksBetween({ x: 2.5, y: 3 }, { x: 3, y: 3.2 }), 0.7);
  assert.strictEqual(grid.blocksBetween({ x: 5, y: 6 }, { x: 2, y: 2 }), 7, 'symmetric');
});
