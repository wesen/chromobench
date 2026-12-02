// CHB-050: the Mac app end to end. The real app (built studio + Electron shell) runs hidden with a fresh profile; the
// native dialogs are replaced in the main process (they cannot be clicked by a test), everything else is real: the
// app:// origin, the preload's API, the grants, reading and writing on disk.
//
// Run: pnpm test:desktop (from the repository root).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '../../../..');
const desktop = join(repo, 'apps/desktop');

test.describe.configure({ mode: 'serial' });

const base = realpathSync(mkdtempSync(join(tmpdir(), 'chb050-e2e-')));
const scans = join(base, 'scans');
const out = join(base, 'out');
const downloads = join(base, 'downloads');
const profile = join(base, 'profile');
const NEG = join(scans, 'landscape-negative.tif');
const CAMERA = join(scans, 'landscape-camera.dng');
/** CHB-051: the native LibRaw helper, when it is built (node apps/desktop/native/build.ts) */
const HELPER = join(desktop, 'native/bin/chromobench-libraw');
const ROLL1 = join(scans, 'roll-12-frame-1.tif');

test.beforeAll(() => {
  mkdirSync(out);
  mkdirSync(downloads);
  execFileSync(process.execPath, [join(repo, 'e2e/make-scenes.ts'), scans], { cwd: repo, stdio: 'ignore' });
  expect(existsSync(NEG)).toBe(true);
});

interface Dialogs { open?: string[]; save?: string; failOnAsk?: boolean }

/** Replaces the native dialogs in the main process: the answers given, or recording that one was asked. */
async function dialogs(app: ElectronApplication, d: Dialogs): Promise<void> {
  await app.evaluate(({ dialog }, o) => {
    const g = globalThis as { __asked?: string[] };
    g.__asked = [];
    const open = async (...a: unknown[]) => {
      const opts = (a.length > 1 ? a[1] : a[0]) as { title?: string };
      g.__asked!.push(`open: ${opts.title}`);
      return o.failOnAsk || !o.open ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: o.open };
    };
    const save = async (...a: unknown[]) => {
      const opts = (a.length > 1 ? a[1] : a[0]) as { defaultPath?: string };
      g.__asked!.push(`save: ${opts.defaultPath?.split('/').pop()}`);
      if (o.failOnAsk || !o.save) return { canceled: true };
      return { canceled: false, filePath: `${o.save}/${opts.defaultPath!.split('/').pop()}` };
    };
    Object.assign(dialog, { showOpenDialog: open, showSaveDialog: save });
  }, d);
}
const asked = (app: ElectronApplication): Promise<string[]> => app.evaluate(() => (globalThis as { __asked?: string[] }).__asked ?? []);

async function launch(): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const app = await electron.launch({
    args: [desktop],
    cwd: repo,
    env: { ...process.env, CHROMOBENCH_HIDDEN: '1', CHROMOBENCH_USER_DATA: profile, CHROMOBENCH_DOWNLOADS: downloads, CHROMOBENCH_QUERY: 'layout=classic' },
  });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.waitForFunction(() => document.body.dataset['ready'] === '1', null, { timeout: 60_000 });
  return { app, page, errors };
}

const hook = <T>(page: Page, js: string): Promise<T> =>
  page.evaluate(async (code) => {
    const cb = (window as unknown as { chromobench: unknown }).chromobench;
    return (await new Function('cb', `return (async () => (${code}))()`)(cb)) as unknown;
  }, js) as Promise<T>;

const openFrames = (page: Page): Promise<string[]> => hook<string[]>(page, 'cb.studio.frames.all().map((e) => e.name).sort()');

test('the studio runs in the app: app:// origin, the native API, the engine', async () => {
  const { app, page, errors } = await launch();
  const r = await page.evaluate(async () => {
    const n = (window as unknown as { chromobenchNative?: { version: number; platform: string } }).chromobenchNative;
    return { origin: location.origin, href: location.href, secure: isSecureContext, version: n?.version, platform: n?.platform, sw: !!navigator.serviceWorker?.controller };
  });
  expect(r.href.startsWith('app://studio/')).toBe(true);
  expect(r).toMatchObject({ secure: true, version: 1, sw: false });
  const label = await hook<string>(page, 'cb.engineLabel');
  // on a Mac the GPU engine (Metal); elsewhere whatever the machine gives
  if (process.platform === 'darwin') expect(label).toMatch(/graphics card|GPU/i);
  // the page cannot read what he did not choose
  const denied = await page.evaluate(() =>
    (window as unknown as { chromobenchNative: { read(p: string): Promise<unknown> } }).chromobenchNative.read('/etc/hosts').then(() => 'read', (e: Error) => e.message),
  );
  expect(denied).toMatch(/^E_NATIVE_DENIED: /);
  expect(errors).toEqual([]);
  await app.close();
});

