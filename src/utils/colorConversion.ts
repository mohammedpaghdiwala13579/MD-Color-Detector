export interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface HSL {
  h: number;
  s: number;
  l: number;
}

export interface OKLCH {
  L: number;
  C: number;
  H: number;
}

export interface DetectedColorInfo {
  rgb: RGB;
  hex: string;
  hsl: HSL;
  oklch: OKLCH;
  name: string;
  contrastText: '#0B0F17' | '#F8FAFC';
}

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function rgbToHex({ r, g, b }: RGB): string {
  const toHex = (n: number) =>
    clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function hexToRgb(hex: string): RGB {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) {
    return { r: 0, g: 0, b: 0 };
  }
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function rgbToHsl({ r, g, b }: RGB): HSL {
  const rn = clamp(r, 0, 255) / 255;
  const gn = clamp(g, 0, 255) / 255;
  const bn = clamp(b, 0, 255) / 255;

  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;

  if (d > 1e-6) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }

  return {
    h: Math.round(h),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

function srgbToLinear(c255: number): number {
  const c = clamp(c255 / 255, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function rgbToOklch(rgb: RGB): OKLCH {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const okb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const C = Math.sqrt(a * a + okb * okb);
  let H = (Math.atan2(okb, a) * 180) / Math.PI;
  if (H < 0) H += 360;

  return {
    L: Number(L.toFixed(2)),
    C: Number(C.toFixed(3)),
    H: C < 0.002 ? 0 : Math.round(H),
  };
}

export function rgbToOklab(rgb: RGB): { L: number; a: number; b: number } {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

/**
 * Perceptual OKLab distance scaled ~0..100 for intuitive change detection.
 */
export function computePerceptualDistance(rgbA: RGB, rgbB: RGB): number {
  const labA = rgbToOklab(rgbA);
  const labB = rgbToOklab(rgbB);
  const dL = labA.L - labB.L;
  const da = labA.a - labB.a;
  const db = labA.b - labB.b;
  return Math.sqrt(dL * dL + da * da + db * db) * 100;
}

/**
 * WCAG relative luminance contrast picker for text overlaid directly on a color swatch.
 */
export function getContrastTextColor(rgb: RGB): '#0B0F17' | '#F8FAFC' {
  const lum =
    0.2126 * srgbToLinear(rgb.r) +
    0.7152 * srgbToLinear(rgb.g) +
    0.0722 * srgbToLinear(rgb.b);
  return lum > 0.34 ? '#0B0F17' : '#F8FAFC';
}

interface NamedColorEntry {
  name: string;
  rgb: RGB;
  lab: { L: number; a: number; b: number };
}

const RAW_NAMED_COLORS: Array<[string, string]> = [
  ['Pure Obsidian', '#0B0D12'],
  ['Charcoal Black', '#1C1E24'],
  ['Graphite Gray', '#343840'],
  ['Slate Pewter', '#5A616E'],
  ['Silver Mist', '#949BA6'],
  ['Cool Ash', '#C2C7CF'],
  ['Warm Alabaster', '#E6E2DA'],
  ['Chalk White', '#F5F6F7'],
  ['Crimson Red', '#B91C1C'],
  ['Scarlet Vermilion', '#E03C31'],
  ['Cherry Red', '#D42E3F'],
  ['Coral Rose', '#F25F5C'],
  ['Terracotta', '#C85A3B'],
  ['Rust Sienna', '#9C4228'],
  ['Burgundy Wine', '#6E1D2A'],
  ['Blush Pink', '#F4A6B8'],
  ['Magenta Rose', '#D9468F'],
  ['Tangerine Orange', '#F26A21'],
  ['Burnt Amber', '#C95D14'],
  ['Warm Apricot', '#F6A56E'],
  ['Marigold Gold', '#EAA420'],
  ['Honey Ochre', '#C98A2C'],
  ['Lemon Yellow', '#F2D63D'],
  ['Buttercream', '#F3E5A8'],
  ['Olive Moss', '#6B7A36'],
  ['Sage Leaf', '#88A07E'],
  ['Lime Chartreuse', '#8CC63F'],
  ['Emerald Green', '#1A936F'],
  ['Forest Pine', '#1F5A3D'],
  ['Mint Seafoam', '#79D2B3'],
  ['Jade Teal', '#168B8D'],
  ['Deep Petrol', '#134E5E'],
  ['Cyan Aqua', '#12B5CB'],
  ['Sky Cerulean', '#3898EC'],
  ['Cobalt Blue', '#1D5FD6'],
  ['Royal Sapphire', '#1A3E99'],
  ['Navy Midnight', '#14224A'],
  ['Denim Slate', '#4A678C'],
  ['Powder Periwinkle', '#8FA9D9'],
  ['Indigo Iris', '#4F46E5'],
  ['Royal Violet', '#7E3AF2'],
  ['Plum Aubergine', '#59255E'],
  ['Soft Lavender', '#B79CED'],
  ['Espresso Brown', '#3E2723'],
  ['Walnut Umber', '#6D4C41'],
  ['Caramel Tan', '#B68052'],
  ['Sandstone Beige', '#D8C3A5'],
];

const NAMED_COLORS: NamedColorEntry[] = RAW_NAMED_COLORS.map(([name, hex]) => {
  const rgb = hexToRgb(hex);
  return { name, rgb, lab: rgbToOklab(rgb) };
});

export function findClosestColorName(rgb: RGB): string {
  const target = rgbToOklab(rgb);
  let bestName = 'Neutral Gray';
  let bestDist = Infinity;

  for (const entry of NAMED_COLORS) {
    const dL = target.L - entry.lab.L;
    const da = target.a - entry.lab.a;
    const db = target.b - entry.lab.b;
    const dist = dL * dL + da * da + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      bestName = entry.name;
    }
  }
  return bestName;
}

export function buildDetectedColorInfo(rgb: RGB): DetectedColorInfo {
  const clamped: RGB = {
    r: clamp(Math.round(rgb.r), 0, 255),
    g: clamp(Math.round(rgb.g), 0, 255),
    b: clamp(Math.round(rgb.b), 0, 255),
  };

  return {
    rgb: clamped,
    hex: rgbToHex(clamped),
    hsl: rgbToHsl(clamped),
    oklch: rgbToOklch(clamped),
    name: findClosestColorName(clamped),
    contrastText: getContrastTextColor(clamped),
  };
}
