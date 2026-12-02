// CHB-051: the native LibRaw helper (apps/desktop/native) against the WebAssembly LibRawDecoder — the same RawInfo and
// metadata, the same scan-mode image, and the same photo-mode image but for a few AHD pixels (see below). Runs where the helper is built (node apps/desktop/native/build.ts; or
// CHROMOBENCH_LIBRAW=<path>); the owner's private camera files are added when present (CHROMOBENCH_PRIVATE).
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LibRawDecoder, NativeLibRawDecoder, type NativeRawMode, type RawImage } from '../src/index.ts';
import { cameraDng } from '../../../e2e/scenes.ts';

const HELPER = process.env['CHROMOBENCH_LIBRAW'] ?? join(import.meta.dirname, '../../../apps/desktop/native/bin/chromobench-libraw');
const PRIVATE = process.env['CHROMOBENCH_PRIVATE'] ?? join(import.meta.dirname, '../../../.playwright-mcp');

const run = (bytes: Uint8Array, mode: NativeRawMode): Promise<Uint8Array> =>
  new Promise((ok, no) => {
    const p = execFile(HELPER, [mode], { encoding: 'buffer', maxBuffer: 2 ** 31 }, (e, out, err) => (e ? no(new Error(`${e.message}: ${err.toString()}`)) : ok(new Uint8Array(out))));
    p.stdin!.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  });

/** differing samples and the largest difference across the planes */
function diff(a: RawImage, b: RawImage): { planes: number; samples: number; differ: number; max: number } {
  let differ = 0, max = 0, samples = 0;
  for (let k = 0; k < a.planes.length; k++) {
    const x = a.planes[k]!, y = b.planes[k]!;
    samples += x.length;
    for (let i = 0; i < x.length; i++) {
      const d = Math.abs(x[i]! - y[i]!);
      if (d) { differ++; if (d > max) max = d; }
    }
  }
  return { planes: a.planes.length, samples, differ, max };
}

function files(): { name: string; bytes: Uint8Array }[] {
  const out = [{ name: 'synthetic camera DNG', bytes: new Uint8Array(cameraDng(600, 400)) }];
  const d = join(PRIVATE, 'photos');
  if (existsSync(d)) for (const f of readdirSync(d).filter((x) => /\.nef$/i.test(x)).sort().slice(0, 2)) out.push({ name: `private camera RAW ${out.length}`, bytes: new Uint8Array(readFileSync(join(d, f))) });
  return out;
}

describe.skipIf(!existsSync(HELPER))('native LibRaw against WebAssembly (CHB-051)', () => {
  for (const f of files()) {
    for (const mode of ['photo', 'scan'] as const) {
      it(`${f.name}, ${mode}: same info and image`, async () => {
        const wasm = new LibRawDecoder();
        const native = new NativeLibRawDecoder(run);
        const o = mode === 'photo' ? { mode } : { mode, bin: 'cfa' as const };
        const [a, b] = [await wasm.decode(f.bytes, o), await native.decode(f.bytes, o)];
        expect(b.meta).toEqual(a.meta === undefined ? b.meta : { ...a.meta, clipped: b.meta.clipped });
        expect([b.width, b.height, b.channels, b.bits, b.sample]).toEqual([a.width, a.height, a.channels, a.bits, a.sample]);
        const d = diff(a, b);
        console.log(`${f.name} ${mode}: ${a.width}×${a.height}, ${d.differ} of ${d.samples} samples differ, max ${d.max}`);
        // scan mode (the stored sensor data, binned) is identical. Photo mode runs AHD, whose CIELab table is built
        // with powf: Apple's libm and Emscripten's musl round a few entries differently, which flips the
        // interpolation direction of a handful of pixels (measured: 4–28 samples of 73 M, the threads do not matter).
        if (mode === 'scan') expect(d.differ).toBe(0);
        else expect(d.differ / d.samples).toBeLessThan(1e-5);
        if (a.meta.clipped || b.meta.clipped) expect(Buffer.from(b.meta.clipped!).equals(Buffer.from(a.meta.clipped!))).toBe(true);
        expect((await native.probe(f.bytes)).info).toEqual((await wasm.probe(f.bytes)).info);
      }, 120_000);
    }
  }
});