test('opens files through the app dialog, and reads them again after a restart without asking', async () => {
  let { app, page } = await launch();
  await dialogs(app, { open: [NEG, ROLL1] });
  await hook(page, `cb.run('file.open')`);
  await expect.poll(() => openFrames(page), { timeout: 60_000 }).toEqual(['landscape-negative.tif', 'roll-12-frame-1.tif']);
  expect(await asked(app)).toEqual(['open: Open photos and scans']);
  await hook(page, 'cb.idle()');
  await app.close();

  // a new start: the library has both frames, neither open; selecting one reads its file by path, no dialog
  ({ app, page } = await launch());
  await dialogs(app, { failOnAsk: true });
  const lib = await hook<{ id: string; name: string }[]>(page, 'Object.entries(cb.state().catalog.frames).map(([id, f]) => ({ id, name: f.name }))');
  expect(lib.map((f) => f.name).sort()).toEqual(['landscape-negative.tif', 'roll-12-frame-1.tif']);
  const current = await hook<string | null>(page, 'cb.studio.current');
  const other = lib.find((f) => f.id !== current)!;
  await hook(page, `cb.run('frame.select', ${JSON.stringify(other.id)})`);
  await expect.poll(() => hook<boolean>(page, `!!cb.studio.frames.get(${JSON.stringify(other.id)})`), { timeout: 60_000 }).toBe(true);
  expect(await asked(app)).toEqual([]);
  await expect(page.getByText(/^Where is /)).toHaveCount(0);
  await app.close();
});

test('exports to disk through the save dialog after a click; an agent export without a click downloads', async () => {
  const { app, page } = await launch();
  await dialogs(app, { open: [NEG], save: out });
  await hook(page, `cb.run('file.open')`);
  await expect.poll(() => openFrames(page), { timeout: 60_000 }).toContain('landscape-negative.tif');
  await hook(page, `cb.run('output.set', { format: 'tiff16', size: 'long', longPx: 400, name: '{name}' })`);
  await hook(page, 'cb.idle()');

  // File ▸ Export… with the keyboard and a click: a user's export, so the app's save dialog
  await page.keyboard.press('ControlOrMeta+E');
  await page.getByRole('button', { name: /^Export$/ }).click();
  await expect.poll(() => hook<boolean>(page, 'cb.state().ui.export?.running === false'), { timeout: 60_000 }).toBe(true);
  expect((await asked(app)).some((a) => /^save: landscape-negative\.tif$/.test(a))).toBe(true);
  const written = readdirSync(out);
  expect(written).toEqual(['landscape-negative.tif']);
  const tif = readFileSync(join(out, 'landscape-negative.tif'));
  expect([...tif.subarray(0, 4)]).toEqual([0x49, 0x49, 0x2a, 0x00]); // little-endian TIFF, no partial file left

  // an agent's export (no click): no dialog, a download into the downloads folder. Playwright's evaluate runs as a
  // user gesture (CDP userGesture), so the export starts from a timer in the page after the activation has run out
  // (Chromium: 5 s), and the test waits on the disk without evaluating anything in between.
  await dialogs(app, { failOnAsk: true });
  await hook(page, `void setTimeout(() => cb.run('output.export', { frames: 'current', to: 'files' }).then((r) => (window.__agentExport = r)), 6500)`);
  await expect.poll(() => readdirSync(downloads).filter((f) => !f.endsWith('.crdownload')), { timeout: 40_000, intervals: [1000] }).toEqual(['landscape-negative.tif']);
  expect(await hook<{ ok: boolean }[]>(page, 'window.__agentExport')).toMatchObject([{ ok: true }]);
  expect(await asked(app)).toEqual([]);
  await app.close();
});

test('a camera RAW opens through the native LibRaw when the helper is built (CHB-051)', async () => {
  test.skip(!existsSync(HELPER), 'the native LibRaw helper is not built');
  const { app, page, errors } = await launch();
  const warnings: string[] = [];
  page.on('console', (m) => void (/native LibRaw failed|E_NATIVE_RAW/.test(m.text()) && warnings.push(m.text())));
  expect(await page.evaluate(() => typeof (window as unknown as { chromobenchNative: { decodeRaw?: unknown } }).chromobenchNative.decodeRaw)).toBe('function');
  await dialogs(app, { open: [CAMERA] });
  await hook(page, `cb.run('file.open')`);
  await expect.poll(() => openFrames(page), { timeout: 60_000 }).toContain('landscape-camera.dng');
  await hook(page, 'cb.idle()');
  expect(warnings).toEqual([]);
  expect(errors).toEqual([]);
  await app.close();
});
