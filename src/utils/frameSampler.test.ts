import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_LOCK_FOCUS_MS,
  INITIAL_SETTLE_FRAMES,
  REVEAL_COOLDOWN_MS,
  SWITCH_SETTLE_FRAMES,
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

test('stepColorStabilizer settles initial reading, ignores rapid flicker, and locks onto new settled object after cooldown', () => {
  let state = createInitialStabilizerState();

  // First 4 frames do not reveal immediately (prevents startup flash)
  for (let i = 0; i < INITIAL_SETTLE_FRAMES - 1; i++) {
    const res = stepColorStabilizer(state, { r: 30, g: 40, b: 50 }, 1000 + i * 100);
    assert.equal(res.shouldTriggerReveal, false);
    state = res.nextState;
  }
  const initialSettle = stepColorStabilizer(
    state,
    { r: 30, g: 40, b: 50 },
    1000 + (INITIAL_SETTLE_FRAMES - 1) * 100
  );
  assert.equal(initialSettle.shouldTriggerReveal, true);
  assert.deepEqual(initialSettle.displayRgb, { r: 30, g: 40, b: 50 });
  state = initialSettle.nextState;

  // Rapid oscillating colors must NEVER trigger a reveal
  const rapidColors = [
    { r: 220, g: 30, b: 40 },
    { r: 30, g: 200, b: 50 },
    { r: 30, g: 80, b: 230 },
    { r: 240, g: 210, b: 30 },
    { r: 200, g: 40, b: 190 },
  ];
  for (let i = 0; i < rapidColors.length; i++) {
    const rapidRes = stepColorStabilizer(state, rapidColors[i], 2000 + i * 100);
    assert.equal(rapidRes.shouldTriggerReveal, false);
    state = rapidRes.nextState;
  }

  // Minor auto-exposure brightness drift on the same object must stay locked
  const exposureRes = stepColorStabilizer(state, { r: 35, g: 46, b: 56 }, 2600);
  assert.equal(exposureRes.shouldTriggerReveal, false);
  state = exposureRes.nextState;

  // New object held steady after cooldown locks cleanly after SWITCH_SETTLE_FRAMES
  let triggered = false;
  let finalDisplay = state.lockedRgb;
  const switchStart = 1400 + REVEAL_COOLDOWN_MS + 100;
  for (let i = 0; i < SWITCH_SETTLE_FRAMES + 2; i++) {
    const res = stepColorStabilizer(state, { r: 234, g: 164, b: 32 }, switchStart + i * 100);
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
  for (let i = 0; i < INITIAL_SETTLE_FRAMES; i++) {
    state = stepColorStabilizer(state, { r: 212, g: 46, b: 63 }, 1000 + i * 100).nextState;
  }
  const lockedAt = 1000 + (INITIAL_SETTLE_FRAMES - 1) * 100;

  // Before 5 seconds elapse on the focused item -> not locked yet
  const beforeLock = stepColorStabilizer(
    state,
    { r: 213, g: 47, b: 63 },
    lockedAt + AUTO_LOCK_FOCUS_MS - 100
  );
  assert.equal(beforeLock.shouldAutoLock, false);
  state = beforeLock.nextState;

  // At >= 5 seconds of steady focus -> auto-locks
  const afterLock = stepColorStabilizer(
    state,
    { r: 211, g: 46, b: 64 },
    lockedAt + AUTO_LOCK_FOCUS_MS
  );
  assert.equal(afterLock.shouldAutoLock, true);

  // Switching to a new color before 5s resets the 5s focus timer
  let switched = createInitialStabilizerState();
  for (let i = 0; i < INITIAL_SETTLE_FRAMES; i++) {
    switched = stepColorStabilizer(switched, { r: 212, g: 46, b: 63 }, 1000 + i * 100).nextState;
  }
  const switchStart = 3500;
  let lastSwitchRes = stepColorStabilizer(switched, { r: 26, g: 147, b: 111 }, switchStart);
  switched = lastSwitchRes.nextState;
  for (let i = 1; i <= SWITCH_SETTLE_FRAMES; i++) {
    lastSwitchRes = stepColorStabilizer(
      switched,
      { r: 26, g: 147, b: 111 },
      switchStart + i * 100
    );
    switched = lastSwitchRes.nextState;
  }
  assert.equal(lastSwitchRes.shouldTriggerReveal, true);
  const greenLockedAt = switchStart + SWITCH_SETTLE_FRAMES * 100;
  const justAfterSwitch = stepColorStabilizer(
    switched,
    { r: 26, g: 147, b: 111 },
    greenLockedAt + 2500
  );
  assert.equal(justAfterSwitch.shouldAutoLock, false);
  const fiveSecAfterSwitch = stepColorStabilizer(
    justAfterSwitch.nextState,
    { r: 26, g: 147, b: 111 },
    greenLockedAt + AUTO_LOCK_FOCUS_MS
  );
  assert.equal(fiveSecAfterSwitch.shouldAutoLock, true);
});
