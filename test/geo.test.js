'use strict';

const test = require('node:test');
const assert = require('node:assert');
const geo = require('../server/geo');

// Two real places in Manhattan, a little over a kilometer apart.
const EMPIRE_STATE = { lat: 40.7484, lng: -73.9857 };
const TIMES_SQUARE = { lat: 40.758, lng: -73.9855 };

test('positions are checked and kept to about a meter', () => {
  assert.deepStrictEqual(geo.normalizePosition({ lat: 40.748441234, lng: -73.985664321 }), { lat: 40.74844, lng: -73.98566 });
  assert.deepStrictEqual(geo.normalizePosition({ lat: '40.7484', lng: '-73.9857' }), EMPIRE_STATE, 'strings are fine');
  assert.deepStrictEqual(geo.normalizePosition({ lat: -33.8688, lng: 151.2093 }), { lat: -33.8688, lng: 151.2093 }, 'anywhere on Earth');
});

test('missing or impossible positions are refused, not turned into a real place', () => {
  const bad = [
    null, undefined, {}, { lat: 40.7 }, { lng: -73.9 },
    { lat: null, lng: null }, { lat: '', lng: '' }, { lat: 'north', lng: 2 },
    { lat: 91, lng: 0 }, { lat: 40, lng: 181 }, { lat: Infinity, lng: 1 }, { lat: NaN, lng: 1 },
    { lat: 0, lng: 0 }, // "null island": what a missing value turns into
  ];
  for (const input of bad) {
    assert.throws(() => geo.normalizePosition(input), (err) => err.status === 400, JSON.stringify(input));
  }
});

test('distance is measured over the ground, and reported in blocks of about 80 meters', () => {
  const meters = geo.metersBetween(EMPIRE_STATE, TIMES_SQUARE);
  assert.ok(meters > 1060 && meters < 1075, `about 1.07 km, got ${meters}`);
  assert.strictEqual(geo.blocksBetween(EMPIRE_STATE, TIMES_SQUARE), 13.3);
  assert.strictEqual(geo.blocksBetween(TIMES_SQUARE, EMPIRE_STATE), 13.3, 'the same both ways');
  assert.strictEqual(geo.blocksBetween(EMPIRE_STATE, EMPIRE_STATE), 0);
  assert.strictEqual(geo.METERS_PER_BLOCK, 80);
});

test('offset moves a position by meters east and north', () => {
  assert.strictEqual(geo.blocksBetween(EMPIRE_STATE, geo.offset(EMPIRE_STATE, 800, 0)), 10);
  assert.strictEqual(geo.blocksBetween(EMPIRE_STATE, geo.offset(EMPIRE_STATE, 0, -400)), 5);
  assert.strictEqual(geo.blocksBetween(EMPIRE_STATE, geo.offset(EMPIRE_STATE, 240, 320)), 5, 'a 3-4-5 triangle');

  const north = geo.offset(EMPIRE_STATE, 0, 500);
  assert.ok(north.lat > EMPIRE_STATE.lat && north.lng === EMPIRE_STATE.lng);
  const west = geo.offset(EMPIRE_STATE, -500, 0);
  assert.ok(west.lng < EMPIRE_STATE.lng && west.lat === EMPIRE_STATE.lat);
});

test('it works far from New York too, where a degree of longitude is a different width', () => {
  for (const place of [{ lat: 59.9139, lng: 10.7522 }, { lat: -1.2921, lng: 36.8219 }, { lat: -54.8019, lng: -68.303 }]) {
    assert.strictEqual(geo.blocksBetween(place, geo.offset(place, 800, 0)), 10, JSON.stringify(place));
    assert.strictEqual(geo.blocksBetween(place, geo.offset(place, 0, 800)), 10, JSON.stringify(place));
  }
});

test('a coarsened position is close to the real one, but only about a block precise', () => {
  const exact = { lat: 40.74844, lng: -73.98566 };
  const coarse = geo.coarsen(exact);
  assert.deepStrictEqual(coarse, { lat: 40.748, lng: -73.986 });
  const off = geo.metersBetween(exact, coarse);
  assert.ok(off > 20 && off < 80, `within a block of the truth, got ${off} m`);

  // Everything inside one cell is indistinguishable.
  assert.deepStrictEqual(geo.coarsen({ lat: 40.74811, lng: -73.98629 }), coarse);
});

test('direction is given in words', () => {
  const from = EMPIRE_STATE;
  assert.strictEqual(geo.directionFrom(from, geo.offset(from, 0, 300)), 'north');
  assert.strictEqual(geo.directionFrom(from, geo.offset(from, 300, 0)), 'east');
  assert.strictEqual(geo.directionFrom(from, geo.offset(from, 0, -300)), 'south');
  assert.strictEqual(geo.directionFrom(from, geo.offset(from, -300, 0)), 'west');
  assert.strictEqual(geo.directionFrom(from, geo.offset(from, 300, 300)), 'north-east');
  assert.strictEqual(geo.directionFrom(from, geo.offset(from, -300, -300)), 'south-west');
});
