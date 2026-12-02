// Where opening and exporting a file spends its time on the CPU (the decode the engine worker runs). A bench: runs
// only with BENCH=1 and the owner's private files (CHROMOBENCH_PRIVATE, default .playwright-mcp). Prints stage times
// and the functions with the most self time (a CPU profile through node:inspector). Names no file.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { LibRawDecoder } from '@chromobench/ingest';
import { decodePhoto, decodePixels, decodeScan } from '../src/host/decode.ts';

const PRIVATE = process.env['CHROMOBENCH_PRIVATE'] ?? join(import.meta.dirname, '../../../.playwright-mcp');
const first = (dir: string, re: RegExp, pick: (fs: string[]) => string | undefined = (fs) => fs[0]): string | null => {
  const d = join(PRIVATE, dir);
  if (!existsSync(d)) return null;
  const f = pick(readdirSync(d).filter((x) => re.test(x)).sort());
  return f ? join(d, f) : null;
};
const NEF = first('photos', /\.nef$/i);
const SCAN = first('scans', /\.dng$/i, (fs) => fs.map((f) => join(PRIVATE, 'scans', f)).sort((a, b) => readFileSync(b).length - readFileSync(a).length)[0]?.split('/').pop());

interface Node { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; hitCount?: number; children?: number[] }
async function profiled<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const s = new Session();
  s.connect();
  await s.post('Profiler.enable');
  await s.post('Profiler.setSamplingInterval', { interval: 500 });
  await s.post('Profiler.start');
  const t0 = performance.now();
  const r = await fn();
  const ms = performance.now() - t0;
  const { profile } = (await s.post('Profiler.stop')) as { profile: { nodes: Node[]; samples: number[]; timeDeltas: number[] } };
  s.disconnect();
  const self = new Map<number, number>();
  profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000));
  const byFn = new Map<string, number>();
  for (const n of profile.nodes) {
    const t = self.get(n.id) ?? 0;
    if (!t) continue;
    const f = n.callFrame;
    const where = f.url ? `${f.url.split('/').slice(-2).join('/')}:${f.lineNumber + 1}` : '(native)';
    const k = `${f.functionName || '(anonymous)'} ${where}`;
    byFn.set(k, (byFn.get(k) ?? 0) + t);
  }
  const top = [...byFn].sort((a, b) => b[1] - a[1]).slice(0, 12);
  console.log(`\n== ${label}: ${ms.toFixed(0)} ms\n${top.map(([k, t]) => `  ${t.toFixed(0).padStart(6)} ms  ${k}`).join('\n')}`);
  return r;
}

describe.skipIf(!process.env['BENCH'] || !NEF)('decode bench (BENCH=1, private files)', () => {
  it('cold start: what loading LibRaw costs before the first decode (run first: a fresh module)', async () => {
    const bytes = new Uint8Array(readFileSync(NEF!));
    let t = performance.now();
    await LibRawDecoder.version();
    const load = performance.now() - t;
    const raw = new LibRawDecoder();
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      t = performance.now();
      await decodePhoto(bytes, String(i).repeat(64), 'x.nef', { long: 4000, raw, analysisLong: 640 });
      times.push(performance.now() - t);
    }
    console.log(`cold: LibRaw load ${load.toFixed(0)} ms; decodePhoto 4000 #1 ${times[0]!.toFixed(0)} ms, #2 ${times[1]!.toFixed(0)} ms, #3 ${times[2]!.toFixed(0)} ms`);
  }, 600_000);

  it('camera RAW: open (working 4000 + analysis 640) and export decode (full size)', async () => {
    const raw = new LibRawDecoder();
    const bytes = new Uint8Array(readFileSync(NEF!));
    console.log(`camera RAW ${(bytes.length / 1e6).toFixed(1)} MB`);
    let t = performance.now();
    const h = await crypto.subtle.digest('SHA-256', bytes);
    console.log(`sha256: ${(performance.now() - t).toFixed(0)} ms (${new Uint8Array(h)[0]})`);
    await profiled('warm-up decodePhoto long 1024 (wasm compile)', () => decodePhoto(bytes, 'a'.repeat(64), 'x.nef', { long: 1024, raw }));
    const d = await profiled('open: decodePhoto long 4000 + analysis 640', () => decodePhoto(bytes, 'b'.repeat(64), 'x.nef', { long: 4000, raw, analysisLong: 640 }));
    console.log(`  working ${d.info.width}×${d.info.height}`);
    const p = await profiled('export: decodePixels long 0 (full size)', () => decodePixels(bytes, 'c'.repeat(64), 'c'.repeat(64), 'x.nef', 'photo', { long: 0, raw }));
    console.log(`  export ${p.info.width}×${p.info.height}`);
    t = performance.now();
    await raw.decode(bytes, { mode: 'photo' });
    console.log(`LibRaw decode alone (photo, AHD): ${(performance.now() - t).toFixed(0)} ms`);
  }, 600_000);

  it.skipIf(!SCAN)('scanner DNG: open as a negative (working 4000 + analysis 640)', async () => {
    const raw = new LibRawDecoder();
    const bytes = new Uint8Array(readFileSync(SCAN!));
    console.log(`scan ${(bytes.length / 1e6).toFixed(1)} MB`);
    const roll = new Map();
    await profiled('open: decodeScan long 4000 + analysis 640, no dust', () => decodeScan(bytes, 'd'.repeat(64), 'x.dng', { long: 4000, dust: false, roll, raw, analysisLong: 640 }));
    const d = await profiled('open: decodeScan long 4000 + analysis 640, dust', () => decodeScan(bytes, 'e'.repeat(64), 'x.dng', { long: 4000, dust: true, roll: new Map(), raw, analysisLong: 640 }));
    // a digest of what dust detection found (to compare implementations): count and a hash of the spots
    const spots = JSON.stringify(d.dust ?? null);
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(spots)));
    console.log(`  dust: ${(d.dust as unknown[] | undefined)?.length ?? 0} spots, digest ${[...h.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')}`);
  }, 600_000);
});
