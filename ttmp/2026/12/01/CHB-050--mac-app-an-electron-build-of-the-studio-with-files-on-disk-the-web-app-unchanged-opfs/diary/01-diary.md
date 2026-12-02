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

## Step 2: the Electron shell — grants, file operations, app://, main and preload; first launch on Metal

With the studio side in place, `apps/desktop` got its four modules and a build. The pure Node parts (grants, file
operations, the protocol's path mapping) are separate from `main.ts` so vitest tests them without Electron. The first
hidden launch through Playwright's `_electron` showed the whole stack working at `app://studio/`: a secure context,
the GPU engine on `apple metal-3` ("Fast (graphics card)"), OPFS and IndexedDB, and `/etc/hosts` refused.

### Prompt Context

(continuing the request of Step 1)

### What I did

- `src/grants.ts`: `Grants` (real paths via `realish()`, which resolves the nearest existing parent for files not
  yet written; file vs folder containment with a separator check so `roll2/` is not inside `roll`; write grants;
  `grants.json` written atomically with mode 0600; 20 000 file grants at most, oldest out; `check()` throws
  `E_NATIVE_DENIED`).
- `src/fsops.ts`: `listFolder` (depth, extension filter in any case, hidden entries skipped, linked files followed,
  linked folders not), `entryOf`, `Writes` (begin → hidden `.name.chromobench-partial` (since Step 5 `.name.<random>.chromobench-partial`, created new), positional writes with a loop
  on short writes, `finish` truncates + fsyncs + renames, `abort` deletes, `abortAll(owner)` for a closed window).
- `src/serve.ts`: `fileFor` (URL → file under the root; `/` → index.html; decoded path checked against the root after
  normalising), `serve` (stream, MIME incl. `application/wasm`, 404/403, HEAD).
- `src/main.ts`: privileged `app://` scheme, `protocol.handle`, the window (contextIsolation, sandbox, preload),
  navigation lock (other origins → default browser), permission handlers (clipboard, fullscreen only), downloads to
  `~/Downloads` with unique names, menus, single-instance lock, IPC handlers with a sender check and argument checks;
  listings are filtered through the grants (a symlink out of a folder is not shown).
- `src/preload.ts`: the API on `window.chromobenchNative`, `adopt(file)` via `webUtils.getPathForFile`.
- `scripts/build.ts`: esbuild → `build/main.cjs`, `build/preload.cjs`; `.gitignore` for `build/`, `release/`.
- Studio: the bridge probe (`fetch('/api/health')`) is skipped in the app; `nativeApi()` wraps the API so rejected
  calls get their `code` back (`withCode`).
- `tools/scripts/check-boundaries.ts`: `apps/desktop/src` may import only `electron`, `node:*`, its own files and
  `../../studio/src/storage/native-api.ts`. `tsconfig.json` includes `apps/*/scripts/**/*.ts`.
- Tests: `apps/desktop/test/{grants,fsops,serve}.test.ts` (14), `apps/studio/test/files.test.ts` (8).

### Why

- Grants: the page renders untrusted text; the main process must not read whatever path the page names.
- `.partial` + rename: an export that is cancelled must not destroy an existing file with the same name (the browser's
  `createWritable` has the same property: it writes a swap file).

### What worked

- Probe of the running app (hidden): `{"url":"app://studio/","secure":true,"native":{"version":1,"platform":"darwin",
  "appVersion":"0.1.0","keys":16},"hook":true,"gpu":["apple","metal-3"],"opfs":"ok","idb":"ok",
  "pill":"Fast (graphics card)"}`.
- `pnpm lint` (boundaries 544 file checks), `pnpm typecheck`, vitest 22/22 in the new files.

### What didn't work

- The error code did not reach the page: `denied: "undefined the app has no read access…"`. Electron's context bridge
  copies only an Error's message into the main world, so `Object.assign(err, { code })` in the preload is lost. Fix:
  the preload rejects with `'E_CODE: message'`, `nativeApi()` turns that back into `code` + message.
- A 404 in the first probe: `app://studio/api/health` (the Go bridge probe). Skipped in the app. A second 404 later
  was my own probe's `import('/src/storage/native-api.ts')`, not the app.
- serve.test: I expected `app://studio/%2e%2e/x` to be refused; the WHATWG parser resolves `%2e%2e` as `..` inside the
  URL, so the path stays in the root (a 404). Only an encoded slash (`..%2f..%2f`) gets past the parser, and the
  root check refuses it (403). The test now states both.
- tsc: `external: ['electron']` in an `as const` object is readonly; typed the options as `BuildOptions`.

### What I learned

- In Node, `new URL('app://studio/').origin` is `'null'` (non-special scheme): sender checks compare protocol and host.
- Electron 45's `ipcRenderer.invoke` rejects with "Error invoking remote method 'ch': Error: <message>".

### What was tricky to build

- `realish()` for paths that do not exist yet: the write target of a save dialog. It walks up to the nearest existing
  parent, takes its real path and joins the rest, so `/Users/x/Pictures/new.tif` inside a granted (symlinked) folder
  compares correctly.

### What warrants a second pair of eyes

- `fs:adopt` grants any path the preload sends. The page cannot reach `ipcRenderer`, and the preload only sends what
  `webUtils.getPathForFile` returns for a real `File`; if the preload ever exposed a raw channel, this would be a hole.
- `fs:read` returns the whole file over IPC (copied twice: IPC and the context bridge). Fine for 60 MB RAWs; a
  streaming protocol would be the next step for very large scans.

### What should be done in the future

- An end-to-end test (Step 3), packaging, docs.

### Code review instructions

- `apps/desktop/src/grants.ts` and its test first, then `main.ts` (`registerApi`, `lockDown`), `preload.ts`.
- `npx vitest run apps/desktop`; `cd apps/desktop && node scripts/build.ts && npx electron .` (or `pnpm start`).

### Technical details

- IPC channels: `app:info` (sync), `fs:pickFiles`, `fs:pickFolder`, `fs:pickSaveFile`, `fs:listFolder`, `fs:stat`,
  `fs:read`, `fs:granted`, `fs:adopt`, `fs:openWrite`, `fs:write`, `fs:close`, `fs:abort`, `fs:reveal`.
- Data: `<userData>/grants.json` (`~/Library/Application Support/Chromobench/` when packaged).

## Step 3: the end-to-end test of the real app

`apps/desktop/test/electron/app.spec.ts` launches the built app with Playwright's Electron support, hidden
(`CHROMOBENCH_HIDDEN=1`: no window, no Dock icon, so a test on the owner's Mac takes no focus) and with a fresh
profile. Only the native dialogs are replaced, in the main process (`app.evaluate(({ dialog }) => …)`); the origin,
preload, grants and disk I/O are the real ones. Three tests, all passing in ~19 s on the M1 Max.

### Prompt Context

(continuing the request of Step 1)

### What I did

- `apps/desktop/playwright.config.ts` (its own config: no web servers, one worker) and the root script
  `pnpm test:desktop` (builds the studio and the shell, then runs it); `pnpm desktop` starts the app.
- `CHROMOBENCH_DOWNLOADS` in `main.ts`, so the test's downloads do not land in the real `~/Downloads`.
- The spec: synthetic scans from `e2e/make-scenes.ts` into a temp folder;
  1. `app://studio/`, secure context, API version 1, no service worker, the engine label on the Mac's GPU, reading
     `/etc/hosts` refused with `E_NATIVE_DENIED`, no page errors;
  2. `file.open` through the (stubbed) open dialog opens two files; after a restart with the same profile the library
     lists both, selecting the one not shown reads its file by path, no dialog is asked, no "Where is …?" appears;
  3. Mod+E and a click on Export: the save dialog, a little-endian TIFF on disk, nothing else in the folder (the
     `.partial` was renamed); an agent's `output.export` without a click: no dialog, a download in the downloads folder.

### Why

- The grants and the reopen-without-asking are the point of the app; only a restart with the same profile shows them.

### What worked

- `3 passed (18.9s)`.

### What didn't work

- Test 3's agent export first returned `[]`: the app offered its save dialog (my stub cancelled). The cause is
  Playwright: `page.evaluate` runs as a user gesture (CDP `userGesture: true`), so every evaluate gives the page a
  fresh transient activation. Waiting for `navigator.userActivation.isActive === false` with `expect.poll` never
  ended (`Timeout 15000ms exceeded`): each poll was itself an evaluate. Fix: the export starts from a `setTimeout`
  in the page 6.5 s later, and the test waits on the disk from Node.

### What I learned

- In tests of anything gated on `navigator.userActivation`, Playwright's `evaluate` counts as a click.

### What was tricky to build

- Replacing Electron's dialogs from the test: `app.evaluate` gets the main process's `electron` module; the bundled
  main reads `import_electron.dialog.showOpenDialog` at call time, so assigning to the module object takes effect.

### What warrants a second pair of eyes

- The app decides "a click is behind this" exactly as the browser does (transient activation, ~5 s). An agent's export
  that starts within 5 s of a click in the page will open the save dialog. Same as Chrome's pickers.

### What should be done in the future

- Packaging (Step 4).

### Code review instructions

- `pnpm test:desktop`.

### Technical details

- The spec's profile, scans, exports and downloads live in one `mkdtemp` folder under the OS temp dir.

## Step 4: packaging (Chromobench.app), docs

electron-builder makes `apps/desktop/release/mac-arm64/Chromobench.app` (260 MB, the built studio in
`Contents/Resources/studio`, the shell in `app.asar`). Launched as a packaged app (hidden, outside the repository's
cwd) it reported `{"packaged":true,"name":"Chromobench","href":"app://studio/","native":true,
"engine":"GPU · apple metal-3 · 4000 px"}`.

### Prompt Context

(continuing the request of Step 1)

### What I did

- Icon: `apps/studio/public/icon.svg` rendered to 1024 px with Quick Look (`qlmanage -t -s 1024`) →
  `apps/desktop/resources/icon.png` (electron-builder makes the .icns).
- `package.json` `build`: `mac.identity: "-"` (ad-hoc signature), `mac.hardenedRuntime: false`,
  `electronLanguages: ["en", "de"]`, `author`.
- `apps/desktop/README.md`; HANDOFF §4 (repository map) and a new §9e.
- Checks: `pnpm typecheck`, `pnpm lint` (boundaries 544 file checks), `pnpm gen:check` (26 files), `pnpm test`
  (164 files passed, 1 skipped; 3628 tests passed, 20 skipped), goldens 68/68, and the browser suite on the Metal
  adapter (`STUDIO_PORT=5521 STUDIO_KIT_PORT=5522 SHELL_DEMO_PORT=5523 GPU_PARITY_PORT=5524 CI=1 REAL_GPU=1 pnpm
  test:browser`, own ports because a dev server held 4173): 177 passed, 2 skipped, 2.1 min.

### Why

- Ad-hoc signing gives a valid code seal without a certificate; with `identity: null` the bundle failed verification.
- The hardened runtime matters only for notarization; with an ad-hoc signature it can stop the app from loading its
  own frameworks (library validation), so it is off until there is a Developer ID.

### What worked

- `codesign --verify --deep --strict` passes; the packaged app runs on Metal.

### What didn't work

- `identity: null`: `codesign --verify --deep` → "code has no resources but signature indicates they must be present"
  (only the Electron binary's linker signature, `Identifier=Electron`).
- `identity: "-"` with the default hardened runtime: electron-builder warned "ad-hoc signing with hardenedRuntime
  enabled requires the com.apple.security.cs.disable-library-validation entitlement to prevent app launch failures".
- My first launch of the packaged binary used a relative `executablePath` with `cwd: '/'`: `spawn … ENOENT`.

### What I learned

- Trimming Chromium's locales saves only ~8 MB (268 → 260 MB); the Electron framework is the bulk.

### What was tricky to build

- Nothing beyond the signing settings.

### What warrants a second pair of eyes

- The app is not notarized: on another Mac it is quarantined (right-click ▸ Open, or remove the quarantine attribute).

### What should be done in the future

- Developer ID signing + notarization with the hardened runtime (and its entitlements), a DMG for the photographer.

### Code review instructions

- `pnpm --filter @chromobench/desktop app && open apps/desktop/release/mac-arm64/Chromobench.app`.

### Technical details

- electron-builder found no runtime `node_modules` to pack (the shell is bundled): the asar holds `build/` and
  `package.json` only.

## Step 5: review fixes (PR #3): the partial file

Codex's review of PR #3 found two problems in `Writes` (`apps/desktop/src/fsops.ts`), both real.

### What I did

- **Symlink (P1):** `begin()` opened `.name.chromobench-partial` with `'w'`. That flag follows a symlink and truncates
  whatever it points to. `fs:openWrite` checks the grant on the target, but not on the partial name, so a link planted
  there could empty a file outside every grant. Now the partial file has a random part
  (`.name.<12 hex>.chromobench-partial`) and is opened with `O_CREAT | O_EXCL | O_NOFOLLOW`. It is always a new file,
  never something already there.
- **Failed finish (P2):** `finish()` dropped the handle before truncate, sync and rename. If one of those failed (the
  target is a folder: `EISDIR`; a full disk), the partial file stayed behind and nothing could reach it.
  `NativeSink.close()` marks itself done first, so the sink's own abort could not reach it either. Now `finish()`
  deletes the partial file before it rethrows.
- **Tests:**
  - A link under the old fixed name and under a tagged name: the file outside stays intact.
  - Finishing onto a folder: the error is thrown, and no partial file and no open write remain.

### Code review instructions

- `apps/desktop/src/fsops.ts` (`CREATE_NEW`, `begin`, `finish`), `apps/desktop/test/fsops.test.ts`.
- Checks: `pnpm exec vitest run apps/desktop/test` (21 passed), typecheck, lint, `pnpm test:desktop` (4/4).
