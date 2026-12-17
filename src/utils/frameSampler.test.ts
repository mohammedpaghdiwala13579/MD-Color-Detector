import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_LOCK_FOCUS_MS,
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

  const step1 = stepColorStabilizer(state, { r: 30, g: 40, b: 50 }, 1000);
  assert.equal(step1.shouldTriggerReveal, true);
  assert.equal(step1.shouldAutoLock, false);
  state = step1.nextState;

  const stepNoise = stepColorStabilizer(state, { r: 31, g: 41, b: 50 }, 1100);
  assert.equal(stepNoise.shouldTriggerReveal, false);
  assert.equal(stepNoise.shouldAutoLock, false);
  state = stepNoise.nextState;

  let triggered = false;
  let finalDisplay = state.lockedRgb;
  for (let i = 0; i < 5; i++) {
    const res = stepColorStabilizer(state, { r: 234, g: 164, b: 32 }, 1200 + i * 100);
    state = res.nextState;
    if (res.shouldTriggerReveal) {
      triggered = true;
      finalDisplay = res.displayRgb;
    }
  }
  assert.equal(triggered, true);
  assert.deepEqual(finalDisplay, { r: 234, g: 164, b: 32 });
});

test('stepColorStabilizer auto-locks only after item stays focused for more than 5 seconds', () => {
  let state = createInitialStabilizerState();
  state = stepColorStabilizer(state, { r: 212, g: 46, b: 63 }, 1000).nextState;

  // Before 5 seconds elapse on the focused item -> not locked yet
  const beforeLock = stepColorStabilizer(state, { r: 213, g: 47, b: 63 }, 1000 + AUTO_LOCK_FOCUS_MS - 100);
  assert.equal(beforeLock.shouldAutoLock, false);
  state = beforeLock.nextState;

  // At >= 5 seconds of steady focus -> auto-locks
  const afterLock = stepColorStabilizer(state, { r: 211, g: 46, b: 64 }, 1000 + AUTO_LOCK_FOCUS_MS);
  assert.equal(afterLock.shouldAutoLock, true);

  // Switching to a new color before 5s resets the 5s focus timer
  let switched = createInitialStabilizerState();
  switched = stepColorStabilizer(switched, { r: 212, g: 46, b: 63 }, 1000).nextState;
  for (let i = 0; i < 3; i++) {
    switched = stepColorStabilizer(switched, { r: 26, g: 147, b: 111 }, 4000 + i * 100).nextState;
  }
  const justAfterSwitch = stepColorStabilizer(switched, { r: 26, g: 147, b: 111 }, 6500);
  assert.equal(justAfterSwitch.shouldAutoLock, false);
  const fiveSecAfterSwitch = stepColorStabilizer(switched, { r: 26, g: 147, b: 111 }, 9300);
  assert.equal(fiveSecAfterSwitch.shouldAutoLock, true);
});
