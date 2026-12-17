export interface LiquidDroplet {
  x: number; // normalized 0..1
  y: number; // normalized 0..1.2
  vy: number;
  radius: number; // px at 1080p scale
}

export interface LiquidSimulation {
  columns: number;
  y: number[]; // normalized vertical position (0 = top, 1 = bottom)
  v: number[]; // normalized vertical velocity per second
  droplets: LiquidDroplet[];
  elapsedMs: number;
  complete: boolean;
}

/**
 * Deterministic PRNG so fluid tendrils feel organic yet reproducible in tests.
 */
function seededNoise(seed: number, index: number): number {
  const x = Math.sin(seed * 127.1 + index * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/**
 * Creates a coupled multi-column viscous fluid curtain initialized just above
 * the top edge of the viewport, seeded with Rayleigh-Taylor drip lobes.
 */
export function createLiquidSimulation(seed = 1, columns = 64): LiquidSimulation {
  const y = new Array<number>(columns).fill(0);
  const v = new Array<number>(columns).fill(0);

  // Choose 3–4 primary gravity drip lobe centers across the width
  const lobes = [
    { center: 0.16 + seededNoise(seed, 1) * 0.12, width: 0.09, strength: 1.0 },
    { center: 0.44 + seededNoise(seed, 2) * 0.14, width: 0.11, strength: 1.25 },
    { center: 0.74 + seededNoise(seed, 3) * 0.14, width: 0.1, strength: 0.95 },
  ];

  for (let i = 0; i < columns; i++) {
    const u = i / Math.max(1, columns - 1);
    let lobeBoost = 0;
    for (const lobe of lobes) {
      const d = (u - lobe.center) / lobe.width;
      lobeBoost += Math.exp(-d * d) * lobe.strength;
    }
    const microRipple = (seededNoise(seed, i + 10) - 0.5) * 0.08;
    y[i] = -0.06 + lobeBoost * 0.035 + microRipple * 0.3;
    v[i] = 0.42 + lobeBoost * 0.52 + Math.max(0, microRipple);
  }

  // Spawn small leading droplets beneath the fastest tendrils
  const droplets: LiquidDroplet[] = lobes.map((lobe, idx) => ({
    x: lobe.center + (seededNoise(seed, idx + 90) - 0.5) * 0.03,
    y: -0.02 + idx * 0.01,
    vy: 1.15 + lobe.strength * 0.45,
    radius: 4 + seededNoise(seed, idx + 120) * 4.5,
  }));

  return {
    columns,
    y,
    v,
    droplets,
    elapsedMs: 0,
    complete: false,
  };
}

/**
 * Advances the viscous fluid curtain by dtMs milliseconds using gravity,
 * neighbor surface-tension coupling, and viscous damping.
 */
export function stepLiquidSimulation(
  sim: LiquidSimulation,
  dtMs: number
): LiquidSimulation {
  if (sim.complete) return sim;

  const dt = Math.min(0.05, Math.max(0.001, dtMs / 1000));
  const n = sim.columns;
  const nextY = new Array<number>(n);
  const nextV = new Array<number>(n);

  const gravity = 2.65;
  const tension = 28.0; // neighbor surface tension coupling
  const damping = 1.85; // viscosity drag

  let minY = Infinity;

  for (let i = 0; i < n; i++) {
    const left = i > 0 ? sim.y[i - 1] : sim.y[i];
    const right = i < n - 1 ? sim.y[i + 1] : sim.y[i];
    const laplacian = left + right - 2 * sim.y[i];

    // Accelerate slower troughs slightly after mid-pour so all columns finish cleanly
    const catchupBoost = sim.elapsedMs > 420 && sim.y[i] < 0.85 ? 1.4 : 0;

    const accel = gravity + catchupBoost + tension * laplacian - damping * sim.v[i];
    const vNew = Math.max(0.25, sim.v[i] + accel * dt);
    const yNew = sim.y[i] + vNew * dt;

    nextV[i] = vNew;
    nextY[i] = yNew;
    if (yNew < minY) minY = yNew;
  }

  const nextDroplets = sim.droplets
    .map((d) => ({
      ...d,
      vy: d.vy + gravity * 1.15 * dt,
      y: d.y + d.vy * dt,
    }))
    .filter((d) => d.y <= 1.18);

  const nextElapsed = sim.elapsedMs + dtMs;
  const complete = minY >= 1.08 || nextElapsed >= 1500;

  return {
    columns: n,
    y: nextY,
    v: nextV,
    droplets: nextDroplets,
    elapsedMs: nextElapsed,
    complete,
  };
}
