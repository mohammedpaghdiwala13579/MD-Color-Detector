import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiquidSimulation, stepLiquidSimulation } from './liquidPhysics';

test('createLiquidSimulation initializes above the top edge with valid droplets', () => {
  const sim = createLiquidSimulation(3, 64);
  assert.equal(sim.columns, 64);
  assert.equal(sim.complete, false);
  assert.ok(sim.y.every((val) => Number.isFinite(val) && val <= 0.05));
  assert.ok(sim.droplets.length >= 3);
});

test('stepLiquidSimulation pours downward smoothly from top to bottom until complete', () => {
  let sim = createLiquidSimulation(7, 64);
  const initialAvgY = sim.y.reduce((a, b) => a + b, 0) / sim.columns;

  // Step ~300ms into the pour
  for (let i = 0; i < 18; i++) {
    sim = stepLiquidSimulation(sim, 16.67);
  }
  const midAvgY = sim.y.reduce((a, b) => a + b, 0) / sim.columns;
  assert.ok(midAvgY > initialAvgY + 0.15, 'fluid should move downward');
  assert.ok(sim.y.every((val) => Number.isFinite(val)));

  // Step until completion
  for (let i = 0; i < 90 && !sim.complete; i++) {
    sim = stepLiquidSimulation(sim, 16.67);
  }
  assert.equal(sim.complete, true);
  assert.ok(Math.min(...sim.y) >= 1.0);
});
