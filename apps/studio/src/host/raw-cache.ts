// LibRaw's output of recently opened files (CHB-051), so an export at another size does not run LibRaw again: the
// export's decode (decode.ts decodePixels) starts from the same RawImage the open made and linearises and resamples
// it as before. Least recently used out, within a byte budget. Only camera RAW decodes are kept (LibRaw: seconds);
// a TIFF or PNG decodes in a fraction of that and would only take memory.

import type { DecodeOptions } from '@chromobench/contract';

type Options = Partial<DecodeOptions> | undefined;
/** What the cache needs of ingest's RawImage (structural: this file is not a host file and does not import ingest). */
export interface CachedRaw {
  planes: readonly ArrayBufferView[];
  meta: { format: string; clipped?: ArrayBufferView | undefined };
}

/** Default budget: four 24 MP photo decodes (146 MB each). ?rawCache=MB overrides; 0 turns the cache off. */
export const RAW_CACHE_DEFAULT_BYTES = 640 * 2 ** 20;

/** The bytes a RawImage holds: its planes' and the clipping mask's buffers, each buffer once. */
export function rawBytes(img: CachedRaw): number {
  const seen = new Set<ArrayBufferLike>();
  let n = 0;
  const add = (a: ArrayBufferView | undefined): void => {
    if (!a || seen.has(a.buffer)) return;
    seen.add(a.buffer);
    n += a.buffer.byteLength;
  };
  for (const p of img.planes) add(p);
  add(img.meta.clipped);
  return n;
}

const keyOf = (sha256: string, options: Options): string => `${sha256}|${options?.mode ?? ''}|${(options as { bin?: string } | undefined)?.bin ?? ''}`;

export class RawCache<T extends CachedRaw = CachedRaw> {
  private readonly entries = new Map<string, { img: T; bytes: number }>();
  private total = 0;
  hits = 0;
  misses = 0;
  budget: number;

  constructor(budget = RAW_CACHE_DEFAULT_BYTES) {
    this.budget = budget;
  }

  get bytes(): number { return this.total; }
  get size(): number { return this.entries.size; }

  /** LibRaw's decode of `sha256` with these options when kept (and now the most recently used), else null. */
  get(sha256: string, options: Options): T | null {
    const k = keyOf(sha256, options);
    const e = this.entries.get(k);
    if (!e) {
      this.misses++;
      return null;
    }
    this.entries.delete(k);
    this.entries.set(k, e);
    this.hits++;
    return e.img;
  }

  /** Keeps a camera RAW decode; drops the least recently used ones beyond the budget. */
  put(sha256: string, options: Options, img: T): void {
    if (img.meta.format !== 'raw' || this.budget <= 0) return;
    const bytes = rawBytes(img);
    if (bytes > this.budget) return;
    const k = keyOf(sha256, options);
    this.drop(k);
    this.entries.set(k, { img, bytes });
    this.total += bytes;
    for (const [old] of this.entries) {
      if (this.total <= this.budget) break;
      this.drop(old);
    }
  }

  /** Drops every decode of a file (it was closed, or is decoded another way). */
  forget(sha256: string): void {
    for (const k of [...this.entries.keys()]) if (k.startsWith(`${sha256}|`)) this.drop(k);
  }

  clear(): void {
    this.entries.clear();
    this.total = 0;
  }

  private drop(k: string): void {
    const e = this.entries.get(k);
    if (!e) return;
    this.entries.delete(k);
    this.total -= e.bytes;
  }
}
