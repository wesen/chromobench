// The k-th smallest value without sorting (CHB-051): what `Float64Array.prototype.sort` would put at index k, found
// in linear expected time (quickselect, median-of-three pivots, an insertion sort for short ranges). The result is
// the sort's, bit for bit: a typed array's sort orders −0 before +0 and NaN last, so a zero result gets the sign the
// sort would give it, and an array with NaN falls back to the sort itself.

/** The value `a.slice().sort()[k]` would give. Reorders `a` (pass a copy). */
export function selectKth(a: Float64Array, k: number): number {
  const n = a.length;
  if (k < 0 || k >= n) return NaN;
  let nan = false;
  for (let i = 0; i < n; i++) if (a[i] !== a[i]) { nan = true; break; }
  if (nan) return a.sort()[k]!;
  let lo = 0, hi = n - 1;
  while (hi - lo > 16) {
    // median of three as the pivot, moved to hi
    const mid = (lo + hi) >>> 1;
    if (a[mid]! < a[lo]!) swap(a, mid, lo);
    if (a[hi]! < a[lo]!) swap(a, hi, lo);
    if (a[mid]! < a[hi]!) swap(a, mid, hi);
    const p = a[hi]!;
    // three-way partition: < p | == p | > p (many equal values, e.g. quantised densities, stay linear)
    let lt = lo, i = lo, gt = hi;
    while (i <= gt) {
      const v = a[i]!;
      if (v < p) swap(a, lt++, i++);
      else if (v > p) swap(a, i, gt--);
      else i++;
    }
    if (k < lt) hi = lt - 1;
    else if (k > gt) lo = gt + 1;
    else return signed(a, n, k, p);
  }
  for (let i = lo + 1; i <= hi; i++) {
    const v = a[i]!;
    let j = i - 1;
    while (j >= lo && a[j]! > v) { a[j + 1] = a[j]!; j--; }
    a[j + 1] = v;
  }
  return signed(a, n, k, a[k]!);
}

function swap(a: Float64Array, i: number, j: number): void {
  const t = a[i]!;
  a[i] = a[j]!;
  a[j] = t;
}

/** A zero gets the sign it has at index k in sorted order (all −0 before all +0). */
function signed(a: Float64Array, n: number, k: number, v: number): number {
  if (v !== 0) return v;
  let below = 0, negZero = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i]!;
    if (x < 0) below++;
    else if (x === 0 && Object.is(x, -0)) negZero++;
  }
  return k < below + negZero ? -0 : 0;
}

/** The median as `Float64Array.from(xs).sort()[n >> 1]` gives it (0 for an empty input). */
export function medianSel(xs: ArrayLike<number>): number {
  if (!xs.length) return 0;
  const c = Float64Array.from(xs);
  return selectKth(c, c.length >> 1);
}
