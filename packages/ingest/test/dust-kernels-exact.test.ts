// CHB-051: the fast dust kernels give the previous kernels' results bit for bit. The previous implementations are
// kept here, verbatim, as the references.
import { describe, expect, it } from 'vitest';
import { gaussianBlur, gaussianKernel, medianOf, reflect101, squareMinMax } from '../src/conditioning/dust/kernels.ts';
import { median, sigmaD } from '../src/conditioning/sigma.ts';
import { medianSel, selectKth } from '../src/conditioning/select.ts';
import { mulberry } from '../src/conditioning/dust/planted.ts';

function refMedianOf(xs: ArrayLike<number>): number {
  if (!xs.length) return 0;
  const c = Float64Array.from(xs).sort();
  return c[c.length >> 1]!;
}

function refGaussianBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0) return src.slice();
  const k = gaussianKernel(sigma);
  const rad = k.length >> 1;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const xi = new Int32Array(w + 2 * rad);
  for (let i = 0; i < xi.length; i++) xi[i] = reflect101(i - rad, w);
  const yi = new Int32Array(h + 2 * rad);
  for (let i = 0; i < yi.length; i++) yi[i] = reflect101(i - rad, h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let j = 0; j < k.length; j++) s += k[j]! * src[o + xi[x + j]!]!;
      tmp[o + x] = s;
    }
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let j = 0; j < k.length; j++) s += k[j]! * tmp[yi[y + j]! * w + x]!;
    out[y * w + x] = s;
  }
  return out;
}

function refSquareMinMax(p: Float32Array, w: number, h: number, r: number, isMax: boolean): Float32Array {
  if (r <= 0) return p.slice();
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const f = isMax ? Math.max : Math.min;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = p[y * w + x]!;
    for (let d = Math.max(0, x - r); d <= Math.min(w - 1, x + r); d++) m = f(m, p[y * w + d]!);
    tmp[y * w + x] = m;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = tmp[y * w + x]!;
    for (let d = Math.max(0, y - r); d <= Math.min(h - 1, y + r); d++) m = f(m, tmp[d * w + x]!);
    out[y * w + x] = m;
  }
  return out;
}

function refSigmaD(rgb: Float32Array, w: number, h: number, Treb: [number, number, number], keep: ((i: number) => boolean) | null = null, R = 4, f32Tables = false, stride = 3): [number, number, number] | null {
  const out: number[] = [];
  const Table = f32Tables ? Float32Array : Float64Array;
  for (let k = 0; k < 3; k++) {
    const D = new Float64Array(w * h);
    const m = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      D[i] = -Math.log10(Math.max(rgb[stride * i + k]!, 1e-6) / Treb[k]!);
      m[i] = !keep || keep(i) ? 1 : 0;
    }
    const W1 = w + 1;
    const S = new Table(W1 * (h + 1));
    const C = new Table(W1 * (h + 1));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const q = (y + 1) * W1 + x + 1;
      S[q] = (m[i] ? D[i]! : 0) + S[q - 1]! + S[q - W1]! - S[q - W1 - 1]!;
      C[q] = m[i]! + C[q - 1]! + C[q - W1]! - C[q - W1 - 1]!;
    }
    const box = (T: Float32Array | Float64Array, x0: number, y0: number, x1: number, y1: number): number =>
      T[y1 * W1 + x1]! - T[y0 * W1 + x1]! - T[y1 * W1 + x0]! + T[y0 * W1 + x0]!;
    const dev = new Float64Array(w * h);
    let nd = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!m[i]) continue;
      const x0 = Math.max(0, x - R);
      const y0 = Math.max(0, y - R);
      const x1 = Math.min(w, x + R + 1);
      const y1 = Math.min(h, y + R + 1);
      const n = box(C, x0, y0, x1, y1);
      if (n < 9) continue;
      const mu = (box(S, x0, y0, x1, y1) - D[i]!) / (n - 1);
      dev[nd++] = Math.abs(D[i]! - mu);
    }
    if (nd < 60) return null;
    const d = dev.subarray(0, nd).sort();
    out.push(Math.max(1e-4, 1.4826 * d[nd >> 1]!));
  }
  return out as [number, number, number];
}

/** a plane of densities with structure, flat runs, ±0 and repeated values */
function plane(w: number, h: number, seed: number): Float32Array {
  const rnd = mulberry(seed);
  const p = new Float32Array(w * h);
  for (let i = 0; i < p.length; i++) {
    const x = i % w, y = (i / w) | 0;
    const v = 0.3 * Math.sin(x / 7) + 0.2 * Math.cos(y / 5) + 0.05 * (rnd() - 0.5);
    p[i] = rnd() < 0.05 ? (rnd() < 0.5 ? -0 : 0) : rnd() < 0.05 ? Math.round(v * 8) / 8 : v;
  }
  return p;
}

