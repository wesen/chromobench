---
Title: Diary
Ticket: CHB-050
Status: active
Topics:
    - desktop
    - electron
    - storage
    - macos
DocType: diary
Intent: long-term
Owners: []
RelatedFiles: []
ExternalSources: []
Summary: 'CHB-050 implementation diary: the Electron Mac app with files on disk, the web app unchanged.'
LastUpdated: 2026-12-01T22:44:45.929687-05:00
WhatFor: ""
WhenToUse: ""
---

# Diary

## Goal

CHB-050 makes the studio a Mac app without giving up the web app: the same `apps/studio` build runs in Chrome with
the browser's storage (File System Access, OPFS, IndexedDB) and inside an Electron shell (`apps/desktop`) that gives
it native dialogs, paths on disk, library files reopened after a restart without asking, and exports written to disk.
The GPU engine runs on Chromium's WebGPU (Dawn → Metal) in both. The design is in
`design-doc/01-design-the-studio-as-a-mac-app-electron-the-web-app-unchanged.md`.

## Step 1: the shell decision, the design, and the studio's file host

The session began as questions: were there newer branches on the remote (no: `origin/main` = local `main` 473f574),
and what would a native Mac app with Metal and direct file access take. I mapped where the studio touches files
(`storage/fsa.ts`, `storage/db.ts`, `host/export.ts`, `packages/output/src/encode/sinks.ts`, the GPU table cache in
OPFS) and laid out Electron, WKWebView and a full Metal port. The owner then asked to run the studio for a Safari
test, then whether WebGPU works in WKWebView (research: only on macOS 26 Tahoe and later; the owner's Mac is on 15.6
Sequoia), and decided: Electron, and keep the web app working with OPFS. A further message asked for a docmgr
ticket, a detailed design doc, a diary and commits at intervals.

The studio side came first because it is shell-independent: one `FilesHost` interface over the browser and the app,
a typed native API contract, and an export sink to disk. The web app's behaviour is unchanged; the browser code moved
behind the interface.

### Prompt Context

- "Any newer branches on the remote? Otherwise, what would it take to make this native / (I guess an embedded webview
  app) on OSX, with metal hardware acceleration, and thus being able to manage files on disk directly?"
- "if possible, make this work still as a webapp but be able to export it as mac app. Run it (kill existing if not
  running), and give me the url to open in safari"
- (a Vite error: `Failed to resolve import "@chromobench/values" from "src/main.ts"`)
- "does webgpu work in wkwebview, what do resources online say"
- "what's the upgrade from sequoia to tahoe like? how many intermediate?"
- "ok, whatever, let's go with electron, and i want to keep it working as a normal webapp as well with OPFS."
- "create a new docmgr ticket and create a detailed design doc on how this is built lol and then implement and keep a
  detailed diary as you work and commit at appropriate intervals."

### What I did

- `git fetch --all --prune`: no branch newer than `main`; `task/chb-034-real-gpu-check` was deleted on the remote.
- Ran the dev server (`pnpm --filter @chromobench/studio dev`, nothing was running before). The Safari test hit
  `Failed to resolve import "@chromobench/values"`: `apps/studio/node_modules/@chromobench/` had no `values` link
  (the install predated the package). `pnpm install --frozen-lockfile` fixed it; restarted Vite with `--force`.
- Web research on WebGPU in WKWebView (sources in the design doc): on by default only on macOS 26 / iOS 26; on
  Sequoia `navigator.gpu` is undefined; Safari flags do not reach WKWebView; Tauri cannot set them.
- Branch `task/chb-050-electron-app`; ticket CHB-050 (`docmgr ticket create`; CHB-049 was taken by the masks ticket).
- `apps/desktop/package.json` with Electron 45.3.3, electron-builder 26.18.0, esbuild 0.28.2 (each ≥ two weeks
  old); `electron` added to the root `pnpm.onlyBuiltDependencies`.
