// What the page may read and write (CHB-050). The studio runs untrusted text (file names, an assistant's answers) in
// its page, so the app does not let the page name any path on his disk: it may reach only what he chose — files and
// folders from the app's dialogs, files he dropped — and write only where he chose in a save or folder dialog. The
// grants are kept in the app's data folder, so his library opens its files again after a restart without asking.
//
// Paths are compared as real paths (symlinks resolved), so a link inside a granted folder cannot lead out of it.

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

export interface Grant {
  /** a real, absolute path */
  path: string;
  kind: 'file' | 'folder';
  write: boolean;
  /** ms since the epoch: the oldest file grants go first when there are too many */
  at: number;
}

/** File grants kept at most (a library of many rolls); folders are few and always kept. */
export const MAX_FILE_GRANTS = 20_000;

/**
 * The real path of `p`; for a path that does not exist yet (a file about to be written), the real path of the nearest
 * existing parent joined with the rest. Throws for a relative path.
 */
export function realish(p: string): string {
  if (!isAbsolute(p)) throw Object.assign(new Error(`not an absolute path: ${p}`), { code: 'E_NATIVE_PATH' });
  const abs = resolve(p);
  const rest: string[] = [];
  let at = abs;
  for (;;) {
    try {
      return rest.length ? join(realpathSync(at), ...rest.reverse()) : realpathSync(at);
    } catch {
      const up = dirname(at);
      if (up === at) return abs;
      rest.push(basename(at));
      at = up;
    }
  }
}

const inside = (p: string, folder: string): boolean => p === folder || p.startsWith(folder.endsWith(sep) ? folder : folder + sep);

export class Grants {
  private list: Grant[] = [];
  private readonly file: string | null;
  private readonly now: () => number;

  /** `file`: where the grants are kept (null: in memory only, for tests). */
  constructor(file: string | null, o: { now?: () => number } = {}) {
    this.file = file;
    this.now = o.now ?? Date.now;
    if (file && existsSync(file)) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as { grants?: unknown };
        if (Array.isArray(raw.grants)) this.list = raw.grants.filter(isGrant);
      } catch {
        // an unreadable file: start empty (he chooses his files again)
      }
    }
  }

  get size(): number { return this.list.length; }
  all(): readonly Grant[] { return this.list; }

  /** Grants `p` (a file or a folder) for reading, or for writing too. Granting again refreshes it. */
  add(p: string, kind: 'file' | 'folder', o: { write?: boolean } = {}): string {
    const path = realish(p);
    const write = !!o.write;
    const i = this.list.findIndex((g) => g.path === path && g.kind === kind);
    if (i >= 0) {
      const g = this.list[i]!;
      this.list.splice(i, 1);
      this.list.push({ ...g, write: g.write || write, at: this.now() });
    } else this.list.push({ path, kind, write, at: this.now() });
    this.trim();
    this.save();
    return path;
  }

  /** Whether the page may read (or write) `p`: a granted file itself, or anything under a granted folder. */
  allows(p: string, mode: 'read' | 'write' = 'read'): boolean {
    let real: string;
    try {
      real = realish(p);
    } catch {
      return false;
    }
    return this.list.some((g) => (mode === 'read' || g.write) && (g.kind === 'file' ? real === g.path : inside(real, g.path)));
  }

  /** Throws E_NATIVE_DENIED unless allowed; returns the real path to use. */
  check(p: string, mode: 'read' | 'write' = 'read'): string {
    if (typeof p !== 'string' || !this.allows(p, mode)) {
      throw Object.assign(new Error(`the app has no ${mode} access to ${String(p)} (choose it in a dialog or drop it on the window)`), { code: 'E_NATIVE_DENIED' });
    }
    return realish(p);
  }

  private trim(): void {
    const files = this.list.filter((g) => g.kind === 'file');
    if (files.length <= MAX_FILE_GRANTS) return;
    const drop = new Set(files.sort((a, b) => a.at - b.at).slice(0, files.length - MAX_FILE_GRANTS));
    this.list = this.list.filter((g) => !drop.has(g));
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, grants: this.list }), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

function isGrant(x: unknown): x is Grant {
  const g = x as Grant;
  return !!g && typeof g.path === 'string' && isAbsolute(g.path) && (g.kind === 'file' || g.kind === 'folder') && typeof g.write === 'boolean' && typeof g.at === 'number';
}
