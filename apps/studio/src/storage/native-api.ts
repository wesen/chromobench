// The native file API (CHB-050): what the Mac app's preload (apps/desktop/src/preload.ts) puts on
// `window.chromobenchNative`. The studio uses it when it is there and the browser's APIs (File System Access, OPFS,
// IndexedDB) when it is not, so the same build runs as a web app and inside the app.
//
// Paths are absolute paths on his disk. The app reads and writes only inside what he chose: files and folders from
// its dialogs, files he dropped, and folders he picked for exports (the grants, kept across restarts). Anything else
// is refused with E_NATIVE_DENIED. This file holds types only: the desktop app imports it for its preload.

export const NATIVE_API_VERSION = 1;

/** A file on disk, as the app lists it. relPath is relative to the folder it was listed from (else the name). */
export interface NativeEntry {
  path: string;
  name: string;
  relPath: string;
  size: number;
  /** ms since the epoch */
  mtime: number;
}

export interface NativeFolder {
  path: string;
  name: string;
}

export interface NativeFileType {
  description: string;
  /** without the dot: ['tif', 'dng'] */
  extensions: string[];
}

export interface NativeApi {
  readonly version: number;
  /** 'darwin', 'win32', 'linux' */
  readonly platform: string;
  /** The app's version (its package.json). */
  readonly appVersion: string;

  /** The open dialog; the chosen files are granted. [] when cancelled. */
  pickFiles(o: { multiple: boolean; types: NativeFileType[] }): Promise<NativeEntry[]>;
  /** The folder dialog; the folder is granted (with everything under it). null when cancelled. */
  pickFolder(o: { purpose: 'scans' | 'exports'; write?: boolean }): Promise<NativeFolder | null>;
  /** The save dialog for one file; the path is granted for writing. null when cancelled. */
  pickSaveFile(o: { suggestedName: string; types?: NativeFileType[] }): Promise<string | null>;

  /** Files in a granted folder down to `depth` levels of subfolders, filtered by extension (lower case), sorted by relPath. */
  listFolder(path: string, o: { depth: number; extensions: string[] }): Promise<NativeEntry[]>;
  /** A granted file's size and time; null when it is gone or no longer granted. */
  stat(path: string): Promise<NativeEntry | null>;
  /** A granted file's bytes. */
  read(path: string): Promise<Uint8Array>;
  /** Whether a path (a file or a folder) is still granted: a library entry from before a restart. */
  granted(path: string): Promise<boolean>;

  /**
   * The path of a File the page received from a drop or an <input type=file>, granted for reading. null for a File
   * that has no path on disk (made in memory). Only the preload can do this: it asks Electron for the File's path, so
   * the page cannot name a path of its own.
   */
  adopt(file: File): Promise<NativeEntry | null>;

  /** Opens a granted path for writing (created or truncated); returns a handle for write/close/abort. */
  openWrite(path: string): Promise<number>;
  write(handle: number, offset: number, bytes: Uint8Array): Promise<void>;
  /** Truncates to `size` and closes. */
  close(handle: number, size: number): Promise<void>;
  /** Closes and deletes the file (an export cancelled or failed). */
  abort(handle: number): Promise<void>;

  /** Shows the file in Finder. */
  reveal(path: string): Promise<void>;

  /**
   * CHB-051: LibRaw 0.22.1 natively on every core (the app's chromobench-libraw helper) on a file's bytes; the reply
   * is what packages/ingest NativeLibRawDecoder reads. Absent when the app has no helper.
   */
  decodeRaw?(bytes: Uint8Array, mode: 'photo' | 'scan' | 'info'): Promise<Uint8Array>;
}

/**
 * An Error from the app arrives as 'E_CODE: message' (Electron's context bridge copies only the message): the same
 * Error with `code` set and the message without it. Other errors are returned as they are.
 */
export function withCode(e: unknown): unknown {
  const m = /^(E_[A-Z_]+): ([\s\S]*)$/.exec(String((e as Error)?.message ?? ''));
  if (!m) return e;
  const out = new Error(m[2]);
  return Object.assign(out, { code: m[1] });
}

let wrapped: { from: NativeApi; api: NativeApi } | null = null;

/** The native API when the studio runs in the app, else null (the browser). ?web forces the browser's way. */
export function nativeApi(): NativeApi | null {
  const n = (globalThis as { chromobenchNative?: NativeApi }).chromobenchNative;
  if (!n || n.version !== NATIVE_API_VERSION) return null;
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('web')) return null;
  if (wrapped?.from !== n) {
    // every call's rejection with its code back (E_NATIVE_DENIED, E_NATIVE_ARG, …)
    const api = { ...n } as Record<string, unknown>;
    for (const [k, v] of Object.entries(n)) {
      if (typeof v === 'function') api[k] = (...a: unknown[]) => Promise.resolve((v as (...x: unknown[]) => unknown)(...a)).catch((e: unknown) => Promise.reject(withCode(e)));
    }
    wrapped = { from: n, api: api as unknown as NativeApi };
  }
  return wrapped.api;
}
