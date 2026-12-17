import { clamp, computePerceptualDistance, rgbToOklab, type RGB } from './colorConversion';

export interface CenterSampleResult {
  rgb: RGB;
  luminance: number;
  pixelCount: number;
  confidence: number;
}

export const AUTO_LOCK_FOCUS_MS = 5000;
export const REVEAL_COOLDOWN_MS = 1600;
export const INITIAL_SETTLE_FRAMES = 5;
export const SWITCH_SETTLE_FRAMES = 7;

export interface StabilizerState {
  smoothedRgb: RGB;
  lockedRgb: RGB;
  lastRawRgb: RGB | null;
  candidateSamples: RGB[];
  hasInitialReading: boolean;
  focusStartedAtMs: number | null;
  lastRevealAtMs: number | null;
}

export interface StabilizerStepOutput {
  nextState: StabilizerState;
  displayRgb: RGB;
  shouldTriggerReveal: boolean;
  shouldAutoLock: boolean;
}

/**
 * Computes exposure-resilient weighted perceptual distance (~0..100).
 * Slightly damps pure lightness drift (auto-exposure flicker) while keeping
 * chromatic hue/saturation differences crisp and sensitive.
 */
function computeFocusDistance(a: RGB, b: RGB): number {
  const labA = rgbToOklab(a);
  const labB = rgbToOklab(b);
  const dL = (labA.L - labB.L) * 0.72;
  const da = (labA.a - labB.a) * 1.18;
  const db = (labA.b - labB.b) * 1.18;
  return Math.sqrt(dL * dL + da * da + db * db) * 100;
}

/**
 * Computes an outlier-resistant trimmed mean RGB across settled candidate frames.
 */
function computeTrimmedMeanRgb(samples: RGB[]): RGB {
  if (samples.length === 0) {
    return { r: 20, g: 27, b: 40 };
  }
  if (samples.length <= 2) {
    const n = samples.length;
    return {
      r: Math.round(samples.reduce((s, c) => s + c.r, 0) / n),
      g: Math.round(samples.reduce((s, c) => s + c.g, 0) / n),
      b: Math.round(samples.reduce((s, c) => s + c.b, 0) / n),
    };
  }

  const avgR = samples.reduce((s, c) => s + c.r, 0) / samples.length;
  const avgG = samples.reduce((s, c) => s + c.g, 0) / samples.length;
  const avgB = samples.reduce((s, c) => s + c.b, 0) / samples.length;
  const roughMean: RGB = { r: avgR, g: avgG, b: avgB };

  // Drop the farthest outlier frame(s) from the cluster center
  const ranked = [...samples].sort(
    (x, y) => computePerceptualDistance(x, roughMean) - computePerceptualDistance(y, roughMean)
  );
  const trimCount = samples.length >= 6 ? samples.length - 2 : samples.length - 1;
  const kept = ranked.slice(0, trimCount);

  return {
    r: Math.round(kept.reduce((s, c) => s + c.r, 0) / kept.length),
    g: Math.round(kept.reduce((s, c) => s + c.g, 0) / kept.length),
    b: Math.round(kept.reduce((s, c) => s + c.b, 0) / kept.length),
  };
}

/**
 * Advanced multi-stage OKLab Mean-Shift color extractor for targeted camera capture:
 *  1. Tight central focus aperture (center 20% x 20%) with sharp Gaussian radial kernel.
 *  2. Specular blowout & crushed-shadow gating (preserving true white/black objects).
 *  3. Fine 3D OKLab histogram peak seeding followed by 3 iterations of continuous
 *     Mean-Shift mode convergence so bin boundaries never skew subtle shades.
 */
