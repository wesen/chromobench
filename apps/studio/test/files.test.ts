// CHB-050: the studio's file host in the Mac app (nativeFiles over a fake native API) and the export sink to disk.
import { describe, expect, it } from 'vitest';
import { browserFiles, nativeFiles } from '../src/storage/files.ts';
import { isNativeFile, isNativeFolder, type PickedFile } from '../src/storage/fsa.ts';
import { NATIVE_API_VERSION, nativeApi, withCode, type NativeApi, type NativeEntry } from '../src/storage/native-api.ts';
import { joinPath, NativeSink } from '../src/storage/native-sink.ts';

const entry = (path: string, relPath = path.split('/').pop()!): NativeEntry => ({ path, name: path.split('/').pop()!, relPath, size: 3, mtime: 1_700_000_000_000 });

/** A native API over an in-memory disk; records the calls. */
function fakeApi(disk: Record<string, Uint8Array>, o: { adopt?: (f: File) => NativeEntry | null } = {}) {
  const calls: string[] = [];
  const written = new Map<number, { path: string; bytes: number[]; closed?: number; aborted?: boolean }>();
  let next = 1;
  const api: NativeApi = {
    version: NATIVE_API_VERSION,
    platform: 'darwin',
    appVersion: '0.1.0',
    pickFiles: async (q) => (calls.push(`pickFiles ${q.multiple} ${q.types[0]!.extensions.includes('dng')}`), [entry('/p/a.dng'), entry('/p/notes.txt')]),
    pickFolder: async (q) => (calls.push(`pickFolder ${q.purpose}`), { path: '/p/roll', name: 'roll' }),
    pickSaveFile: async () => '/out/x.tif',
    listFolder: async (path, q) => (calls.push(`list ${path} ${q.depth}`), [entry('/p/roll/1.tif', '1.tif'), entry('/p/roll/sub/2.dng', 'sub/2.dng')]),
    stat: async (path) => (disk[path] ? entry(path) : null),
    read: async (path) => {
      calls.push(`read ${path}`);
      const b = disk[path];
      if (!b) throw Object.assign(new Error('denied'), { code: 'E_NATIVE_DENIED' });
      return b;
    },
    granted: async (path) => path === '/p/roll',
    adopt: async (f) => o.adopt?.(f) ?? null,
    openWrite: async (path) => (written.set(next, { path, bytes: [] }), next++),
    write: async (h, offset, bytes) => {
      const w = written.get(h)!;
      for (let i = 0; i < bytes.length; i++) w.bytes[offset + i] = bytes[i]!;
    },
    close: async (h, size) => void (written.get(h)!.closed = size),
    abort: async (h) => void (written.get(h)!.aborted = true),
    reveal: async () => undefined,
  };
  return { api, calls, written };
}

const text = async (p: PickedFile): Promise<string> => new TextDecoder().decode(await (await p.file()).arrayBuffer());

describe('nativeFiles (CHB-050)', () => {
  it('opens files from the app dialog, keeps only scans, and reads them by path', async () => {
    const { api, calls } = fakeApi({ '/p/a.dng': new TextEncoder().encode('raw') });
    const files = nativeFiles(api);
    expect(files.kind).toBe('native');
    expect(files.canPickFiles && files.canPickFolder).toBe(true);
    const picked = await files.pickFiles(true);
    expect(picked.map((p) => p.name)).toEqual(['a.dng']);
    expect(picked[0]!.ref).toEqual({ native: '/p/a.dng' });
    expect(await text(picked[0]!)).toBe('raw');
    expect(calls).toEqual(['pickFiles true true', 'read /p/a.dng']);
  });

  it('lists a picked folder one level down and reconnects it through its grant', async () => {
    const { api, calls } = fakeApi({});
    const files = nativeFiles(api);
    const dir = (await files.pickFolder())!;
    expect(isNativeFolder(dir)).toBe(true);
    expect(files.folderName(dir)).toBe('roll');
    expect(await files.reconnectFolder(dir)).toBe(true);
    expect((await files.listScans(dir)).map((p) => p.relPath)).toEqual(['1.tif', 'sub/2.dng']);
    expect(calls).toContain('list /p/roll 1');
    expect(await files.reconnectFolder({ nativeFolder: '/elsewhere', name: 'x' })).toBe(false);
  });

  it('reopens a library file by its path without asking, and gives up on a missing file or a browser handle', async () => {
    const { api } = fakeApi({ '/p/a.dng': new Uint8Array([1, 2, 3]) });
    const files = nativeFiles(api);
    const again = await files.reopen({ native: '/p/a.dng' });
    expect(again?.map((p) => p.name)).toEqual(['a.dng']);
    expect(await files.reopen({ native: '/p/gone.dng' })).toBeNull();
    expect(await files.reopen({ kind: 'file', name: 'h.dng' } as unknown as FileSystemFileHandle)).toBeNull();
  });

  it('adopts dropped files by path, and opens a file without a path for this session only', async () => {
    const { api } = fakeApi({}, { adopt: (f) => (f.name === 'on-disk.tif' ? entry('/d/on-disk.tif') : null) });
    const files = nativeFiles(api);
    const list = [new File(['x'], 'on-disk.tif'), new File(['y'], 'memory.dng'), new File(['z'], 'readme.txt')];
    const got = await files.fromInput(list);
    expect(got.map((p) => p.name)).toEqual(['memory.dng', 'on-disk.tif']);
    expect(isNativeFile(got[1]!.ref)).toBe(true);
    expect(got[0]!.ref).toBeUndefined();
    expect(await text(got[0]!)).toBe('y');
  });
});