- Studio:
  - `src/storage/native-api.ts`: the contract (`NativeApi`, `NativeEntry`, `nativeApi()` with the version check and `?web`).
  - `src/storage/fsa.ts`: `PickedFile.handle` → `PickedFile.ref: FileRef` (`FileSystemFileHandle | { native }`),
    `FolderRef`, the `isNativeFile`/`isNativeFolder` guards.
  - `src/storage/files.ts`: `FilesHost`, `browserFiles()` (the previous main.ts code: pickers, drop handles,
    reconnect) and `nativeFiles(api)`.
  - `src/storage/native-sink.ts`: `NativeSink` (ByteSink over openWrite/write/close/abort).
  - `src/main.ts`: every file path through `files` (choose, relink, drop, inputs, open/reopen folder); the native
    app's journal row `NATIVE_APP`; no service worker in the app.
  - `src/host/export.ts`: in the app, with a click, the save dialog (one frame) or a folder dialog (several), written
    with `NativeSink`; without a click, downloads as in the browser.
  - `test/files.test.ts`: 7 tests (nativeFiles over a fake API, browserFiles in Node, NativeSink).
- Design doc and tasks.

### Why

- One build for both: feature detection on `window.chromobenchNative` rather than a build flag keeps the web app the
  reference and makes the app a thin shell.
- `FilesHost` instead of `if (native)` branches in `main.ts`: the open/relink/drop flows stay one code path, and a
  later WKWebView shell would be one more implementation.
- The contract lives in the studio because the web app must compile without Electron; the desktop imports its types.

### What worked

- `pnpm typecheck` clean after the refactor; `vitest run apps/studio/test/files.test.ts`: 7 passed.
- The web app after the change, headless Chromium on Metal: `{ overlay: 0, hook: true, pill: 'Fast (graphics card)', errs: [] }`.

### What didn't work

- `pnpm install` did not run Electron's postinstall even with `electron` in `onlyBuiltDependencies` ("Done in 3.3s",
  no `node_modules/electron/dist`). `pnpm rebuild electron` printed nothing either; the binary was downloaded on the
  first `electron --version` ("Downloading Electron binary... v45.3.3"). Electron 45's package fetches lazily.
- My first headless smoke run used Playwright's default headless shell: `no GPU adapter`. The stripped shell has
  no WebGPU; `channel: 'chromium'` (as `playwright.config.ts` does) gets the Metal adapter.

### What I learned

- WebKit's WebGPU is tied to the OS release (Tahoe), not to the Safari version; WKWebView follows the default only.
- The lockfile gained `jiti@2.7.0` as an optional peer of Vite (pulled in by electron-builder); vite/vitest versions
  are unchanged.

### What was tricky to build

- Drops: Chromium's `getAsFileSystemHandle()` works only while the drop event is being dispatched. `fromDrop` is
  written as a function that does all synchronous work (items, handles, files) before returning a promise, so the
  interface does not lose the handles.

### What warrants a second pair of eyes

- `main.ts` `lastDir`: a kept folder of the other kind (a browser handle in the app's KV or the reverse) is ignored.
  The two worlds have different origins, so this should not occur, but the guard depends on `'nativeFolder' in kept`.
- `export.ts`: the app's dialog is offered only when `navigator.userActivation.isActive`. If an export starts more
  than Chromium's transient-activation window after the click, the app downloads instead of asking.

### What should be done in the future

- See the open tasks: signing, Finder integration, the Go bridge, library on disk, native LibRaw.

### Code review instructions

- Start with `apps/studio/src/storage/files.ts` and `native-api.ts`, then the `main.ts` diff (search `files.`), then
  `export.ts` (search `native`).
- `npx vitest run apps/studio/test/files.test.ts`; `pnpm typecheck`.

### Technical details

- Native file reference in the KV: `handles/file:<sha256>` → `{ native: '/abs/path' }`; last folder:
  `handles/last-folder` → `{ nativeFolder: '/abs/path', name }`.
