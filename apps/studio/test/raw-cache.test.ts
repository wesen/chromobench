// CHB-051: the raw cache — an export's decode starts from the open's LibRaw output and gives the same pixels.
import { describe, expect, it } from 'vitest';
import { LibRawDecoder, type RawImage } from '@chromobench/ingest';
import { cameraDng } from '../../../e2e/scenes.ts';
import { decodePhoto, decodePixels, decodeScan } from '../src/host/decode.ts';
import { RawCache, rawBytes, type CachedRaw } from '../src/host/raw-cache.ts';

const fake = (mb: number, format = 'raw'): CachedRaw => ({ planes: [new Uint8Array(mb * 2 ** 20)], meta: { format } });
const MB = 2 ** 20;

describe('RawCache', () => {
  it('keeps camera RAW decodes by file and options, least recently used out past the budget', () => {
    const c = new RawCache(10 * MB);
    const a = fake(4), b = fake(4), d = fake(4);
    c.put('a', { mode: 'photo' }, a);
    c.put('b', { mode: 'photo' }, b);
    expect(c.get('a', { mode: 'photo' })).toBe(a); // a is now the most recent
    expect(c.get('a', { mode: 'scan' })).toBeNull();
    c.put('d', { mode: 'photo' }, d); // 12 MB > 10: b goes, not a
    expect(c.get('b', { mode: 'photo' })).toBeNull();
    expect(c.get('a', { mode: 'photo' })).toBe(a);
    expect(c.bytes).toBe(8 * MB);
    expect([c.hits, c.misses]).toEqual([2, 2]);
  });

  it('skips non-RAW decodes, entries bigger than the budget, and everything at budget 0; forget drops a file', () => {
    const c = new RawCache(5 * MB);
    c.put('t', { mode: 'scan' }, fake(1, 'tiff'));
    c.put('big', { mode: 'photo' }, fake(6));
    expect(c.size).toBe(0);
    c.put('x', { mode: 'photo' }, fake(1));
    c.put('x', { mode: 'scan', bin: 'cfa' } as never, fake(1));
    c.put('y', { mode: 'photo' }, fake(1));
    c.forget('x');
    expect(c.size).toBe(1);
    expect(c.bytes).toBe(MB);
    const off = new RawCache(0);
    off.put('z', { mode: 'photo' }, fake(1));
    expect(off.size).toBe(0);
  });

  it('counts a shared buffer once', () => {
    const buf = new ArrayBuffer(3000);
    expect(rawBytes({ planes: [new Uint16Array(buf, 0, 500), new Uint16Array(buf, 1000, 500)], meta: { format: 'raw', clipped: new Uint8Array(100) } })).toBe(3100);
  });
});

describe('the export decode from the cache (LibRaw, synthetic camera DNG)', () => {
  const bytes = new Uint8Array(cameraDng(400, 266)); // 800 × 532 photosites
  const sha = 'c'.repeat(64);

  it('photo: the export image is the same with and without the cache, and LibRaw runs once', async () => {
    const raw = new LibRawDecoder();
    let calls = 0;
    const counting = { name: 'libraw', probe: raw.probe.bind(raw), decode: (b: Uint8Array, o: object) => (calls++, raw.decode(b, o)) } as unknown as LibRawDecoder;
    const cache = new RawCache<RawImage>();
    await decodePhoto(bytes, sha, 'synth.dng', { long: 4000, raw: counting, cache, analysisLong: 640 });
    expect(calls).toBe(1);
    const hit = await decodePixels(bytes, sha, 'export-id', 'synth.dng', 'photo', { long: 0, raw: counting, cache });
    expect(calls).toBe(1);
    expect(cache.hits).toBe(1);
    const fresh = await decodePixels(bytes, sha, 'export-id', 'synth.dng', 'photo', { long: 0, raw });
    expect(hit.info).toEqual(fresh.info);
    expect(Buffer.from(hit.data.buffer).equals(Buffer.from(fresh.data.buffer))).toBe(true);
    // at another export size above the binned read's limit (BINNED_PHOTO_MAX_LONG) too
    const half = await decodePixels(bytes, sha, 'export-id', 'synth.dng', 'photo', { long: 1600, raw: counting, cache });
    const halfFresh = await decodePixels(bytes, sha, 'export-id', 'synth.dng', 'photo', { long: 1600, raw });
    expect(calls).toBe(1);
    expect(Buffer.from(half.data.buffer).equals(Buffer.from(halfFresh.data.buffer))).toBe(true);
  }, 60_000);

  it('scan: a camera RAW opened as a negative exports from its cached CFA-binned decode', async () => {
    const raw = new LibRawDecoder();
    const cache = new RawCache<RawImage>();
    await decodeScan(bytes, sha, 'synth.dng', { long: 4000, dust: false, roll: new Map(), raw, cache });
    const hit = await decodePixels(bytes, sha, 'export-id', 'synth.dng', 'scan', { long: 0, raw, cache });
    expect(cache.hits).toBe(1);
    const fresh = await decodePixels(bytes, sha, 'export-id', 'synth.dng', 'scan', { long: 0, raw });
    expect(Buffer.from(hit.data.buffer).equals(Buffer.from(fresh.data.buffer))).toBe(true);
  }, 60_000);
});

describe('warmUp (CHB-051)', () => {
  it('decodes a small synthetic camera DNG in photo and scan mode', async () => {
    const { warmUp, warmUpDng } = await import('../src/host/decode.ts');
    const raw = new LibRawDecoder();
    const info = await raw.probe(warmUpDng());
    expect(info.info.cfa.kind).toBe('bayer');
    expect(await warmUp(raw)).toBeGreaterThan(0);
  }, 60_000);
});
