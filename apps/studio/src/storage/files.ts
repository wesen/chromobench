// Where files come from (CHB-050): one interface over the browser (File System Access API where Chromium has it, the
// page's <input type=file> elsewhere; the library keeps file handles in IndexedDB) and the Mac app (native dialogs,
// paths on disk, no permission prompts after a restart). main.ts asks this, never the APIs underneath.

import { fromFileList, fromHandles, hasDirectoryPicker, hasFilePicker, isNativeFile, isNativeFolder, isScan, listScans, pickDirectory, pickFiles, reconnect, SCAN_EXTENSIONS, type FileRef, type FolderRef, type PickedFile } from './fsa.ts';
import type { NativeApi, NativeEntry } from './native-api.ts';

export interface FilesHost {
  readonly kind: 'browser' | 'native';
  /** Files come from a dialog of the host (else from the page's <input type=file>). */
  readonly canPickFiles: boolean;
  /** Folders come from a dialog of the host (else from <input webkitdirectory>, without a lasting folder). */
  readonly canPickFolder: boolean;
  /** Throws on failure; [] when he cancels. */
  pickFiles(multiple: boolean): Promise<PickedFile[]>;
  /** null when he cancels. */
  pickFolder(): Promise<FolderRef | null>;
  folderName(f: FolderRef): string;
  /** Access to a folder kept from before (the browser asks again, which needs a click); false when there is none. */
  reconnectFolder(f: FolderRef): Promise<boolean>;
  /** The scans in a folder and one level of subfolders, sorted by path. */
  listScans(f: FolderRef): Promise<PickedFile[]>;
  /** A library file read again from its kept reference; null when it cannot be (he locates the file). */
  reopen(ref: FileRef): Promise<PickedFile[] | null>;
  /**
   * The files of a drop, with references the library can keep where the host gives them. Call it inside the drop
   * event: the browser's handles are reachable only until the event returns, so this takes them before it awaits.
   */
  fromDrop(dt: DataTransfer): Promise<PickedFile[]>;
  /** The files of an <input type=file>. */
  fromInput(list: FileList | File[]): Promise<PickedFile[]>;
}

type HandleItem = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };

/** The browser: File System Access where it exists (Chromium), plain files elsewhere. */
export function browserFiles(): FilesHost {
  return {
    kind: 'browser',
    get canPickFiles() { return hasFilePicker(); },
    get canPickFolder() { return hasDirectoryPicker(); },
    pickFiles: async (multiple) => {
      try {
        return await pickFiles(multiple);
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return [];
        throw e;
      }
    },
    pickFolder: async () => {
      try {
        return await pickDirectory();
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return null;
        throw e;
      }
    },
    folderName: (f) => f.name,
    reconnectFolder: async (f) => !isNativeFolder(f) && reconnect(f),
    listScans: async (f) => (isNativeFolder(f) ? [] : listScans(f)),
    reopen: async (ref) => {
      if (isNativeFile(ref)) return null;
      return (await reconnect(ref).catch(() => false)) ? fromHandles([ref]) : null;
    },
    fromDrop: (dt) => {
      // synchronously, inside the event: the items' handles (Chromium) and the files
      const items = [...dt.items].filter((i) => i.kind === 'file');
      const handles = items.map((i) => (i as HandleItem).getAsFileSystemHandle?.() ?? Promise.resolve(null));
      const files = fromFileList(dt.files);
      return Promise.all(handles).then((hs) => {
        const byName = new Map(hs.filter((h): h is FileSystemFileHandle => h?.kind === 'file').map((h) => [h.name, h]));
        return files.map((f) => ({ ...f, ...(byName.get(f.name) ? { ref: byName.get(f.name)! } : {}) }));
      });
    },
    fromInput: async (list) => fromFileList(list),
  };
}

/** A PickedFile for a file the app listed: read through the app, kept by its path. */
export function nativePicked(api: NativeApi, e: NativeEntry): PickedFile {
  return {
    name: e.name,
    relPath: e.relPath,
    size: e.size,
    lastModified: e.mtime,
    file: async () => new File([(await api.read(e.path)) as Uint8Array<ArrayBuffer>], e.name, { lastModified: e.mtime }),
    ref: { native: e.path },
  };
}

const SCAN_TYPES = () => [{ description: 'Photos and scans', extensions: [...SCAN_EXTENSIONS] }];
const byPath = (a: PickedFile, b: PickedFile): number => a.relPath.localeCompare(b.relPath);

/** The Mac app: its dialogs, paths on disk. */
export function nativeFiles(api: NativeApi): FilesHost {
  const pick = (e: NativeEntry): PickedFile => nativePicked(api, e);
  /** Files the page got as File objects (a drop, an input): adopted by the app when they are on disk. */
  const adopt = async (list: File[]): Promise<PickedFile[]> => {
    const plain = new Map(fromFileList(list).map((p) => [p.relPath, p]));
    const out: PickedFile[] = [];
    for (const f of list) {
      if (!isScan(f.name)) continue;
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const e = await api.adopt(f).catch(() => null);
      // a File with no path (made in memory, a test's setInputFiles from a buffer) opens without a lasting reference
      out.push(e ? { ...pick(e), relPath: rel } : plain.get(rel)!);
    }
    return out.sort(byPath);
  };
  return {
    kind: 'native',
    canPickFiles: true,
    canPickFolder: true,
    pickFiles: async (multiple) => (await api.pickFiles({ multiple, types: SCAN_TYPES() })).filter((e) => isScan(e.name)).map(pick),
    pickFolder: async () => {
      const f = await api.pickFolder({ purpose: 'scans' });
      return f ? { nativeFolder: f.path, name: f.name } : null;
    },
    folderName: (f) => f.name,
    reconnectFolder: async (f) => isNativeFolder(f) && api.granted(f.nativeFolder),
    listScans: async (f) => {
      if (!isNativeFolder(f)) return [];
      return (await api.listFolder(f.nativeFolder, { depth: 1, extensions: [...SCAN_EXTENSIONS] })).map(pick);
    },
    reopen: async (ref) => {
      // a handle from the browser cannot be in the app's library (another origin); a path is read if it is still there
      if (!isNativeFile(ref)) return null;
      const e = await api.stat(ref.native).catch(() => null);
      return e ? [pick(e)] : null;
    },
    fromDrop: (dt) => adopt([...dt.files]),
    fromInput: (list) => adopt([...list]),
  };
}
