// The preload (CHB-050): puts the native API on window.chromobenchNative for the studio. Only these functions cross
// into the page; ipcRenderer does not. A sandboxed preload is one CommonJS file (scripts/build.ts bundles it).

import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { NATIVE_API_VERSION, type NativeApi, type NativeEntry, type NativeFileType, type NativeFolder } from '../../studio/src/storage/native-api.ts';

/**
 * Errors cross IPC as "Error invoking remote method 'ch': Error: CODE: message". The context bridge copies only an
 * Error's message into the page, so the page gets 'CODE: message' and nativeApi() (native-api.ts) puts the code back.
 */
async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    throw new Error(/^E_[A-Z_]+: /.test(msg) ? msg : `E_NATIVE: ${msg}`);
  }
}

const info = (ipcRenderer.sendSync('app:info') ?? null) as { version: string; platform: string; nativeRaw?: boolean } | null;

if (info) {
  const api: NativeApi = {
    version: NATIVE_API_VERSION,
    platform: info.platform,
    appVersion: info.version,
    pickFiles: (o: { multiple: boolean; types: NativeFileType[] }) => call<NativeEntry[]>('fs:pickFiles', o),
    pickFolder: (o: { purpose: 'scans' | 'exports'; write?: boolean }) => call<NativeFolder | null>('fs:pickFolder', o),
    pickSaveFile: (o: { suggestedName: string; types?: NativeFileType[] }) => call<string | null>('fs:pickSaveFile', o),
    listFolder: (path: string, o: { depth: number; extensions: string[] }) => call<NativeEntry[]>('fs:listFolder', path, o),
    stat: (path: string) => call<NativeEntry | null>('fs:stat', path),
    read: (path: string) => call<Uint8Array>('fs:read', path),
    granted: (path: string) => call<boolean>('fs:granted', path),
    adopt: async (file: File) => {
      // Electron knows the path of a File from a drop or an input; a File made in the page has none ('')
      let path = '';
      try {
        path = webUtils.getPathForFile(file);
      } catch {
        return null;
      }
      return path ? call<NativeEntry | null>('fs:adopt', path) : null;
    },
    openWrite: (path: string) => call<number>('fs:openWrite', path),
    write: (handle: number, offset: number, bytes: Uint8Array) => call<void>('fs:write', handle, offset, bytes),
    close: (handle: number, size: number) => call<void>('fs:close', handle, size),
    abort: (handle: number) => call<void>('fs:abort', handle),
    reveal: (path: string) => call<void>('fs:reveal', path),
    // CHB-051: the native LibRaw helper, when the app has one
    ...(info.nativeRaw ? { decodeRaw: (bytes: Uint8Array, mode: 'photo' | 'scan' | 'info') => call<Uint8Array>('raw:decode', bytes, mode) } : {}),
  };
  contextBridge.exposeInMainWorld('chromobenchNative', api);
}
