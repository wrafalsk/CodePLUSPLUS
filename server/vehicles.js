'use strict';

// Vehicle dimensions and the spot-sizing rules.
//
// Pure JS with no require() calls on purpose: this exact file is also inlined
// into the standalone browser demo, so the sizing rules have one source of
// truth.
//
// THE RULE: a parallel spot is at least as long as the car that just left it,
// plus a little slack to the cars in front and behind. So:
//   - your car is no longer than the departing car      -> "fits"
//   - your car is longer, but within SPOT_MARGIN_M      -> "tight"
//   - your car is longer than that                      -> "too-big"
// Length is the constraint that matters for street parking; width and height
// rarely decide whether a car goes into a gap.

const envMargin = Number(process.env.SPOT_MARGIN_M);
const SPOT_MARGIN_M = Number.isFinite(envMargin) && envMargin >= 0 ? envMargin : 0.4;

// Ordered smallest to largest. maxLengthM is null for the open-ended top class.
// typicalLengthM is what we assume when a user only picks a class.
const SIZE_CLASSES = [
  { id: 'compact', label: 'Compact', maxLengthM: 4.4, typicalLengthM: 4.1, examples: 'Honda Fit, Mini Cooper, VW Golf' },
  { id: 'midsize', label: 'Midsize', maxLengthM: 4.85, typicalLengthM: 4.65, examples: 'Civic, Corolla, RAV4, Model 3' },
  { id: 'fullsize', label: 'Full-size', maxLengthM: 5.3, typicalLengthM: 5.05, examples: 'Accord, Outback, Highlander, minivans' },
  { id: 'oversize', label: 'Oversize', maxLengthM: null, typicalLengthM: 5.8, examples: 'F-150, Suburban, Sprinter van' },
];

// [make, model, overall length in meters]. Approximate current-generation
// figures for common US-market vehicles; trims and model years vary by a few
// centimeters, which the "tight" band absorbs.
const ROWS = [
  ['Smart', 'Fortwo', 2.69],
  ['Fiat', '500', 3.57],
  ['Chevrolet', 'Spark', 3.64],
  ['Mini', 'Cooper', 3.86],
  ['Mini', 'Hardtop', 3.86],
  ['Mini', 'Countryman', 4.43],
  ['Mazda', 'MX-5 Miata', 3.91],
  ['Mazda', 'Miata', 3.91],
  ['Mazda', 'Mazda3', 4.46],
  ['Mazda', 'CX-30', 4.4],
  ['Mazda', 'CX-5', 4.58],
  ['Mazda', 'CX-9', 5.07],
  ['Honda', 'Fit', 4.1],
  ['Honda', 'HR-V', 4.57],
  ['Honda', 'Civic', 4.67],
  ['Honda', 'CR-V', 4.69],
  ['Honda', 'Accord', 4.97],
  ['Honda', 'Pilot', 5.09],
  ['Honda', 'Odyssey', 5.21],
  ['Toyota', 'Yaris', 4.0],
  ['Toyota', 'Prius', 4.6],
  ['Toyota', 'RAV4', 4.6],
  ['Toyota', 'Corolla', 4.63],
  ['Toyota', '4Runner', 4.83],
  ['Toyota', 'Camry', 4.92],
  ['Toyota', 'Highlander', 4.95],
  ['Toyota', 'Sienna', 5.18],
  ['Toyota', 'Tacoma', 5.39],
  ['Toyota', 'Tundra', 5.93],
  ['Nissan', 'Versa', 4.5],
  ['Nissan', 'Leaf', 4.48],
  ['Nissan', 'Sentra', 4.64],
  ['Nissan', 'Rogue', 4.65],
  ['Nissan', 'Altima', 4.9],
  ['Hyundai', 'Kona', 4.35],
  ['Hyundai', 'Elantra', 4.68],
  ['Hyundai', 'Tucson', 4.63],
  ['Hyundai', 'Sonata', 4.9],
  ['Hyundai', 'Santa Fe', 4.83],
  ['Kia', 'Soul', 4.2],
  ['Kia', 'Forte', 4.64],
  ['Kia', 'Sportage', 4.66],
  ['Kia', 'Telluride', 5.0],
  ['Volkswagen', 'Golf', 4.28],
  ['Volkswagen', 'Jetta', 4.74],
  ['Volkswagen', 'Tiguan', 4.7],
  ['Volkswagen', 'Atlas', 5.1],
  ['Subaru', 'Impreza', 4.48],
  ['Subaru', 'Crosstrek', 4.48],
  ['Subaru', 'Forester', 4.64],
  ['Subaru', 'Outback', 4.87],
  ['Subaru', 'Ascent', 5.0],
  ['Chevrolet', 'Bolt', 4.14],
  ['Chevrolet', 'Malibu', 4.93],
  ['Chevrolet', 'Equinox', 4.65],
  ['Chevrolet', 'Tahoe', 5.35],
  ['Chevrolet', 'Suburban', 5.73],
  ['Chevrolet', 'Silverado', 5.89],
  ['Ford', 'Escape', 4.59],
  ['Ford', 'Mustang', 4.79],
  ['Ford', 'Bronco Sport', 4.39],
  ['Ford', 'Bronco', 4.81],
  ['Ford', 'Explorer', 5.05],
  ['Ford', 'Expedition', 5.33],
  ['Ford', 'Transit', 5.59],
  ['Ford', 'F-150', 5.89],
  ['Jeep', 'Renegade', 4.24],
  ['Jeep', 'Compass', 4.4],
  ['Jeep', 'Wrangler', 4.79],
  ['Jeep', 'Cherokee', 4.65],
  ['Jeep', 'Grand Cherokee', 4.91],
  ['Ram', '1500', 5.92],
  ['GMC', 'Sierra', 5.89],
  ['GMC', 'Yukon', 5.33],
  ['Chrysler', 'Pacifica', 5.19],
  ['Dodge', 'Charger', 5.04],
  ['Dodge', 'Durango', 5.1],
  ['Tesla', 'Model 3', 4.69],
  ['Tesla', 'Model Y', 4.75],
  ['Tesla', 'Model S', 5.02],
  ['Tesla', 'Model X', 5.06],
  ['Tesla', 'Cybertruck', 5.68],
  ['Rivian', 'R1T', 5.51],
  ['Rivian', 'R1S', 5.1],
  ['BMW', '3 Series', 4.71],
  ['BMW', 'X3', 4.72],
  ['BMW', 'X5', 4.92],
  ['Audi', 'A4', 4.76],
  ['Audi', 'Q5', 4.68],
  ['Mercedes-Benz', 'C-Class', 4.75],
  ['Mercedes-Benz', 'GLC', 4.72],
  ['Mercedes-Benz', 'Sprinter', 5.93],
  ['Lexus', 'RX', 4.89],
  ['Volvo', 'XC60', 4.71],
  ['Volvo', 'XC90', 4.95],
];

