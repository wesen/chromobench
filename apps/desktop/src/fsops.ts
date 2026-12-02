// The file operations behind the native API (CHB-050): listing a folder, a file's entry, and banded writing. Plain
// Node, no Electron, so they are tested directly; main.ts checks the grants before calling any of these.
//
// Writing goes to a hidden partial file beside the target ('.name.<random>.chromobench-partial') and is renamed onto
// the target on close: a cancelled or failed export never destroys an existing file of that name. The partial file is
// created new (O_EXCL, O_NOFOLLOW) under a random name, so nothing already in the folder (a symlink planted under the
// name, a stale partial) can redirect the write outside the granted target.

import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';

export interface Entry {
  path: string;
  name: string;
  relPath: string;
  size: number;
  mtime: number;
}

const extOf = (name: string): string => extname(name).slice(1).toLowerCase();

/** A file's entry; null when it is not a regular file. */
export async function entryOf(path: string, relPath = basename(path)): Promise<Entry | null> {
  try {
    const s = await stat(path);
    return s.isFile() ? { path, name: basename(path), relPath, size: s.size, mtime: Math.round(s.mtimeMs) } : null;
  } catch {
    return null;
  }
}

/**
 * Files in `root` and `depth` levels of subfolders whose extension is one of `extensions` (lower case, no dot), sorted
 * by relPath. Hidden files and folders (a leading dot) are skipped, as Finder does; so are symlinks to folders (a
 * loop cannot run forever).
 */
export async function listFolder(root: string, o: { depth: number; extensions: readonly string[] }): Promise<Entry[]> {
  const want = new Set(o.extensions.map((e) => e.toLowerCase().replace(/^\./, '')));
  const out: Entry[] = [];
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    let items;
    try {
      items = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of items) {
      if (d.name.startsWith('.')) continue;
      const path = join(dir, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (depth > 0) await walk(path, r, depth - 1);
      } else if ((d.isFile() || d.isSymbolicLink()) && want.has(extOf(d.name))) {
        const e = await entryOf(path, r);
        if (e) out.push(e);
      }
    }
  };
  await walk(root, '', Math.max(0, Math.floor(o.depth)));
  return out.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

/** A partial file a write goes to before it becomes `target` (`tag`: random per write). */
export const partialOf = (target: string, tag: string): string => join(dirname(target), `.${basename(target)}.${tag}.chromobench-partial`);

/** create only: fails when anything exists under the name, a symlink included */
const CREATE_NEW = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;

interface Open {
  target: string;
  partial: string;
  fh: FileHandle;
  owner: number;
}

/** Open writes by handle. `owner` (a webContents id) lets the app abort a window's writes when it closes. */
export class Writes {
  private next = 1;
  private readonly open = new Map<number, Open>();

  get count(): number { return this.open.size; }

  async begin(target: string, owner = 0): Promise<number> {
    const partial = partialOf(target, randomBytes(6).toString('hex'));
    const fh = await open(partial, CREATE_NEW, 0o644);
    const h = this.next++;
    this.open.set(h, { target, partial, fh, owner });
    return h;
  }

  private get(h: number): Open {
    const o = this.open.get(h);
    if (!o) throw Object.assign(new Error(`no open write ${h}`), { code: 'E_NATIVE_HANDLE' });
    return o;
  }

  async write(h: number, offset: number, bytes: Uint8Array): Promise<void> {
    if (!Number.isSafeInteger(offset) || offset < 0) throw Object.assign(new Error(`bad offset ${offset}`), { code: 'E_NATIVE_ARG' });
    const o = this.get(h);
    let done = 0;
    while (done < bytes.length) {
      const { bytesWritten } = await o.fh.write(bytes, done, bytes.length - done, offset + done);
      if (bytesWritten <= 0) throw Object.assign(new Error('short write'), { code: 'E_NATIVE_IO' });
      done += bytesWritten;
    }
  }

  /** The partial file of an open write (tests). */
  partialPath(h: number): string {
    return this.get(h).partial;
  }

  /**
   * Truncates to `size`, closes, and moves the partial file onto the target. When any of that fails (the target is a
   * folder, the disk is full) the partial file is deleted before the error is thrown: the handle is gone either way.
   */
  async finish(h: number, size: number): Promise<string> {
    const o = this.get(h);
    this.open.delete(h);
    try {
      try {
        await o.fh.truncate(size);
        await o.fh.sync();
      } finally {
        await o.fh.close();
      }
      await rename(o.partial, o.target);
    } catch (e) {
      await rm(o.partial, { force: true }).catch(() => undefined);
      throw e;
    }
    return o.target;
  }

  /** Closes and deletes the partial file; the target is untouched. */
  async abort(h: number): Promise<void> {
    const o = this.open.get(h);
    if (!o) return;
    this.open.delete(h);
    try {
      await o.fh.close();
    } finally {
      await rm(o.partial, { force: true });
    }
  }

  /** Aborts every write of one owner (its window closed) or of all. */
  async abortAll(owner?: number): Promise<void> {
    const hs = [...this.open].filter(([, o]) => owner === undefined || o.owner === owner).map(([h]) => h);
    await Promise.all(hs.map((h) => this.abort(h)));
  }
}