/** bit-level equality of two float arrays (so −0 and +0 differ, and NaN equals the same NaN) */
function sameBits(a: Float32Array | Float64Array, b: Float32Array | Float64Array): boolean {
  if (a.length !== b.length) return false;
  const A = new Uint8Array(a.buffer, a.byteOffset, a.byteLength), B = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < A.length; i++) if (A[i] !== B[i]) return false;
  return true;
}

const SIZES: [number, number][] = [[1, 1], [1, 9], [9, 1], [2, 3], [17, 13], [64, 48], [101, 37], [33, 120]];

describe('dust kernels: identical to the previous ones (CHB-051)', () => {
  it('squareMinMax, min and max, r 0…12, sizes from 1 px', () => {
    let seed = 1;
    for (const [w, h] of SIZES) for (const r of [0, 1, 2, 3, 5, 10, 12]) for (const isMax of [false, true]) {
      const p = plane(w, h, seed++);
      expect(sameBits(squareMinMax(p, w, h, r, isMax), refSquareMinMax(p, w, h, r, isMax)), `${w}×${h} r${r} ${isMax ? 'max' : 'min'}`).toBe(true);
    }
  });

  it('squareMinMax with NaN and infinities', () => {
    const w = 23, h = 19;
    const p = plane(w, h, 99);
    p[5] = NaN; p[200] = Infinity; p[300] = -Infinity;
    for (const r of [1, 4, 10]) for (const isMax of [false, true]) expect(sameBits(squareMinMax(p, w, h, r, isMax), refSquareMinMax(p, w, h, r, isMax))).toBe(true);
  });

  it('gaussianBlur, σ 0.5…25 (kernels wider than the image too)', () => {
    let seed = 50;
    for (const [w, h] of SIZES) for (const s of [0, 0.5, 1, 2, 7.5, 20, 25]) {
      const p = plane(w, h, seed++);
      expect(sameBits(gaussianBlur(p, w, h, s), refGaussianBlur(p, w, h, s)), `${w}×${h} σ${s}`).toBe(true);
    }
  });

  it('medians by selection: the sorted element at n >> 1, with ±0, duplicates and NaN', () => {
    const rnd = mulberry(7);
    for (let t = 0; t < 300; t++) {
      const n = 1 + Math.floor(rnd() * 400);
      const a = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const u = rnd();
        a[i] = u < 0.2 ? 0 : u < 0.35 ? -0 : u < 0.5 ? Math.round(rnd() * 4) - 2 : rnd() * 10 - 5;
      }
      if (t % 25 === 0) a[Math.floor(rnd() * n)] = NaN;
      const want = refMedianOf(a);
      expect(Object.is(medianOf(a), want), `t${t}`).toBe(true);
      expect(Object.is(medianSel(a), want)).toBe(true);
      expect(Object.is(median(a), want)).toBe(true);
      for (const k of [0, n >> 2, n - 1]) expect(Object.is(selectKth(Float64Array.from(a), k), Float64Array.from(a).sort()[k]!)).toBe(true);
    }
    expect(medianOf([])).toBe(0);
    expect(median(new Float64Array(0))).toBeUndefined();
    // a large array with few distinct values (the three-way partition stays linear)
    const big = new Float64Array(200_001);
    for (let i = 0; i < big.length; i++) big[i] = (i * 7919) % 5;
    expect(medianOf(big)).toBe(refMedianOf(big));
  });

  it('sigmaD: the same σ as with the sort, with and without a keep mask', () => {
    for (const [w, h, seed] of [[90, 70, 3], [41, 33, 4], [12, 9, 5]] as const) {
      const rnd = mulberry(seed);
      const rgb = new Float32Array(w * h * 3);
      for (let i = 0; i < rgb.length; i++) rgb[i] = 0.2 + 0.05 * rnd();
      const T: [number, number, number] = [0.8, 0.7, 0.6];
      expect(sigmaD(rgb, w, h, T)).toEqual(refSigmaD(rgb, w, h, T));
      const keep = (i: number) => i % 7 !== 0;
      expect(sigmaD(rgb, w, h, T, keep)).toEqual(refSigmaD(rgb, w, h, T, keep));
      expect(sigmaD(rgb, w, h, T, null, 2, true)).toEqual(refSigmaD(rgb, w, h, T, null, 2, true));
    }
  });
});
