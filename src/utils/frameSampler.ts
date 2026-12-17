import { clamp, computePerceptualDistance, rgbToOklab, type RGB } from './colorConversion';

export interface CenterSampleResult {
  rgb: RGB;
  luminance: number;
  pixelCount: number;
  confidence: number;
}

export interface StabilizerState {
  smoothedRgb: RGB;
  lockedRgb: RGB;
  candidateSamples: RGB[];
  hasInitialReading: boolean;
}

export interface StabilizerStepOutput {
  nextState: StabilizerState;
  displayRgb: RGB;
  shouldTriggerReveal: boolean;
}

/**
 * Advanced OKLab density-peak dominant color extractor for a tight central target ROI.
 * - Focuses on the center 20% x 20% aperture where a held object sits.
 * - Applies Gaussian radial weighting strongest at the center crosshair.
 * - Rejects clipped white specular glare and crushed black shadows when valid surface pixels exist.
 * - Clusters pixels in perceptual OKLab space to isolate the dominant object surface
 *   even if background edges or fingers clip the outer perimeter of the ROI.
 */
export function extractDominantCenterColor(
  rgbaData: Uint8ClampedArray,
  width: number,
  height: number
): CenterSampleResult {
  if (width <= 0 || height <= 0 || rgbaData.length < width * height * 4) {
    return {
      rgb: { r: 20, g: 24, b: 33 },
      luminance: 0.1,
      pixelCount: 0,
      confidence: 0,
    };
  }

  // Tight central target aperture (center 22% x 22%)
  const xStart = Math.max(0, Math.floor(width * 0.39));
  const xEnd = Math.min(width, Math.ceil(width * 0.61));
  const yStart = Math.max(0, Math.floor(height * 0.39));
  const yEnd = Math.min(height, Math.ceil(height * 0.61));

  const cx = (xStart + xEnd) / 2;
  const cy = (yStart + yEnd) / 2;
  const sigmaSq = Math.max(1, Math.pow(Math.max(xEnd - xStart, yEnd - yStart) * 0.36, 2));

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

      // Gate out clipped specular glare (bright + desaturated) and crushed shadows
      const isSpecularGlare = luma > 246 && satRatio < 0.08;
      const isCrushedShadow = luma < 8;
      if (!isSpecularGlare && !isCrushedShadow) {
        filteredSamples.push(pixel);
      }
    }
  }

  const activeSamples =
    filteredSamples.length >= Math.max(8, allSamples.length * 0.25)
      ? filteredSamples
      : allSamples;

  if (activeSamples.length === 0) {
    return {
      rgb: { r: 20, g: 24, b: 33 },
      luminance: 0.1,
      pixelCount: 0,
      confidence: 0,
    };
  }

  // Perceptual 3D OKLab histogram binning to find the densest coherent object cluster
  // L in [0..1] -> 10 bins, a & b in [-0.35..0.35] -> 14 bins
  const bins = new Map<
    string,
    {
      score: number;
      weightSum: number;
      L: number;
      a: number;
      b: number;
      pixels: SamplePixel[];
    }
  >();

  for (const p of activeSamples) {
    const lBin = clamp(Math.floor(p.L * 10), 0, 9);
    const aBin = clamp(Math.floor(((p.a + 0.35) / 0.7) * 14), 0, 13);
    const bBin = clamp(Math.floor(((p.okb + 0.35) / 0.7) * 14), 0, 13);
    const key = `${lBin}:${aBin}:${bBin}`;

    // Subtle chroma coherence boost prevents washed-out gray background bleed from winning over a centered object
    const chromaBoost = 1 + clamp(p.chroma * 2.2, 0, 0.75);
    const score = p.weight * chromaBoost;

    let entry = bins.get(key);
    if (!entry) {
      entry = { score: 0, weightSum: 0, L: 0, a: 0, b: 0, pixels: [] };
      bins.set(key, entry);
    }
    entry.score += score;
    entry.weightSum += p.weight;
    entry.L += p.L * p.weight;
    entry.a += p.a * p.weight;
    entry.b += p.okb * p.weight;
    entry.pixels.push(p);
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
      rgb: { r: 20, g: 24, b: 33 },
      luminance: 0.1,
      pixelCount: 0,
      confidence: 0,
    };
  }

  const peakL = peakBin.L / peakBin.weightSum;
  const peakA = peakBin.a / peakBin.weightSum;
  const peakB = peakBin.b / peakBin.weightSum;

  // Mean-shift refinement: average all pixels within perceptual OKLab radius 0.085 of peak
  const radiusSq = 0.085 * 0.085;
  let wTotal = 0;
  let rTotal = 0;
  let gTotal = 0;
  let bTotal = 0;
  let lumaTotal = 0;
  let inliers = 0;

  for (const p of activeSamples) {
    const dL = p.L - peakL;
    const da = p.a - peakA;
    const db = p.okb - peakB;
    if (dL * dL + da * da + db * db <= radiusSq) {
      wTotal += p.weight;
      rTotal += p.r * p.weight;
      gTotal += p.g * p.weight;
      bTotal += p.b * p.weight;
      lumaTotal += p.luma * p.weight;
      inliers++;
    }
  }

  if (wTotal <= 0) {
    return {
      rgb: { r: 20, g: 24, b: 33 },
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
  };
}

/**
 * Tracks raw camera target samples and locks accurately onto a new object color
 * once 3 consecutive steady frames agree, avoiding color bleed from the previous object.
 */
export function stepColorStabilizer(
  state: StabilizerState,
  sampleRgb: RGB
): StabilizerStepOutput {
  if (!state.hasInitialReading) {
    return {
      nextState: {
        smoothedRgb: sampleRgb,
        lockedRgb: sampleRgb,
        candidateSamples: [],
        hasInitialReading: true,
      },
      displayRgb: sampleRgb,
      shouldTriggerReveal: true,
    };
  }

  const shiftFromLocked = computePerceptualDistance(sampleRgb, state.lockedRgb);

  if (shiftFromLocked < 8.0) {
    return {
      nextState: {
        ...state,
        smoothedRgb: sampleRgb,
        candidateSamples: [],
      },
      displayRgb: state.lockedRgb,
      shouldTriggerReveal: false,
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
          },
          displayRgb: avgRgb,
          shouldTriggerReveal: true,
        };
      }

      return {
        nextState: {
          ...state,
          smoothedRgb: sampleRgb,
          candidateSamples: nextSamples,
        },
        displayRgb: state.lockedRgb,
        shouldTriggerReveal: false,
      };
    }
  }

  return {
    nextState: {
      ...state,
      smoothedRgb: sampleRgb,
      candidateSamples: [sampleRgb],
    },
    displayRgb: state.lockedRgb,
    shouldTriggerReveal: false,
  };
}
