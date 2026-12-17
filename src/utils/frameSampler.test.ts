import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialStabilizerState,
  extractDominantCenterColor,
  stepColorStabilizer,
} from './frameSampler';

function makeFrameBuffer(
  width: number,
  height: number,
  paintPixel: (x: number, y: number) => [number, number, number, number]
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = paintPixel(x, y);
      const idx = (y * width + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = a;
    }
  }
  return buf;
}

test('extractDominantCenterColor locks onto tight center target and rejects outer background', () => {
  const width = 50;
  const height = 50;
  const frame = makeFrameBuffer(width, height, (x, y) => {
    const inCenter = x >= 20 && x <= 30 && y >= 20 && y <= 30;
    return inCenter ? [216, 44, 62, 255] : [18, 72, 210, 255];
  });

  const sample = extractDominantCenterColor(frame, width, height);
  assert.ok(sample.rgb.r > 205);
  assert.ok(sample.rgb.g < 55);
  assert.ok(sample.rgb.b < 75);
  assert.ok(sample.confidence > 0.8);
});

test('extractDominantCenterColor ignores specular glare and minority edge contamination via OKLab mode clustering', () => {
  const width = 50;
  const height = 50;
  // Center ROI (x=19..30, y=19..30): 75% emerald green, 15% specular white glare, 10% brown edge
  const frame = makeFrameBuffer(width, height, (x, y) => {
    if (x === 24 && y === 24) return [254, 254, 253, 255]; // glare dot
    if (x === 20 && y <= 23) return [120, 75, 45, 255]; // edge finger
    return [26, 147, 111, 255]; // emerald leaf target
  });

  const sample = extractDominantCenterColor(frame, width, height);
  assert.ok(Math.abs(sample.rgb.r - 26) < 12, `expected r~26, got ${sample.rgb.r}`);
  assert.ok(Math.abs(sample.rgb.g - 147) < 12, `expected g~147, got ${sample.rgb.g}`);
  assert.ok(Math.abs(sample.rgb.b - 111) < 12, `expected b~111, got ${sample.rgb.b}`);
});

test('extractDominantCenterColor handles pure white objects when no chromatic pixels exist', () => {
  const width = 40;
  const height = 40;
  const frame = makeFrameBuffer(width, height, () => [252, 252, 250, 255]);
  const sample = extractDominantCenterColor(frame, width, height);
  assert.ok(sample.rgb.r >= 248 && sample.rgb.g >= 248 && sample.rgb.b >= 248);
});

test('extractDominantCenterColor handles empty buffer safely', () => {
  const sample = extractDominantCenterColor(new Uint8ClampedArray(0), 0, 0);
  assert.equal(sample.pixelCount, 0);
});

test('stepColorStabilizer triggers initial reveal and locks cleanly onto new settled object color', () => {
  let state = createInitialStabilizerState();

  const step1 = stepColorStabilizer(state, { r: 30, g: 40, b: 50 });
  assert.equal(step1.shouldTriggerReveal, true);
  state = step1.nextState;

  const stepNoise = stepColorStabilizer(state, { r: 31, g: 41, b: 50 });
  assert.equal(stepNoise.shouldTriggerReveal, false);
  state = stepNoise.nextState;

  let triggered = false;
  let finalDisplay = state.lockedRgb;
  for (let i = 0; i < 5; i++) {
    const res = stepColorStabilizer(state, { r: 234, g: 164, b: 32 });
    state = res.nextState;
    if (res.shouldTriggerReveal) {
      triggered = true;
      finalDisplay = res.displayRgb;
    }
  }
  assert.equal(triggered, true);
  assert.deepEqual(finalDisplay, { r: 234, g: 164, b: 32 });
});
