// The Mac app's main process (CHB-050): serves the built studio at app://studio, opens its window with the preload
// that provides window.chromobenchNative, and answers that API's calls: dialogs, reading and writing files inside
// what he chose (grants.ts), downloads to ~/Downloads. The studio itself is unchanged: the same build runs in Chrome.
//
// Environment:
//   CHROMOBENCH_URL        load this URL instead of the built studio (the Vite dev server: pnpm dev)
//   CHROMOBENCH_STUDIO     the built studio's folder (default: Resources/studio in the app, ../studio/dist in the repo)
//   CHROMOBENCH_USER_DATA  the app's data folder (tests: a fresh profile)
//   CHROMOBENCH_HIDDEN=1   no window on screen and no Dock icon (tests on someone's desktop take no focus)
//   CHROMOBENCH_QUERY      a query string for the studio (?engine=gpu, ?long=…)
//   CHROMOBENCH_DOWNLOADS  where downloads go (default ~/Downloads; tests: a temp folder)
//   CHROMOBENCH_LIBRAW     the native LibRaw helper (default: Resources/bin in the app, native/bin in the repo); 'off' = none

import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { Grants } from './grants.ts';
import { entryOf, listFolder, Writes } from './fsops.ts';
import { APP_HOST, APP_ORIGIN, APP_SCHEME, serve } from './serve.ts';
import { findHelper, libRawRunner, type LibRawRunner, type RawMode } from './libraw.ts';

const env = process.env;
const hidden = env['CHROMOBENCH_HIDDEN'] === '1';
const devUrl = env['CHROMOBENCH_URL'] || null;

if (env['CHROMOBENCH_USER_DATA']) app.setPath('userData', resolve(env['CHROMOBENCH_USER_DATA']));
if (env['CHROMOBENCH_DOWNLOADS']) app.setPath('downloads', resolve(env['CHROMOBENCH_DOWNLOADS']));
app.setName('Chromobench');

// before ready: app:// is a standard, secure scheme (a secure context: WebGPU, OPFS, IndexedDB, module workers)
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
]);

/** The built studio: an explicit folder, the app's Resources/studio, or apps/studio/dist beside this package. */
function studioRoot(): string {
  const candidates = [
    env['CHROMOBENCH_STUDIO'],
    app.isPackaged ? join(process.resourcesPath, 'studio') : undefined,
    join(app.getAppPath(), '..', 'studio', 'dist'),
  ].filter((x): x is string => !!x);
  const found = candidates.find((p) => existsSync(join(p, 'index.html')));
  if (!found) throw new Error(`the built studio was not found (looked in ${candidates.join(', ')}); run pnpm --filter @chromobench/desktop build`);
  return resolve(found);
}

const startUrl = (): string => {
  const q = env['CHROMOBENCH_QUERY'] ?? '';
  const base = devUrl ?? `${APP_ORIGIN}/`;
  return q ? `${base}${base.includes('?') ? '&' : '?'}${q.replace(/^\?/, '')}` : base;
};
/** The origin the app's page has (app://studio, or the dev server's). */
const pageOrigin = (): string => new URL(devUrl ?? `${APP_ORIGIN}/`).origin;
const isAppUrl = (url: string): boolean => {
  try {
    const u = new URL(url);
    // app:// URLs have the origin 'null' in WHATWG terms for non-special schemes: compare the scheme and host
    return devUrl ? u.origin === pageOrigin() : u.protocol === `${APP_SCHEME}:` && u.host === APP_HOST;
  } catch {
    return false;
  }
};

let grants: Grants;
const writes = new Writes();
/** CHB-051: the native LibRaw helper, when there is one */
let libraw: LibRawRunner | null = null;
function startLibRaw(): void {
  if (env['CHROMOBENCH_LIBRAW'] === 'off') return;
  const helper = findHelper([
    env['CHROMOBENCH_LIBRAW'],
    app.isPackaged ? join(process.resourcesPath, 'bin', 'chromobench-libraw') : undefined,
    join(app.getAppPath(), 'native', 'bin', 'chromobench-libraw'),
  ]);
  if (helper) libraw = libRawRunner(helper);
}
let win: BrowserWindow | null = null;

// ── the native API ─────────────────────────────────────────────────────────────────────────────────────────────

type Handler = (e: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
/** An IPC handler that answers only the app's own page, with errors that keep their code. */
function handle(channel: string, fn: Handler): void {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!isAppUrl(e.senderFrame?.url ?? '')) throw new Error(`E_NATIVE_SENDER: ${channel} from another page`);
    try {
      return await fn(e, ...args);
    } catch (err) {
      const code = (err as { code?: string }).code ?? 'E_NATIVE';
      // Electron passes only the message across: keep the code in it
      throw new Error(`${code}: ${(err as Error).message}`);
    }
  });
}

