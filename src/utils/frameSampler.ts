import { clamp, computePerceptualDistance, rgbToOklab, type RGB } from './colorConversion';

export interface CenterSampleResult {
  rgb: RGB;
  luminance: number;
  pixelCount: number;
  confidence: number;
}

export const AUTO_LOCK_FOCUS_MS = 5000;

export interface StabilizerState {
  smoothedRgb: RGB;
  lockedRgb: RGB;
  candidateSamples: RGB[];
  hasInitialReading: boolean;
  focusStartedAtMs: number | null;
}

export interface StabilizerStepOutput {
  nextState: StabilizerState;
  displayRgb: RGB;
  shouldTriggerReveal: boolean;
  shouldAutoLock: boolean;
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
  const sigmaSq = Math.max(1, Math.pow(Math.max(xEnd - xStart, yEnd - yStart) * 0.34, 2));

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

      const isSpecularGlare = luma > 247 && satRatio < 0.07;
      const isCrushedShadow = luma < 7;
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

    const chromaBoost = 1 + clamp(p.chroma * 2.4, 0, 0.8);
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

  const bandwidthSq = 0.075 * 0.075;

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
      if (distSq <= bandwidthSq * 1.6) {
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
  const finalRadiusSq = 0.068 * 0.068;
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
    candidateSamples: [],
    hasInitialReading: false,
    focusStartedAtMs: null,
  };
}

/**
 * Tracks raw camera target samples, locks onto a new object color once
 * 3 consecutive steady frames agree within perceptual OKLab tolerance,
 * and signals auto-lock once the focused item remains steady for 5 seconds.
 */
export function stepColorStabilizer(
  state: StabilizerState,
  sampleRgb: RGB,
  nowMs: number = Date.now()
): StabilizerStepOutput {
  if (!state.hasInitialReading) {
    return {
      nextState: {
        smoothedRgb: sampleRgb,
        lockedRgb: sampleRgb,
        candidateSamples: [],
        hasInitialReading: true,
        focusStartedAtMs: nowMs,
      },
      displayRgb: sampleRgb,
      shouldTriggerReveal: true,
      shouldAutoLock: false,
    };
  }

  const focusStart = state.focusStartedAtMs ?? nowMs;
  const shiftFromLocked = computePerceptualDistance(sampleRgb, state.lockedRgb);

  // Hysteresis prevents jitter while allowing sensitive detection of nuanced shades
  if (shiftFromLocked < 5.5) {
    return {
      nextState: {
        ...state,
        smoothedRgb: sampleRgb,
        candidateSamples: [],
        focusStartedAtMs: focusStart,
      },
      displayRgb: state.lockedRgb,
      shouldTriggerReveal: false,
      shouldAutoLock: nowMs - focusStart >= AUTO_LOCK_FOCUS_MS,
    };
  }

  const prevCandidates = state.candidateSamples;
  if (prevCandidates.length > 0) {
    const pCount = prevCandidates.length;
    const meanCandidate: RGB = {
      r: Math.round(prevCandidates.reduce((s, c) => s + c.r, 0) / pCount),
      g: Math.round(prevCandidates.reduce((s, c) => s + c.g, 0) / pCount),
      b: Math.round(prevCandidates.reduce((s, c) => s + c.b, 0) / pCount),
    };

    if (computePerceptualDistance(sampleRgb, meanCandidate) < 7.0) {
      const nextSamples = [...prevCandidates, sampleRgb];
      if (nextSamples.length >= 3) {
        const count = nextSamples.length;
        const avgRgb: RGB = {
          r: Math.round(nextSamples.reduce((s, c) => s + c.r, 0) / count),
          g: Math.round(nextSamples.reduce((s, c) => s + c.g, 0) / count),
          b: Math.round(nextSamples.reduce((s, c) => s + c.b, 0) / count),
        };

        return {
          nextState: {
            smoothedRgb: avgRgb,
            lockedRgb: avgRgb,
            candidateSamples: [],
            hasInitialReading: true,
            focusStartedAtMs: nowMs,
          },
          displayRgb: avgRgb,
          shouldTriggerReveal: true,
          shouldAutoLock: false,
        };
      }

      return {
        nextState: {
          ...state,
          smoothedRgb: sampleRgb,
          candidateSamples: nextSamples,
          focusStartedAtMs: focusStart,
        },
        displayRgb: state.lockedRgb,
        shouldTriggerReveal: false,
        shouldAutoLock: nowMs - focusStart >= AUTO_LOCK_FOCUS_MS,
      };
    }
  }

  return {
    nextState: {
      ...state,
      smoothedRgb: sampleRgb,
      candidateSamples: [sampleRgb],
      focusStartedAtMs: focusStart,
    },
    displayRgb: state.lockedRgb,
    shouldTriggerReveal: false,
    shouldAutoLock: nowMs - focusStart >= AUTO_LOCK_FOCUS_MS,
  };
}
