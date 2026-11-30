import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recommendTanker, parseTankCapacityLitres, formatInstalledStationTank } from './tanker.js';

test('parses 7.5 KL, 10 KL, and 20 KL installed station storage tank capacities accurately', () => {
  assert.equal(parseTankCapacityLitres('7.5 KL'), 7500);
  assert.equal(parseTankCapacityLitres('10KL'), 10000);
  assert.equal(parseTankCapacityLitres('20 KL'), 20000);
  assert.equal(formatInstalledStationTank('7.5 KL'), '7.5 KL Station Tank');
  assert.equal(formatInstalledStationTank('20KL'), '20 KL Station Tank');
});

test('calculates station replenishment volume and available tank ullage for 3-day cover', () => {
  const rec = recommendTanker(2000, 1500, 3, '10 KL');
  assert.equal(rec.installedTankCapacityLtr, 10000);
  assert.equal(rec.availableUllageLtr, 8500);
  assert.equal(rec.safePesoFillLimitLtr, 7000); // 85% of 10,000 - 1,500
  assert.equal(rec.requiredVolumeLtr, 4500);
  assert.equal(rec.ullageCapped, false);
  assert.equal(rec.tankerLabel, 'Refill 4.5 KL (10 KL Tank)');
});

test('does not recommend a refill when station tank stock already covers target days', () => {
  const rec = recommendTanker(1000, 4000, 3, '7.5 KL');
  assert.equal(rec.requiredVolumeLtr, 0);
  assert.equal(rec.tankerLabel, 'No refill needed for 3-day target');
});

test('caps recommended refill volume at physical station tank ullage (7.5 KL / 10 KL / 20 KL)', () => {
  const rec75 = recommendTanker(3000, 2000, 3, '7.5 KL');
  // 3-day demand deficit is 7,000 L, but a 7.5 KL station tank with 2,000 L dip only has 5,500 L physical ullage
  assert.equal(rec75.availableUllageLtr, 5500);
  assert.equal(rec75.requiredVolumeLtr, 5500);
  assert.equal(rec75.ullageCapped, true);
  assert.equal(rec75.tankerLabel, 'Refill 5.5 KL (7.5 KL Tank)');

  const rec10 = recommendTanker(4500, 2000, 3, '10KL');
  assert.equal(rec10.requiredVolumeLtr, 8000);
  assert.equal(rec10.ullageCapped, true);
  assert.equal(rec10.tankerLabel, 'Refill 8.0 KL (10 KL Tank)');
});