describe('browserFiles keeps the web app as it was', () => {
  it('has no pickers in Node, opens <input> files without references, and refuses app paths', async () => {
    const files = browserFiles();
    expect(files.kind).toBe('browser');
    expect(files.canPickFiles).toBe(false);
    expect(files.canPickFolder).toBe(false);
    const got = await files.fromInput([new File(['a'], 'b.tif'), new File(['c'], 'd.txt')]);
    expect(got.map((p) => [p.name, p.ref])).toEqual([['b.tif', undefined]]);
    expect(await files.reopen({ native: '/p/a.dng' })).toBeNull();
    expect(await files.reconnectFolder({ nativeFolder: '/p', name: 'p' })).toBe(false);
  });
});

describe('NativeSink (CHB-050)', () => {
  it('writes bands in order, patches with writeAt, and closes at the written size', async () => {
    const { api, written } = fakeApi({});
    const s = await NativeSink.open(api, '/out/x.tif');
    await s.write(new Uint8Array([1, 2, 3]));
    await s.write(new Uint8Array([4, 5]));
    await s.writeAt(1, new Uint8Array([9]));
    await expect(s.writeAt(4, new Uint8Array([7, 7]))).rejects.toThrow(/past the end/);
    expect(s.size).toBe(5);
    await s.close();
    await s.close();
    const w = [...written.values()][0]!;
    expect(w).toEqual({ path: '/out/x.tif', bytes: [1, 9, 3, 4, 5], closed: 5 });
  });

  it('aborts once and not after closing', async () => {
    const { api, written } = fakeApi({});
    const s = await NativeSink.open(api, '/out/y.png');
    await s.write(new Uint8Array([1]));
    await s.abort();
    await s.abort();
    expect([...written.values()][0]!.aborted).toBe(true);
    expect(joinPath('/out/', 'f.tif')).toBe('/out/f.tif');
  });
});

describe('nativeApi (CHB-050)', () => {
  it('is null in the browser, and gives the app\'s errors their codes back', async () => {
    expect(nativeApi()).toBeNull();
    const g = globalThis as { chromobenchNative?: unknown };
    const { api } = fakeApi({});
    g.chromobenchNative = { ...api, read: async () => { throw new Error('E_NATIVE_DENIED: no read access to /etc/hosts'); } };
    try {
      const n = nativeApi()!;
      expect(n.platform).toBe('darwin');
      expect(nativeApi()).toBe(n);
      const e = (await n.read('/etc/hosts').then(() => null, (x: unknown) => x)) as Error & { code?: string };
      expect([e.code, e.message]).toEqual(['E_NATIVE_DENIED', 'no read access to /etc/hosts']);
      g.chromobenchNative = { ...api, version: 99 };
      expect(nativeApi()).toBeNull();
    } finally {
      delete g.chromobenchNative;
    }
    const plain = new Error('plain');
    expect(withCode(plain)).toBe(plain);
  });
});