export function extractDominantCenterColor(
  rgbaData: Uint8ClampedArray,
  width: number,
  height: number
): CenterSampleResult {
  if (width <= 0 || height <= 0 || rgbaData.length < width * height * 4) {
    return {
      rgb: { r: 20, g: 27, b: 40 },
      luminance: 0.1,
      pixelCount: 0,
      confidence: 0,
    };
  }

  // Tight central target aperture (center 20% x 20%)
  const xStart = Math.max(0, Math.floor(width * 0.4));
  const xEnd = Math.min(width, Math.ceil(width * 0.6));
  const yStart = Math.max(0, Math.floor(height * 0.4));
  const yEnd = Math.min(height, Math.ceil(height * 0.6));

  const cx = (xStart + xEnd) / 2;
  const cy = (yStart + yEnd) / 2;
  const sigmaSq = Math.max(1, Math.pow(Math.max(xEnd - xStart, yEnd - yStart) * 0.3, 2));

  interface SamplePixel {
    r: number;
    g: number;
    b: number;
    L: number;
    a: number;
    okb: number;
    luma: number;
    chroma: number;
    weight: number;
  }

  const allSamples: SamplePixel[] = [];
  const filteredSamples: SamplePixel[] = [];

  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const idx = (y * width + x) * 4;
      const alpha = rgbaData[idx + 3];
      if (alpha < 16) continue;

      const r = rgbaData[idx];
      const g = rgbaData[idx + 1];
      const b = rgbaData[idx + 2];

      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const satRatio = maxC > 0 ? (maxC - minC) / maxC : 0;

      const dx = x - cx;
      const dy = y - cy;
      const radialWeight = Math.exp(-(dx * dx + dy * dy) / (2 * sigmaSq));

      const lab = rgbToOklab({ r, g, b });
      const chroma = Math.hypot(lab.a, lab.b);

      const pixel: SamplePixel = {
        r,
        g,
        b,
        L: lab.L,
        a: lab.a,
        okb: lab.b,
        luma,
        chroma,
        weight: radialWeight,
      };

      allSamples.push(pixel);

      const isSpecularGlare = luma > 246 && satRatio < 0.08;
      const isCrushedShadow = luma < 8;
      if (!isSpecularGlare && !isCrushedShadow) {
        filteredSamples.push(pixel);
      }
    }
  }

  const activeSamples =
    filteredSamples.length >= Math.max(6, allSamples.length * 0.22)
      ? filteredSamples
      : allSamples;

  if (activeSamples.length === 0) {
    return {
      rgb: { r: 20, g: 27, b: 40 },
      luminance: 0.1,
      pixelCount: 0,
      confidence: 0,
    };
  }

  // Stage 1: Fine 3D OKLab histogram peak seeding (14 x 18 x 18 grid)
  const bins = new Map<
    string,
    {
      score: number;
      weightSum: number;
      L: number;
      a: number;
      b: number;
    }
  >();

  for (const p of activeSamples) {
    const lBin = clamp(Math.floor(p.L * 14), 0, 13);
    const aBin = clamp(Math.floor(((p.a + 0.36) / 0.72) * 18), 0, 17);
    const bBin = clamp(Math.floor(((p.okb + 0.36) / 0.72) * 18), 0, 17);
    const key = `${lBin}:${aBin}:${bBin}`;

    // Gentle chromaticity preference so centered neutrals stay accurate
    const chromaBoost = 1 + clamp(p.chroma * 0.65, 0, 0.22);
    const score = p.weight * chromaBoost;

    let entry = bins.get(key);
    if (!entry) {
      entry = { score: 0, weightSum: 0, L: 0, a: 0, b: 0 };
      bins.set(key, entry);
    }
    entry.score += score;
    entry.weightSum += p.weight;
    entry.L += p.L * p.weight;
    entry.a += p.a * p.weight;
    entry.b += p.okb * p.weight;
  }

  let peakBin: {
    score: number;
    weightSum: number;
    L: number;
    a: number;
    b: number;
  } | null = null;

  for (const entry of bins.values()) {
    if (!peakBin || entry.score > peakBin.score) {
      peakBin = entry;
    }
  }

  if (!peakBin || peakBin.weightSum <= 0) {
    return {
      rgb: { r: 20, g: 27, b: 40 },
      luminance: 0.1,
      pixelCount: 0,
      confidence: 0,
    };
  }

  // Stage 2: 3 iterations of continuous Gaussian Mean-Shift mode convergence in OKLab
  let modeL = peakBin.L / peakBin.weightSum;
  let modeA = peakBin.a / peakBin.weightSum;
  let modeB = peakBin.b / peakBin.weightSum;

  const bandwidthSq = 0.068 * 0.068;

  for (let iter = 0; iter < 3; iter++) {
    let shiftW = 0;
    let sumL = 0;
    let sumA = 0;
    let sumB = 0;

    for (const p of activeSamples) {
      const dL = p.L - modeL;
      const da = p.a - modeA;
      const db = p.okb - modeB;
      const distSq = dL * dL + da * da + db * db;
      if (distSq <= bandwidthSq * 1.5) {
        const kernelW = p.weight * Math.exp(-distSq / (2 * bandwidthSq));
        shiftW += kernelW;
        sumL += p.L * kernelW;
        sumA += p.a * kernelW;
        sumB += p.okb * kernelW;
      }
    }

    if (shiftW > 0) {
      modeL = sumL / shiftW;
      modeA = sumA / shiftW;
      modeB = sumB / shiftW;
    }
  }

  // Stage 3: Final precision RGB centroid within tight converged OKLab mode radius
  const finalRadiusSq = 0.056 * 0.056;
  let wTotal = 0;
  let rTotal = 0;
  let gTotal = 0;
  let bTotal = 0;
  let lumaTotal = 0;
  let inliers = 0;

  for (const p of activeSamples) {
    const dL = p.L - modeL;
    const da = p.a - modeA;
    const db = p.okb - modeB;
    const distSq = dL * dL + da * da + db * db;
    if (distSq <= finalRadiusSq) {
      const w = p.weight * Math.exp(-distSq / (2 * finalRadiusSq));
      wTotal += w;
      rTotal += p.r * w;
      gTotal += p.g * w;
      bTotal += p.b * w;
      lumaTotal += p.luma * w;
      inliers++;
    }
  }

  if (wTotal <= 0) {
    return {
      rgb: { r: 20, g: 27, b: 40 },
      luminance: 0.1,
      pixelCount: 0,
      confidence: 0,
    };
  }

  return {
    rgb: {
      r: Math.round(rTotal / wTotal),
      g: Math.round(gTotal / wTotal),
      b: Math.round(bTotal / wTotal),
    },
    luminance: lumaTotal / wTotal / 255,
    pixelCount: inliers,
    confidence: clamp(inliers / activeSamples.length, 0, 1),
  };
}

