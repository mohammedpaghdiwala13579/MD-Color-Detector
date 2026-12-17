import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiquidSimulation, stepLiquidSimulation } from './liquidPhysics';

test('createLiquidSimulation initializes 128 smooth columns above top edge', () => {
  const sim = createLiquidSimulation(3, 128);
  assert.equal(sim.columns, 128);
  assert.equal(sim.curvature.length, 128);
  assert.equal(sim.complete, false);
  assert.ok(sim.y.every((val) => Number.isFinite(val) && val <= 0.05));
});

test('stepLiquidSimulation advances smoothly, pinches droplets, and completes full coverage', () => {
  let sim = createLiquidSimulation(7, 128);
  const initialAvgY = sim.y.reduce((a, b) => a + b, 0) / sim.columns;

  let sawDroplets = false;
  for (let i = 0; i < 24; i++) {
    sim = stepLiquidSimulation(sim, 16.67);
    if (sim.droplets.length > 0) sawDroplets = true;
  }

  const midAvgY = sim.y.reduce((a, b) => a + b, 0) / sim.columns;
  assert.ok(midAvgY > initialAvgY + 0.2, 'fluid should pour downward');
  assert.ok(sim.y.every((val) => Number.isFinite(val)));
  assert.ok(sim.curvature.every((val) => Number.isFinite(val)));
  assert.equal(sawDroplets, true, 'should dynamically pinch off leading droplets');

  for (let i = 0; i < 100 && !sim.complete; i++) {
    sim = stepLiquidSimulation(sim, 16.67);
  }
  assert.equal(sim.complete, true);
  assert.ok(Math.min(...sim.y) >= 1.0);
});
