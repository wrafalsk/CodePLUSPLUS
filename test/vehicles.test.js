'use strict';

const test = require('node:test');
const assert = require('node:assert');
const vehicles = require('../server/vehicles');

test('lookup tolerates spelling, punctuation, aliases and trim suffixes', () => {
  assert.strictEqual(vehicles.lookupVehicle('Honda', 'Civic').lengthM, 4.67);
  assert.strictEqual(vehicles.lookupVehicle('  honda ', 'CIVIC').model, 'Civic');
  assert.strictEqual(vehicles.lookupVehicle('ford', 'f150').model, 'F-150');
  assert.strictEqual(vehicles.lookupVehicle('Ford', 'F 150 Lariat').model, 'F-150');
  assert.strictEqual(vehicles.lookupVehicle('Chevy', 'Bolt').make, 'Chevrolet');
  assert.strictEqual(vehicles.lookupVehicle('VW', 'Golf GTI').make, 'Volkswagen');
  assert.strictEqual(vehicles.lookupVehicle('Tesla', 'Model 3 Performance').model, 'Model 3');
});

test('the longest matching model wins, so similar names stay distinct', () => {
  assert.strictEqual(vehicles.lookupVehicle('Ford', 'Bronco Sport').model, 'Bronco Sport');
  assert.strictEqual(vehicles.lookupVehicle('Ford', 'Bronco').model, 'Bronco');
  assert.strictEqual(vehicles.lookupVehicle('Jeep', 'Grand Cherokee').model, 'Grand Cherokee');
  assert.strictEqual(vehicles.lookupVehicle('Jeep', 'Cherokee').model, 'Cherokee');
});

test('unknown vehicles return null rather than a guess', () => {
  assert.strictEqual(vehicles.lookupVehicle('DeLorean', 'DMC-12'), null);
  assert.strictEqual(vehicles.lookupVehicle('Honda', ''), null);
  assert.strictEqual(vehicles.lookupVehicle('', 'Civic'), null);
});

test('length classification follows the size-class boundaries', () => {
  assert.strictEqual(vehicles.classifyLength(4.1), 'compact');
  assert.strictEqual(vehicles.classifyLength(4.4), 'compact');
  assert.strictEqual(vehicles.classifyLength(4.41), 'midsize');
  assert.strictEqual(vehicles.classifyLength(4.85), 'midsize');
  assert.strictEqual(vehicles.classifyLength(5.0), 'fullsize');
  assert.strictEqual(vehicles.classifyLength(5.31), 'oversize');
  assert.strictEqual(vehicles.classifyLength(7), 'oversize');
});

test('every catalog entry classifies and looks itself up', () => {
  const ids = new Set(vehicles.SIZE_CLASSES.map((c) => c.id));
  for (const v of vehicles.listVehicles()) {
    assert.ok(ids.has(v.sizeClass), `${v.make} ${v.model} has a size class`);
    assert.ok(v.lengthM > 2 && v.lengthM < 7, `${v.make} ${v.model} has a plausible length`);
    assert.strictEqual(vehicles.lookupVehicle(v.make, v.model).lengthM, v.lengthM);
  }
});

test('resolveVehicle prefers the catalog and falls back to a size class', () => {
  const known = vehicles.resolveVehicle({ make: 'honda', model: 'fit', color: 'Blue', sizeClass: 'oversize' });
  assert.strictEqual(known.source, 'catalog');
  assert.strictEqual(known.sizeClass, 'compact', 'catalog beats a mismatched class pick');
  assert.strictEqual(known.label, 'Blue Honda Fit');

  const unknown = vehicles.resolveVehicle({ make: 'DeLorean', model: 'DMC-12', sizeClass: 'compact' });
  assert.strictEqual(unknown.source, 'class');
  assert.strictEqual(unknown.lengthM, 4.1);
  assert.strictEqual(unknown.label, 'DeLorean DMC-12');

  assert.throws(
    () => vehicles.resolveVehicle({ make: 'DeLorean', model: 'DMC-12' }),
    (err) => err.status === 400 && err.code === 'UNKNOWN_VEHICLE'
  );
  assert.throws(() => vehicles.resolveVehicle({ make: 'Honda' }), /make and model are required/);
});

test('fit: same length or shorter fits, slightly longer is tight, longer is too big', () => {
  const fit = vehicles.lookupVehicle('Honda', 'Fit').lengthM; // 4.10
  const mini = vehicles.lookupVehicle('Mini', 'Cooper').lengthM; // 3.86
  const golf = vehicles.lookupVehicle('Volkswagen', 'Golf').lengthM; // 4.28
  const f150 = vehicles.lookupVehicle('Ford', 'F-150').lengthM; // 5.89

  assert.strictEqual(vehicles.fitFor(fit, mini).fit, 'fits', 'a Mini fits where a Fit was');
  assert.strictEqual(vehicles.fitFor(fit, fit).fit, 'fits', 'the same car fits');
  assert.deepStrictEqual(vehicles.fitFor(fit, golf), { fit: 'tight', extraM: 0.18 });
  assert.strictEqual(vehicles.fitFor(fit, f150).fit, 'too-big', 'an F-150 does not fit where a Fit was');
  assert.strictEqual(vehicles.fitFor(f150, fit).fit, 'fits', 'but a Fit fits where an F-150 was');

  // The boundary is inclusive: exactly the margin longer is still "tight".
  assert.strictEqual(vehicles.fitFor(4, 4 + vehicles.SPOT_MARGIN_M).fit, 'tight');
  assert.strictEqual(vehicles.fitFor(4, 4 + vehicles.SPOT_MARGIN_M + 0.01).fit, 'too-big');
});
