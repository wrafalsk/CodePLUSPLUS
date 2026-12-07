'use strict';

// Real-world positions and distances.
//
// A position is { lat, lng } in degrees. Distances are straight lines over the
// Earth's surface, reported in "blocks" because that is how people talk about
// walking to a parked car.
//
// Pure JS with no require() calls: it also runs in the standalone demo.

const EARTH_RADIUS_M = 6371008.8;

// A short city block: about 80 meters, roughly a minute's walk.
const METERS_PER_BLOCK = 80;

const DIRECTIONS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

function round(value, places) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

const toRadians = (degrees) => (degrees * Math.PI) / 180;
const toDegrees = (radians) => (radians * 180) / Math.PI;

// Checks a position and keeps 5 decimal places — about one meter, which is as
// precise as a parked car needs.
function normalizePosition(input) {
  // Number(null) and Number('') are 0, which would quietly become a real place.
  const coordinate = (value) => (value === null || value === undefined || value === '' ? NaN : Number(value));
  const lat = coordinate(input && input.lat);
  const lng = coordinate(input && input.lng);
  const valid = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  // 0, 0 is open ocean off West Africa: in practice it is a missing value, not a place.
  if (!valid || (lat === 0 && lng === 0)) throw fail(400, 'pick a location on the map');
  return { lat: round(lat, 5), lng: round(lng, 5) };
}

function metersBetween(a, b) {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function blocksBetween(a, b) {
  return round(metersBetween(a, b) / METERS_PER_BLOCK, 1);
}

// What a neighbor who is not part of a swap is shown instead of the exact
// spot: the position rounded to 3 decimal places, a cell roughly a block
// across. The exact position is for the two people in the swap.
function coarsen(position) {
  return { lat: round(position.lat, 3), lng: round(position.lng, 3) };
}

// The position `eastMeters` east and `northMeters` north of another.
function offset(position, eastMeters, northMeters) {
  const lat = position.lat + toDegrees(northMeters / EARTH_RADIUS_M);
  const lng = position.lng + toDegrees(eastMeters / (EARTH_RADIUS_M * Math.cos(toRadians(position.lat))));
  return normalizePosition({ lat, lng });
}

// Which way `to` lies from `from`, in words: "north", "south-west"…
function directionFrom(from, to) {
  const dLng = toRadians(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(toRadians(to.lat));
  const x =
    Math.cos(toRadians(from.lat)) * Math.sin(toRadians(to.lat)) -
    Math.sin(toRadians(from.lat)) * Math.cos(toRadians(to.lat)) * Math.cos(dLng);
  const bearing = (toDegrees(Math.atan2(y, x)) + 360) % 360;
  return DIRECTIONS[Math.round(bearing / 45) % 8];
}

module.exports = { METERS_PER_BLOCK, normalizePosition, metersBetween, blocksBetween, coarsen, offset, directionFrom };