const MAKE_ALIASES = {
  chevy: 'chevrolet',
  vw: 'volkswagen',
  mercedes: 'mercedesbenz',
  benz: 'mercedesbenz',
  merc: 'mercedesbenz',
  toyata: 'toyota',
  hyundia: 'hyundai',
};

// "F-150", "f150" and "F 150" all normalize to the same key.
function norm(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normMake(make) {
  const key = norm(make);
  return MAKE_ALIASES[key] || key;
}

const byMake = new Map(); // normalized make -> [{ make, model, modelKey, lengthM }]
for (const [make, model, lengthM] of ROWS) {
  const makeKey = normMake(make);
  if (!byMake.has(makeKey)) byMake.set(makeKey, []);
  byMake.get(makeKey).push({ make, model, modelKey: norm(model), lengthM });
}

function classifyLength(lengthM) {
  for (const cls of SIZE_CLASSES) {
    if (cls.maxLengthM === null || lengthM <= cls.maxLengthM) return cls.id;
  }
  return SIZE_CLASSES[SIZE_CLASSES.length - 1].id;
}

function sizeClass(id) {
  return SIZE_CLASSES.find((c) => c.id === id) || null;
}

// Returns { make, model, lengthM, sizeClass } with canonical spelling, or null.
// Trim suffixes are tolerated: "Civic Si" and "F-150 Lariat" still match.
function lookupVehicle(make, model) {
  const candidates = byMake.get(normMake(make));
  const modelKey = norm(model);
  if (!candidates || !modelKey) return null;
  let best = candidates.find((c) => c.modelKey === modelKey);
  if (!best) {
    best = candidates
      .filter((c) => modelKey.startsWith(c.modelKey))
      .sort((a, b) => b.modelKey.length - a.modelKey.length)[0];
  }
  if (!best) return null;
  return {
    make: best.make,
    model: best.model,
    lengthM: best.lengthM,
    sizeClass: classifyLength(best.lengthM),
  };
}

function fail(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

function clean(text, max) {
  return String(text || '').trim().replace(/\s+/g, ' ').slice(0, max);
}

// Turns what the user typed into a stored vehicle. A catalog match wins
// (it's more precise than a class); otherwise the user's size class is used.
function resolveVehicle(input) {
  const make = clean(input && input.make, 30);
  const model = clean(input && input.model, 40);
  const color = clean(input && input.color, 20);
  if (!make || !model) throw fail(400, 'vehicle make and model are required');

  const match = lookupVehicle(make, model);
  let resolved;
  if (match) {
    resolved = { make: match.make, model: match.model, lengthM: match.lengthM, sizeClass: match.sizeClass, source: 'catalog' };
  } else {
    const cls = sizeClass(input && input.sizeClass);
    if (!cls) {
      throw fail(400, "we don't have dimensions for that vehicle yet — pick the closest size class", 'UNKNOWN_VEHICLE');
    }
    resolved = { make, model, lengthM: cls.typicalLengthM, sizeClass: cls.id, source: 'class' };
  }
  resolved.color = color;
  resolved.label = [color, resolved.make, resolved.model].filter(Boolean).join(' ');
  return resolved;
}

// Would a vehicle of arrivingLengthM fit the spot a departingLengthM vehicle
// is leaving? extraM is how much longer the arriving vehicle is (<= 0 means
// it is the same length or shorter).
function fitFor(departingLengthM, arrivingLengthM) {
  const extraM = Math.round((arrivingLengthM - departingLengthM) * 100) / 100;
  let fit;
  if (extraM <= 0) fit = 'fits';
  else if (extraM <= SPOT_MARGIN_M) fit = 'tight';
  else fit = 'too-big';
  return { fit, extraM };
}

function listVehicles() {
  return ROWS.map(([make, model, lengthM]) => ({ make, model, lengthM, sizeClass: classifyLength(lengthM) }));
}

module.exports = {
  SPOT_MARGIN_M,
  SIZE_CLASSES,
  classifyLength,
  lookupVehicle,
  resolveVehicle,
  fitFor,
  listVehicles,
};
