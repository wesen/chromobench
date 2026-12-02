// CHB-050: listing folders and writing exports in the Mac app.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { entryOf, listFolder, partialOf, Writes } from '../src/fsops.ts';

const tmp = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'chb050-fsops-')));

describe('listFolder', () => {
  it('lists scans by extension (any case), depth levels down, sorted, hidden things skipped', async () => {
    const r = tmp();
    mkdirSync(join(r, 'sub/deeper'), { recursive: true });
    mkdirSync(join(r, '.hidden'));
    for (const f of ['b.TIF', 'a.dng', 'notes.txt', '.DS_Store', '._a.dng', 'sub/c.tiff', 'sub/deeper/d.dng', '.hidden/e.dng']) writeFileSync(join(r, f), 'x');
    const one = await listFolder(r, { depth: 1, extensions: ['tif', 'tiff', '.DNG'] });
    expect(one.map((e) => e.relPath)).toEqual(['a.dng', 'b.TIF', 'sub/c.tiff']);
    expect(one[0]).toMatchObject({ path: join(r, 'a.dng'), name: 'a.dng', size: 1 });
    expect((await listFolder(r, { depth: 0, extensions: ['dng'] })).map((e) => e.relPath)).toEqual(['a.dng']);
    expect((await listFolder(r, { depth: 2, extensions: ['dng'] })).map((e) => e.relPath)).toEqual(['a.dng', 'sub/deeper/d.dng']);
    expect(await listFolder(join(r, 'missing'), { depth: 1, extensions: ['dng'] })).toEqual([]);
  });

  it('follows a linked file but not a linked folder', async () => {
    const r = tmp();
    mkdirSync(join(r, 'elsewhere'));
    writeFileSync(join(r, 'elsewhere/x.dng'), 'x');
    mkdirSync(join(r, 'roll'));
    symlinkSync(join(r, 'elsewhere/x.dng'), join(r, 'roll/link.dng'));
    symlinkSync(join(r, 'elsewhere'), join(r, 'roll/linkdir'));
    expect((await listFolder(join(r, 'roll'), { depth: 3, extensions: ['dng'] })).map((e) => e.relPath)).toEqual(['link.dng']);
  });

  it('entryOf: a file, not a folder or nothing', async () => {
    const r = tmp();
    writeFileSync(join(r, 'f.tif'), 'abc');
    expect(await entryOf(join(r, 'f.tif'))).toMatchObject({ name: 'f.tif', relPath: 'f.tif', size: 3 });
    expect(await entryOf(r)).toBeNull();
    expect(await entryOf(join(r, 'none'))).toBeNull();
  });
});

describe('Writes', () => {
  it('writes bands and patches into a hidden partial file, then renames it onto the target', async () => {
    const r = tmp();
    const target = join(r, 'out.tif');
    const w = new Writes();
    const h = await w.begin(target, 7);
    await w.write(h, 0, new Uint8Array([1, 2, 3, 4]));
    await w.write(h, 4, new Uint8Array([5, 6]));
    await w.write(h, 1, new Uint8Array([9]));
    expect(existsSync(target)).toBe(false);
    expect(w.partialPath(h)).toMatch(/\/\.out\.tif\.[0-9a-f]{12}\.chromobench-partial$/);
    expect(existsSync(w.partialPath(h))).toBe(true);
    // a longer write earlier is cut to the size given at close
    await w.write(h, 6, new Uint8Array([0, 0, 0]));
    expect(await w.finish(h, 6)).toBe(target);
    expect([...readFileSync(target)]).toEqual([1, 9, 3, 4, 5, 6]);
    expect(readdirSync(r)).toEqual(['out.tif']);
    expect(w.count).toBe(0);
    await expect(w.write(h, 0, new Uint8Array([1]))).rejects.toThrow(/no open write/);
  });

  it('abort deletes the partial file and leaves an existing target alone', async () => {
    const r = tmp();
    const target = join(r, 'keep.png');
    writeFileSync(target, 'old');
    const w = new Writes();
    const h = await w.begin(target);
    await w.write(h, 0, new Uint8Array([1, 2]));
    await w.abort(h);
    await w.abort(h);
    expect(readFileSync(target, 'utf8')).toBe('old');
    expect(readdirSync(r)).toEqual(['keep.png']);
  });

  it('never follows a symlink or reuses a file under a partial name (a planted link cannot truncate another file)', async () => {
    const r = tmp();
    const outside = join(tmp(), 'precious.txt');
    writeFileSync(outside, 'keep me');
    const target = join(r, 'out.tif');
    // links planted under the old fixed partial name and under a guessed tagged name
    symlinkSync(outside, join(r, '.out.tif.chromobench-partial'));
    symlinkSync(outside, partialOf(target, 'aaaaaaaaaaaa'));
    const w = new Writes();
    const h = await w.begin(target);
    expect(w.partialPath(h)).not.toBe(partialOf(target, 'aaaaaaaaaaaa'));
    await w.write(h, 0, new Uint8Array([1, 2, 3]));
    await w.finish(h, 3);
    expect(readFileSync(outside, 'utf8')).toBe('keep me');
    expect([...readFileSync(target)]).toEqual([1, 2, 3]);
    expect(lstatSync(join(r, '.out.tif.chromobench-partial')).isSymbolicLink()).toBe(true);
  });

  it('a failed finish (the target is a folder) deletes the partial file and leaves nothing open', async () => {
    const r = tmp();
    const target = join(r, 'out.tif');
    mkdirSync(join(target, 'inside'), { recursive: true });
    const w = new Writes();
    const h = await w.begin(target);
    await w.write(h, 0, new Uint8Array([1, 2, 3]));
    const partial = w.partialPath(h);
    await expect(w.finish(h, 3)).rejects.toThrow();
    expect(existsSync(partial)).toBe(false);
    expect(readdirSync(r)).toEqual(['out.tif']);
    expect(w.count).toBe(0);
    await w.abort(h); // nothing left to abort
  });

  it('abortAll ends one owner\'s writes (a window closed) and refuses bad offsets', async () => {
    const r = tmp();
    const w = new Writes();
    const a = await w.begin(join(r, 'a.tif'), 1);
    const b = await w.begin(join(r, 'b.tif'), 2);
    await expect(w.write(a, -1, new Uint8Array([1]))).rejects.toThrow(/bad offset/);
    await w.abortAll(1);
    expect(w.count).toBe(1);
    await w.finish(b, 0);
    expect(readdirSync(r)).toEqual(['b.tif']);
  });
});
