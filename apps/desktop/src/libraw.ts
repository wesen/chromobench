// The native LibRaw helper (CHB-051): chromobench-libraw (apps/desktop/native) run on a file's bytes, its reply
// returned whole. Plain Node (tested without Electron). The engine worker decodes one file at a time; a small pool
// still bounds what a burst of requests can start, and each run has a time limit.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cpus } from 'node:os';

export type RawMode = 'photo' | 'scan' | 'info';

/** The helper: an explicit path (CHROMOBENCH_LIBRAW), else the first of `candidates` that exists; null when none. */
export function findHelper(candidates: readonly (string | undefined)[]): string | null {
  for (const c of candidates) if (c && existsSync(c)) return c;
  return null;
}

export interface LibRawRunner {
  run(bytes: Uint8Array, mode: RawMode): Promise<Uint8Array>;
  readonly running: number;
  readonly queued: number;
}

/** Runs `helper` with at most `parallel` processes at once; each gets OMP_NUM_THREADS = `threads`. */
export function libRawRunner(helper: string, o: { parallel?: number; threads?: number; timeoutMs?: number } = {}): LibRawRunner {
  const parallel = o.parallel ?? 2;
  const threads = o.threads ?? cpus().length;
  const timeoutMs = o.timeoutMs ?? 120_000;
  let running = 0;
  const queue: (() => void)[] = [];
  const slot = (): Promise<void> => (running < parallel ? (running++, Promise.resolve()) : new Promise((ok) => queue.push(() => (running++, ok()))));
  const release = (): void => {
    running--;
    queue.shift()?.();
  };

  const once = (bytes: Uint8Array, mode: RawMode): Promise<Uint8Array> =>
    new Promise((ok, no) => {
      const p = spawn(helper, [mode], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, OMP_NUM_THREADS: String(threads) } });
      const out: Buffer[] = [];
      let size = 0;
      let err = '';
      const timer = setTimeout(() => {
        p.kill('SIGKILL');
        no(Object.assign(new Error(`LibRaw took longer than ${timeoutMs / 1000} s`), { code: 'E_NATIVE_TIMEOUT' }));
      }, timeoutMs);
      p.stdout.on('data', (b: Buffer) => {
        out.push(b);
        size += b.length;
      });
      p.stderr.on('data', (b: Buffer) => void (err += b.toString()));
      p.on('error', (e) => {
        clearTimeout(timer);
        no(Object.assign(e, { code: 'E_NATIVE_SPAWN' }));
      });
      p.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          // one copy into a buffer of its own (the reply goes on to the page)
          const reply = new Uint8Array(size);
          let at = 0;
          for (const b of out) {
            reply.set(b, at);
            at += b.length;
          }
          return ok(reply);
        }
        let message = err.trim() || `exit code ${code}`;
        try {
          message = (JSON.parse(err.trim().split('\n').pop() ?? '') as { message?: string }).message ?? message;
        } catch {
          // not JSON
        }
        no(Object.assign(new Error(`LibRaw: ${message}`), { code: 'E_NATIVE_LIBRAW' }));
      });
      p.stdin.on('error', () => undefined);
      p.stdin.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    });

  return {
    async run(bytes, mode) {
      await slot();
      try {
        return await once(bytes, mode);
      } finally {
        release();
      }
    },
    get running() { return running; },
    get queued() { return queue.length; },
  };
}