const str = (x: unknown, what: string): string => {
  if (typeof x !== 'string' || !x) throw Object.assign(new Error(`${what} must be a string`), { code: 'E_NATIVE_ARG' });
  return x;
};
const int = (x: unknown, what: string): number => {
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < 0) throw Object.assign(new Error(`${what} must be a whole number`), { code: 'E_NATIVE_ARG' });
  return x;
};
const exts = (x: unknown): string[] => (Array.isArray(x) ? x.filter((e): e is string => typeof e === 'string').map((e) => e.toLowerCase().replace(/^\./, '')) : []);
interface FileType { description: string; extensions: string[] }
const filters = (types: unknown): Electron.FileFilter[] =>
  (Array.isArray(types) ? (types as FileType[]) : []).map((t) => ({ name: String(t?.description ?? 'Files'), extensions: exts(t?.extensions) })).filter((f) => f.extensions.length);
const parentOf = (e: IpcMainInvokeEvent): BrowserWindow | null => BrowserWindow.fromWebContents(e.sender);

let lastExportDir: string | null = null;

function registerApi(): void {
  ipcMain.on('app:info', (e) => {
    e.returnValue = isAppUrl(e.senderFrame?.url ?? '') ? { version: app.getVersion(), platform: process.platform, nativeRaw: libraw !== null } : null;
  });

  handle('fs:pickFiles', async (e, o) => {
    const q = (o ?? {}) as { multiple?: boolean; types?: unknown };
    const props: Electron.OpenDialogOptions['properties'] = ['openFile', ...(q.multiple ? (['multiSelections'] as const) : [])];
    const opts: Electron.OpenDialogOptions = { title: 'Open photos and scans', properties: props, filters: filters(q.types) };
    const parent = parentOf(e);
    const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled) return [];
    const out = [];
    for (const p of r.filePaths) {
      const real = grants.add(p, 'file');
      const en = await entryOf(real);
      if (en) out.push(en);
    }
    return out;
  });

  handle('fs:pickFolder', async (e, o) => {
    const q = (o ?? {}) as { purpose?: string; write?: boolean };
    const exporting = q.purpose === 'exports';
    const opts: Electron.OpenDialogOptions = {
      title: exporting ? 'Export into folder' : 'Open a folder of scans',
      buttonLabel: exporting ? 'Export Here' : 'Open',
      properties: ['openDirectory', ...(exporting ? (['createDirectory'] as const) : [])],
      ...(exporting && lastExportDir ? { defaultPath: lastExportDir } : {}),
    };
    const parent = parentOf(e);
    const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    const p = r.canceled ? undefined : r.filePaths[0];
    if (!p) return null;
    const real = grants.add(p, 'folder', { write: exporting || !!q.write });
    if (exporting) lastExportDir = real;
    return { path: real, name: basename(real) };
  });

  handle('fs:pickSaveFile', async (e, o) => {
    const q = (o ?? {}) as { suggestedName?: unknown; types?: unknown };
    const name = basename(typeof q.suggestedName === 'string' && q.suggestedName ? q.suggestedName : 'export');
    const opts: Electron.SaveDialogOptions = {
      title: 'Export',
      defaultPath: join(lastExportDir ?? app.getPath('pictures'), name),
      filters: filters(q.types),
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    };
    const parent = parentOf(e);
    const r = parent ? await dialog.showSaveDialog(parent, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return null;
    const real = grants.add(r.filePath, 'file', { write: true });
    lastExportDir = resolve(real, '..');
    return real;
  });

  handle('fs:listFolder', async (_e, path, o) => {
    const dir = grants.check(str(path, 'path'));
    const q = (o ?? {}) as { depth?: unknown; extensions?: unknown };
    const list = await listFolder(dir, { depth: typeof q.depth === 'number' ? Math.min(q.depth, 8) : 1, extensions: exts(q.extensions) });
    // a symlink inside the folder that leads out of it is not his to open from here
    return list.filter((en) => grants.allows(en.path));
  });

  handle('fs:stat', async (_e, path) => {
    const p = str(path, 'path');
    return grants.allows(p) ? entryOf(grants.check(p)) : null;
  });

  handle('fs:read', async (_e, path) => readFile(grants.check(str(path, 'path'))));

  handle('fs:granted', async (_e, path) => {
    const p = str(path, 'path');
    return grants.allows(p) && existsSync(p);
  });

  // the preload sends a path it got from Electron for a File the page received (a drop, an input): never a path
  // the page named, since the page cannot reach this channel itself (contextIsolation; the preload exposes adopt(File))
  handle('fs:adopt', async (_e, path) => {
    const p = str(path, 'path');
    let isFile = false;
    try {
      isFile = statSync(p).isFile();
    } catch {
      return null;
    }
    if (!isFile) return null;
    return entryOf(grants.add(p, 'file'));
  });

  handle('fs:openWrite', async (e, path) => writes.begin(grants.check(str(path, 'path'), 'write'), e.sender.id));
  handle('fs:write', async (_e, h, offset, bytes) => {
    if (!(bytes instanceof Uint8Array)) throw Object.assign(new Error('bytes must be a Uint8Array'), { code: 'E_NATIVE_ARG' });
    await writes.write(int(h, 'handle'), int(offset, 'offset'), bytes);
  });
  handle('fs:close', async (_e, h, size) => void (await writes.finish(int(h, 'handle'), int(size, 'size'))));
  handle('fs:abort', async (_e, h) => writes.abort(int(h, 'handle')));

  handle('fs:reveal', async (_e, path) => shell.showItemInFolder(grants.check(str(path, 'path'))));

  // CHB-051: LibRaw natively on a file's bytes (no path: nothing on disk is read, so no grant is involved)
  handle('raw:decode', async (_e, bytes, mode) => {
    if (!libraw) throw Object.assign(new Error('this app has no native LibRaw'), { code: 'E_NATIVE_RAW' });
    if (!(bytes instanceof Uint8Array)) throw Object.assign(new Error('bytes must be a Uint8Array'), { code: 'E_NATIVE_ARG' });
    if (mode !== 'photo' && mode !== 'scan' && mode !== 'info') throw Object.assign(new Error(`bad mode ${String(mode)}`), { code: 'E_NATIVE_ARG' });
    return libraw.run(bytes, mode as RawMode);
  });
}

