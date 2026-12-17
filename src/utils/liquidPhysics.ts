export interface LiquidDroplet {
  x: number; // normalized 0..1
  y: number; // normalized 0..1.2
  vy: number;
  radius: number;
  stretch: number; // vertical elongation factor from velocity
}

export interface LiquidSimulation {
  columns: number;
  y: number[]; // normalized vertical position (0 = top, 1 = bottom)
  v: number[]; // normalized vertical velocity per second
  curvature: number[]; // local second derivative for specular shading
  droplets: LiquidDroplet[];
  pinchedLobes: boolean[];
  elapsedMs: number;
  complete: boolean;
}

function seededNoise(seed: number, index: number): number {
  const x = Math.sin(seed * 127.1 + index * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/**
 * Initializes a high-resolution 128-column viscous fluid heightfield above the
 * top edge of the viewport with organic multi-scale Rayleigh-Taylor instability modes.
 */
export function createLiquidSimulation(seed = 1, columns = 128): LiquidSimulation {
  const y = new Array<number>(columns).fill(0);
  const v = new Array<number>(columns).fill(0);
  const curvature = new Array<number>(columns).fill(0);

  // 4 asymmetric primary drip lobes + fine secondary harmonics
  const lobes = [
    { center: 0.14 + seededNoise(seed, 1) * 0.1, width: 0.075, strength: 0.92 },
    { center: 0.37 + seededNoise(seed, 2) * 0.1, width: 0.095, strength: 1.24 },
    { center: 0.63 + seededNoise(seed, 3) * 0.1, width: 0.085, strength: 1.08 },
    { center: 0.85 + seededNoise(seed, 4) * 0.08, width: 0.07, strength: 0.88 },
  ];

  for (let i = 0; i < columns; i++) {
    const u = i / Math.max(1, columns - 1);
    let lobeBoost = 0;
    for (const lobe of lobes) {
      const d = (u - lobe.center) / lobe.width;
      lobeBoost += Math.exp(-d * d) * lobe.strength;
    }

    // Smooth harmonic perturbation instead of harsh white noise for crisp curves
    const harmonic =
      Math.sin(u * Math.PI * 5 + seed * 1.3) * 0.012 +
      Math.cos(u * Math.PI * 11 - seed * 0.9) * 0.006;

    y[i] = -0.045 + lobeBoost * 0.028 + harmonic;
    v[i] = 0.38 + lobeBoost * 0.46 + Math.max(0, harmonic * 6);
  }

  // Compute initial curvature
  for (let i = 0; i < columns; i++) {
    const left = i > 0 ? y[i - 1] : y[i];
    const right = i < columns - 1 ? y[i + 1] : y[i];
    curvature[i] = left + right - 2 * y[i];
  }

  return {
    columns,
    y,
    v,
    curvature,
    droplets: [],
    pinchedLobes: lobes.map(() => false),
    elapsedMs: 0,
    complete: false,
  };
}

/**
 * Sub-stepped viscous fluid solver with neighbor surface-tension coupling,
 * biharmonic smoothing, dynamic pinch-off droplets, and capillary bottom catch-up.
 */
export function stepLiquidSimulation(
  sim: LiquidSimulation,
  dtMs: number
): LiquidSimulation {
  if (sim.complete) return sim;

  const clampedDtMs = Math.min(48, Math.max(1, dtMs));
  const subSteps = 2;
  const dt = clampedDtMs / 1000 / subSteps;
  const n = sim.columns;

  let curY = [...sim.y];
  let curV = [...sim.v];
  const nextCurvature = new Array<number>(n).fill(0);

  const gravity = 2.55;
  const tension = 52.0; // smooth surface-tension coupling at 128-column density
  const damping = 1.95;

  for (let step = 0; step < subSteps; step++) {
    const nextY = new Array<number>(n);
    const nextV = new Array<number>(n);

    for (let i = 0; i < n; i++) {
      const ym1 = i > 0 ? curY[i - 1] : curY[i];
      const yp1 = i < n - 1 ? curY[i + 1] : curY[i];
      const ym2 = i > 1 ? curY[i - 2] : ym1;
      const yp2 = i < n - 2 ? curY[i + 2] : yp1;

      const laplacian = ym1 + yp1 - 2 * curY[i];
      // Subtle 4th-order smoothing suppresses jagged high-frequency ripples
      const biharmonic = ym2 - 4 * ym1 + 6 * curY[i] - 4 * yp1 + yp2;

      const simElapsed = sim.elapsedMs + (step + 1) * dt * 1000;
      const catchupBoost = simElapsed > 380 && curY[i] < 0.92 ? 1.55 : 0;

      const accel =
        gravity +
        catchupBoost +
        tension * laplacian -
        3.2 * biharmonic -
        damping * curV[i];

      const vNew = Math.max(0.22, curV[i] + accel * dt);
      const yNew = curY[i] + vNew * dt;

      nextV[i] = vNew;
      nextY[i] = yNew;
    }

    curY = nextY;
    curV = nextV;
  }

  let minY = Infinity;
  for (let i = 0; i < n; i++) {
    if (curY[i] < minY) minY = curY[i];
    const left = i > 0 ? curY[i - 1] : curY[i];
    const right = i < n - 1 ? curY[i + 1] : curY[i];
    nextCurvature[i] = left + right - 2 * curY[i];
  }

  // Dynamic droplet pinch-off from fastest local drip peaks between 8% and 65% of drop
  const nextDroplets: LiquidDroplet[] = sim.droplets
    .map((d) => {
      const nextVy = d.vy + gravity * 1.25 * (clampedDtMs / 1000);
      return {
        ...d,
        vy: nextVy,
        y: d.y + nextVy * (clampedDtMs / 1000),
        stretch: Math.min(1.85, 1.15 + nextVy * 0.28),
      };
    })
    .filter((d) => d.y <= 1.16);

  const nextElapsed = sim.elapsedMs + clampedDtMs;
  const nextPinched = [...sim.pinchedLobes];

  if (nextElapsed > 95 && nextDroplets.length < 5) {
    // Find prominent local maxima (fingertips reaching downward)
    for (let i = 4; i < n - 4; i++) {
      if (
        curY[i] > 0.08 &&
        curY[i] < 0.62 &&
        curY[i] >= curY[i - 1] &&
        curY[i] >= curY[i + 1] &&
        nextCurvature[i] < -0.0008
      ) {
        const u = i / (n - 1);
        const tooClose = nextDroplets.some((d) => Math.abs(d.x - u) < 0.14);
        if (!tooClose) {
          nextDroplets.push({
            x: u,
            y: curY[i] + 0.024,
            vy: curV[i] * 1.38,
            radius: 3.8 + (i % 3) * 1.4,
            stretch: 1.35,
          });
        }
      }
    }
  }

  const complete = minY >= 1.07 || nextElapsed >= 1500;

  return {
    columns: n,
    y: curY,
    v: curV,
    curvature: nextCurvature,
    droplets: nextDroplets,
    pinchedLobes: nextPinched,
    elapsedMs: nextElapsed,
    complete,
  };
}
