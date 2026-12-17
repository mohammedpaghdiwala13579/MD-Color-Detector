import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIGMA_COLOR_PALETTES,
  FIGMA_PALETTE_CATEGORIES,
  FIGMA_UNIQUE_HEX_COUNT,
} from '../data/figmaPalettes';
import {
  buildDetectedColorInfo,
  computePerceptualDistance,
  findClosestColorName,
  getContrastTextColor,
  getPaletteSize,
  hexToRgb,
  rgbToHex,
  rgbToHsl,
  rgbToOklch,
} from './colorConversion';

test('vast color palette contains at least 900 distinct named varieties', () => {
  assert.ok(getPaletteSize() >= 900, `expected >= 900 colors, got ${getPaletteSize()}`);
});

test('extracted Figma color palettes dataset contains 1500+ valid palettes', () => {
  assert.ok(
    FIGMA_COLOR_PALETTES.length >= 1500,
    `expected >= 1500 palettes, got ${FIGMA_COLOR_PALETTES.length}`
  );
  assert.ok(
    FIGMA_PALETTE_CATEGORIES.length >= 40,
    `expected >= 40 categories, got ${FIGMA_PALETTE_CATEGORIES.length}`
  );
  assert.ok(
    FIGMA_UNIQUE_HEX_COUNT >= 4000,
    `expected >= 4000 unique hexes, got ${FIGMA_UNIQUE_HEX_COUNT}`
  );
  const hexRe = /^#[0-9A-F]{6}$/;
  for (const p of FIGMA_COLOR_PALETTES) {
    assert.ok(p.name.length > 0);
    assert.ok(p.colors.length >= 2);
    for (const c of p.colors) {
      assert.match(c, hexRe);
    }
  }
  const names = new Set(FIGMA_COLOR_PALETTES.map((p) => p.name));
  assert.ok(names.has('Garnet Sunrise'));
  assert.ok(names.has('Royal Gemstone Dusk'));
  assert.ok(names.has('Lilac Sage'));
});

test('rgbToHex and hexToRgb round-trip accurately', () => {
  assert.equal(rgbToHex({ r: 212, g: 46, b: 63 }), '#D42E3F');
  assert.deepEqual(hexToRgb('#D42E3F'), { r: 212, g: 46, b: 63 });
  assert.deepEqual(hexToRgb('#abc'), { r: 170, g: 187, b: 204 });
});

test('rgbToHsl computes primary hues accurately', () => {
  assert.deepEqual(rgbToHsl({ r: 255, g: 0, b: 0 }), { h: 0, s: 100, l: 50 });
  assert.deepEqual(rgbToHsl({ r: 0, g: 255, b: 0 }), { h: 120, s: 100, l: 50 });
  assert.deepEqual(rgbToHsl({ r: 0, g: 0, b: 255 }), { h: 240, s: 100, l: 50 });
  assert.deepEqual(rgbToHsl({ r: 128, g: 128, b: 128 }), { h: 0, s: 0, l: 50 });
});

test('rgbToOklch returns valid lightness and zero hue for gray', () => {
  const gray = rgbToOklch({ r: 150, g: 150, b: 150 });
  assert.equal(gray.H, 0);
  assert.ok(gray.L > 0.5 && gray.L < 0.8);
});

test('getContrastTextColor chooses dark text on bright colors and light text on dark colors', () => {
  assert.equal(getContrastTextColor({ r: 245, g: 246, b: 247 }), '#0B0F17');
  assert.equal(getContrastTextColor({ r: 20, g: 24, b: 34 }), '#F8FAFC');
});

test('findClosestColorName distinguishes subtle shade varieties accurately', () => {
  assert.equal(findClosestColorName({ r: 212, g: 46, b: 63 }), 'Cherry Red');
  assert.equal(findClosestColorName({ r: 29, g: 95, b: 214 }), 'Cobalt Blue');
  assert.equal(findClosestColorName({ r: 26, g: 147, b: 111 }), 'Emerald Green');
  assert.equal(findClosestColorName({ r: 194, g: 116, b: 126 }), 'Dusty Rose');
  assert.equal(findClosestColorName({ r: 32, g: 184, b: 184 }), 'Turquoise');
  assert.equal(findClosestColorName({ r: 200, g: 90, b: 59 }), 'Terracotta');
  assert.equal(findClosestColorName({ r: 146, g: 173, b: 104 }), 'Matcha');
});

test('computePerceptualDistance is 0 for identical colors and large for contrasting colors', () => {
  assert.equal(computePerceptualDistance({ r: 100, g: 100, b: 100 }, { r: 100, g: 100, b: 100 }), 0);
  const dist = computePerceptualDistance({ r: 220, g: 40, b: 40 }, { r: 30, g: 100, b: 220 });
  assert.ok(dist > 30);
});

test('buildDetectedColorInfo clamps values and builds complete color readout', () => {
  const info = buildDetectedColorInfo({ r: 254.6, g: -4, b: 63.2 });
  assert.equal(info.hex, '#FF003F');
  assert.deepEqual(info.rgb, { r: 255, g: 0, b: 63 });
  assert.ok(info.name.length > 0);
});