export function createInitialStabilizerState(): StabilizerState {
  return {
    smoothedRgb: { r: 20, g: 27, b: 40 },
    lockedRgb: { r: 20, g: 27, b: 40 },
    lastRawRgb: null,
    candidateSamples: [],
    hasInitialReading: false,
    focusStartedAtMs: null,
    lastRevealAtMs: null,
  };
}

/**
 * Tracks raw camera target samples with strict motion rejection and cooldowns:
 *  - Rejects transitional/moving frames so rapid colors never flash on screen.
 *  - Requires multi-frame steady agreement before revealing both the initial
 *    reading (5 steady frames) and any subsequent object switch (7 steady frames
 *    plus a 1.6s minimum cooldown).
 *  - Computes an outlier-trimmed mean RGB for accurate, rock-solid detection.
 *  - Signals auto-lock once the focused item remains steady for > 5 seconds.
 */
export function stepColorStabilizer(
  state: StabilizerState,
  sampleRgb: RGB,
  nowMs: number = Date.now()
): StabilizerStepOutput {
  const frameToFrameDelta =
    state.lastRawRgb === null ? 0 : computePerceptualDistance(sampleRgb, state.lastRawRgb);

  // Reject unstable / mid-motion transitions before buffering candidate consensus
  if (frameToFrameDelta > 6.2) {
    return {
      nextState: {
        ...state,
        smoothedRgb: sampleRgb,
        lastRawRgb: sampleRgb,
        candidateSamples: [],
      },
      displayRgb: state.lockedRgb,
      shouldTriggerReveal: false,
      shouldAutoLock:
        state.hasInitialReading &&
        state.focusStartedAtMs !== null &&
        nowMs - state.focusStartedAtMs >= AUTO_LOCK_FOCUS_MS,
    };
  }

  // Initial acquisition: settle for INITIAL_SETTLE_FRAMES before locking the first color
  if (!state.hasInitialReading) {
    const prev = state.candidateSamples;
    let nextCandidates: RGB[] = [sampleRgb];

    if (prev.length > 0) {
      const meanPrev = computeTrimmedMeanRgb(prev);
      if (computePerceptualDistance(sampleRgb, meanPrev) < 6.0) {
        nextCandidates = [...prev, sampleRgb];
      }
    }

    if (nextCandidates.length >= INITIAL_SETTLE_FRAMES) {
      const settledRgb = computeTrimmedMeanRgb(nextCandidates);
      return {
        nextState: {
          smoothedRgb: settledRgb,
          lockedRgb: settledRgb,
          lastRawRgb: sampleRgb,
          candidateSamples: [],
          hasInitialReading: true,
          focusStartedAtMs: nowMs,
          lastRevealAtMs: nowMs,
        },
        displayRgb: settledRgb,
        shouldTriggerReveal: true,
        shouldAutoLock: false,
      };
    }

    return {
      nextState: {
        ...state,
        smoothedRgb: sampleRgb,
        lastRawRgb: sampleRgb,
        candidateSamples: nextCandidates,
      },
      displayRgb: state.lockedRgb,
      shouldTriggerReveal: false,
      shouldAutoLock: false,
    };
  }

  const focusStart = state.focusStartedAtMs ?? nowMs;
  const shouldAutoLock = nowMs - focusStart >= AUTO_LOCK_FOCUS_MS;
  const shiftFromLocked = computeFocusDistance(sampleRgb, state.lockedRgb);

  // Hysteresis + exposure-drift immunity keeps the current focused item rock-solid
  if (shiftFromLocked < 10.5) {
    return {
      nextState: {
        ...state,
        smoothedRgb: sampleRgb,
        lastRawRgb: sampleRgb,
        candidateSamples: [],
        focusStartedAtMs: focusStart,
      },
      displayRgb: state.lockedRgb,
      shouldTriggerReveal: false,
      shouldAutoLock,
    };
  }

  // Enforce cooldown between liquid pours so rapid color changes cannot occur
  const lastReveal = state.lastRevealAtMs ?? 0;
  if (nowMs - lastReveal < REVEAL_COOLDOWN_MS) {
    return {
      nextState: {
        ...state,
        smoothedRgb: sampleRgb,
        lastRawRgb: sampleRgb,
        candidateSamples: [],
        focusStartedAtMs: focusStart,
      },
      displayRgb: state.lockedRgb,
      shouldTriggerReveal: false,
      shouldAutoLock,
    };
  }

  const prevCandidates = state.candidateSamples;
  if (prevCandidates.length > 0) {
    const meanCandidate = computeTrimmedMeanRgb(prevCandidates);
    if (computePerceptualDistance(sampleRgb, meanCandidate) < 5.8) {
      const nextSamples = [...prevCandidates, sampleRgb];
      if (nextSamples.length >= SWITCH_SETTLE_FRAMES) {
        const settledRgb = computeTrimmedMeanRgb(nextSamples);
        // Double-check trimmed mean is genuinely distinct from the currently locked color
        if (computeFocusDistance(settledRgb, state.lockedRgb) < 10.0) {
          return {
            nextState: {
              ...state,
              smoothedRgb: settledRgb,
              lastRawRgb: sampleRgb,
              candidateSamples: [],
              focusStartedAtMs: focusStart,
            },
            displayRgb: state.lockedRgb,
            shouldTriggerReveal: false,
            shouldAutoLock,
          };
        }

        return {
          nextState: {
            smoothedRgb: settledRgb,
            lockedRgb: settledRgb,
            lastRawRgb: sampleRgb,
            candidateSamples: [],
            hasInitialReading: true,
            focusStartedAtMs: nowMs,
            lastRevealAtMs: nowMs,
          },
          displayRgb: settledRgb,
          shouldTriggerReveal: true,
          shouldAutoLock: false,
        };
      }

      return {
        nextState: {
          ...state,
          smoothedRgb: sampleRgb,
          lastRawRgb: sampleRgb,
          candidateSamples: nextSamples,
          focusStartedAtMs: focusStart,
        },
        displayRgb: state.lockedRgb,
        shouldTriggerReveal: false,
        shouldAutoLock,
      };
    }
  }

  return {
    nextState: {
      ...state,
      smoothedRgb: sampleRgb,
      lastRawRgb: sampleRgb,
      candidateSamples: [sampleRgb],
      focusStartedAtMs: focusStart,
    },
    displayRgb: state.lockedRgb,
    shouldTriggerReveal: false,
    shouldAutoLock,
  };
}
