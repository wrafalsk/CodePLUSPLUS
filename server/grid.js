'use strict';

// The schematic neighborhood map.
//
// Every neighborhood is drawn as the same square grid of blocks. A location
// is { x, y } in block units: avenues run north-south at x = 0..SIZE, streets
// run east-west at y = 0..SIZE. Nothing here is a real-world coordinate — it
// is a stand-in until a real map provider is chosen, and it means the app
// never handles GPS positions.
//
// Pure JS with no require() calls: it also runs in the standalone demo.

const SIZE = 10;
const AVENUES = ['Ash', 'Birch', 'Cedar', 'Elm', 'Fir', 'Hazel', 'Maple', 'Oak', 'Pine', 'Spruce', 'Willow'];
const STREETS = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th', '11th'];

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

const round1 = (n) => Math.round(n * 10) / 10;
const clamp = (n) => Math.min(SIZE, Math.max(0, n));

// Cars and front doors are on streets, not in the middle of blocks, so any
// point is moved onto the nearest street or avenue.
function snapToStreet(input) {
  // Number(null) and Number('') are 0, which would quietly become a real place.
  const coordinate = (value) => (value === null || value === undefined || value === '' ? NaN : Number(value));
  const x = coordinate(input && input.x);
  const y = coordinate(input && input.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw fail(400, 'pick a location on the map');
  }
  let px = round1(clamp(x));
  let py = round1(clamp(y));
  const offAvenue = Math.abs(px - Math.round(px));
  const offStreet = Math.abs(py - Math.round(py));
  if (offAvenue <= offStreet) px = Math.round(px);
  else py = Math.round(py);
  return { x: px, y: py };
}

// Block-level description of a snapped point, e.g.
// "Elm Ave between 3rd & 4th St" or "Elm Ave & 4th St".
function labelFor(pos) {
  const onAvenue = Number.isInteger(pos.x);
  const onStreet = Number.isInteger(pos.y);
  if (onAvenue && onStreet) return `${AVENUES[pos.x]} Ave & ${STREETS[pos.y]} St`;
  if (onStreet) {
    const west = Math.floor(pos.x);
    return `${STREETS[pos.y]} St between ${AVENUES[west]} & ${AVENUES[west + 1]} Ave`;
  }
  const north = Math.floor(pos.y);
  return `${AVENUES[pos.x]} Ave between ${STREETS[north]} & ${STREETS[north + 1]} St`;
}

function describe(input) {
  const pos = snapToStreet(input);
  return { pos, label: labelFor(pos) };
}

// Walking distance in blocks. On a street grid you walk along the streets,
// so this is the sum of the two legs rather than a straight line.
function blocksBetween(a, b) {
  return round1(Math.abs(a.x - b.x) + Math.abs(a.y - b.y));
}

function definition() {
  return { size: SIZE, avenues: AVENUES, streets: STREETS };
}

module.exports = { SIZE, snapToStreet, labelFor, describe, blocksBetween, definition };
