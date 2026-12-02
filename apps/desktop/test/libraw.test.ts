// CHB-051: running the native LibRaw helper — the reply, LibRaw's errors, the time limit, the pool.
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findHelper, libRawRunner } from '../src/libraw.ts';

/** a stand-in helper: a shell script */
function script(body: string): string {
  const d = mkdtempSync(join(tmpdir(), 'chb051-helper-'));
  const p = join(d, 'helper');
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

describe('libRawRunner', () => {
  it('passes the bytes on stdin and the mode as the argument, and returns stdout whole', async () => {
    const r = libRawRunner(script('printf "%s:" "$1"; printf "%s" "$OMP_NUM_THREADS:"; cat'), { threads: 3 });
    const out = await r.run(new TextEncoder().encode('abc'), 'photo');
    expect(new TextDecoder().decode(out)).toBe('photo:3:abc');
    const big = new Uint8Array(5_000_000).fill(7);
    expect((await r.run(big, 'scan')).length).toBe('scan:'.length + 2 + big.length);
  });

  it("reports LibRaw's error line, a crash, and a missing helper with codes", async () => {
    const r = libRawRunner(script('cat >/dev/null; echo \'{"code":-2,"message":"Unsupported file format or not RAW file"}\' >&2; exit 2'));
    await expect(r.run(new Uint8Array([1]), 'photo')).rejects.toMatchObject({ code: 'E_NATIVE_LIBRAW', message: 'LibRaw: Unsupported file format or not RAW file' });
    await expect(libRawRunner(script('cat >/dev/null; kill -9 $$')).run(new Uint8Array([1]), 'photo')).rejects.toMatchObject({ code: 'E_NATIVE_LIBRAW' });
    await expect(libRawRunner('/no/such/helper').run(new Uint8Array([1]), 'photo')).rejects.toMatchObject({ code: 'E_NATIVE_SPAWN' });
  });

  it('kills a run past its time limit', async () => {
    const r = libRawRunner(script('cat >/dev/null; sleep 5'), { timeoutMs: 200 });
    await expect(r.run(new Uint8Array([1]), 'photo')).rejects.toMatchObject({ code: 'E_NATIVE_TIMEOUT' });
  });

  it('runs at most `parallel` helpers at once', async () => {
    const r = libRawRunner(script('cat >/dev/null; sleep 0.3; printf x'), { parallel: 2 });
    const all = [1, 2, 3, 4, 5].map(() => r.run(new Uint8Array([1]), 'info'));
    await new Promise((ok) => setTimeout(ok, 100));
    expect([r.running, r.queued]).toEqual([2, 3]);
    expect((await Promise.all(all)).map((b) => b.length)).toEqual([1, 1, 1, 1, 1]);
    expect([r.running, r.queued]).toEqual([0, 0]);
  });

  it('findHelper takes the first that exists', () => {
    const p = script('true');
    expect(findHelper([undefined, '/no/such', p])).toBe(p);
    expect(findHelper(['/no/such'])).toBeNull();
  });
});