// ── the window ─────────────────────────────────────────────────────────────────────────────────────────────────

function lockDown(wc: WebContents): void {
  // the page stays on the app's origin; links to the web open in his browser
  wc.on('will-navigate', (e, url) => {
    if (isAppUrl(url)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) void shell.openExternal(url);
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('destroyed', () => void writes.abortAll(wc.id));
}

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'Chromobench',
    // the studio's dark background before the page paints (not a theme colour: the window's own)
    backgroundColor: '#1b1b1d',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      // a hidden window (tests) still renders and runs its timers
      backgroundThrottling: !hidden,
    },
  });
  lockDown(w.webContents);
  if (!hidden) w.once('ready-to-show', () => w.show());
  void w.loadURL(startUrl());
  w.on('closed', () => {
    if (win === w) win = null;
  });
  return w;
}

function menu(): void {
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── start ──────────────────────────────────────────────────────────────────────────────────────────────────────

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    if (!hidden) win.show();
    win.focus();
  });

  void app.whenReady().then(() => {
    if (hidden) app.dock?.hide();
    grants = new Grants(join(app.getPath('userData'), 'grants.json'));
    startLibRaw();
    const root = devUrl ? null : studioRoot();
    if (root) protocol.handle(APP_SCHEME, (req) => serve(root, { url: req.url, method: req.method }));

    const ses = session.defaultSession;
    // clipboard and fullscreen for the studio; nothing else (camera, location, notifications)
    const allowed = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen']);
    ses.setPermissionRequestHandler((wc, permission, cb) => cb(isAppUrl(wc.getURL()) && allowed.has(permission)));
    ses.setPermissionCheckHandler((_wc, permission, origin) => isAppUrl(origin) && allowed.has(permission));
    // downloads (an agent's export, a problem report) go to ~/Downloads without a dialog, never over another file
    ses.on('will-download', (_e, item) => {
      const dir = app.getPath('downloads');
      const name = basename(item.getFilename() || 'download');
      const ext = extname(name);
      let path = join(dir, name);
      for (let i = 2; existsSync(path); i++) path = join(dir, `${name.slice(0, name.length - ext.length)} ${i}${ext}`);
      item.setSavePath(path);
    });

    registerApi();
    menu();
    win = createWindow();
  });

  app.on('activate', () => {
    if (!win && app.isReady()) win = createWindow();
  });
  app.on('window-all-closed', () => {
    // on the Mac an app stays open without windows; tests quit
    if (process.platform !== 'darwin' || hidden) app.quit();
  });
  app.on('before-quit', () => void writes.abortAll());
}
