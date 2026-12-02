// CHB-050: what the Mac app's page may read and write.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Grants, MAX_FILE_GRANTS, realish } from '../src/grants.ts';

/** a temp tree: roll/{a.dng,sub/b.tif}, other/secret.txt, roll/out -> other (a link out of the folder) */
function tree() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chb050-grants-')));
  mkdirSync(join(root, 'roll/sub'), { recursive: true });
  mkdirSync(join(root, 'other'));
  writeFileSync(join(root, 'roll/a.dng'), 'a');
  writeFileSync(join(root, 'roll/sub/b.tif'), 'b');
  writeFileSync(join(root, 'other/secret.txt'), 's');
  symlinkSync(join(root, 'other'), join(root, 'roll/out'));
  return root;
}

describe('Grants', () => {
  it('a file grant covers that file only', () => {
    const r = tree();
    const g = new Grants(null);
    g.add(join(r, 'roll/a.dng'), 'file');
    expect(g.allows(join(r, 'roll/a.dng'))).toBe(true);
    expect(g.allows(join(r, 'roll/sub/b.tif'))).toBe(false);
    expect(g.allows(join(r, 'roll'))).toBe(false);
    expect(g.allows(join(r, 'roll/a.dng'), 'write')).toBe(false);
  });

  it('a folder grant covers everything under it, not its siblings, and not through .. or a symlink out', () => {
    const r = tree();
    const g = new Grants(null);
    g.add(join(r, 'roll'), 'folder');
    expect(g.allows(join(r, 'roll/sub/b.tif'))).toBe(true);
    expect(g.allows(join(r, 'roll'))).toBe(true);
    expect(g.allows(join(r, 'roll/../other/secret.txt'))).toBe(false);
    expect(g.allows(join(r, 'roll/out/secret.txt'))).toBe(false);
    // a sibling whose name starts with the folder's
    mkdirSync(join(r, 'roll2'));
    writeFileSync(join(r, 'roll2/x.tif'), 'x');
    expect(g.allows(join(r, 'roll2/x.tif'))).toBe(false);
  });

  it('writing needs a write grant; a file not yet written is covered by its folder', () => {
    const r = tree();
    const g = new Grants(null);
    g.add(join(r, 'roll'), 'folder');
    expect(g.allows(join(r, 'roll/new.tif'), 'write')).toBe(false);
    g.add(join(r, 'other'), 'folder', { write: true });
    expect(g.allows(join(r, 'other/new/deeper.tif'), 'write')).toBe(true);
    expect(() => g.check(join(r, 'roll/new.tif'), 'write')).toThrow(/no write access/);
    try {
      g.check('/etc/hosts');
    } catch (e) {
      expect((e as { code?: string }).code).toBe('E_NATIVE_DENIED');
    }
  });

  it('refuses relative paths and non-strings', () => {
    const g = new Grants(null);
    expect(() => realish('roll/a.dng')).toThrow(/absolute/);
    expect(g.allows('roll/a.dng')).toBe(false);
    expect(() => g.check(42 as unknown as string)).toThrow(/no read access/);
  });

  it('keeps the grants across restarts in a file, and ignores a broken one', () => {
    const r = tree();
    const file = join(r, 'data/grants.json');
    const g = new Grants(file);
    g.add(join(r, 'roll/a.dng'), 'file');
    g.add(join(r, 'other'), 'folder', { write: true });
    const again = new Grants(file);
    expect(again.allows(join(r, 'roll/a.dng'))).toBe(true);
    expect(again.allows(join(r, 'other/x.tif'), 'write')).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(1);
    writeFileSync(file, '{not json');
    expect(new Grants(file).size).toBe(0);
  });

  it('granting again refreshes and widens; old file grants go first past the cap', () => {
    const r = tree();
    let t = 0;
    const g = new Grants(null, { now: () => ++t });
    g.add(join(r, 'roll/a.dng'), 'file');
    g.add(join(r, 'roll/a.dng'), 'file', { write: true });
    expect(g.size).toBe(1);
    expect(g.allows(join(r, 'roll/a.dng'), 'write')).toBe(true);
    g.add(join(r, 'roll'), 'folder');
    for (let i = 0; i < MAX_FILE_GRANTS; i++) g.add(join(r, `f${i}.tif`), 'file');
    expect(g.all().filter((x) => x.kind === 'file').length).toBe(MAX_FILE_GRANTS);
    expect(g.all().some((x) => x.path === join(r, 'roll/a.dng'))).toBe(false);
    expect(g.allows(join(r, 'roll/a.dng'))).toBe(true); // still through the folder
  });
});
