---
Title: 'Design: the studio as a Mac app (Electron), the web app unchanged'
Ticket: CHB-050
Status: active
Topics:
    - desktop
    - electron
    - storage
    - macos
DocType: design-doc
Intent: long-term
Owners: []
RelatedFiles:
    - apps/studio/src/storage/native-api.ts
    - apps/studio/src/storage/files.ts
    - apps/studio/src/storage/native-sink.ts
    - apps/studio/src/storage/fsa.ts
    - apps/studio/src/host/export.ts
    - apps/studio/src/main.ts
    - apps/desktop/src/main.ts
    - apps/desktop/src/preload.ts
    - apps/desktop/src/grants.ts
    - apps/desktop/src/fsops.ts
    - apps/desktop/src/serve.ts
    - apps/desktop/scripts/build.ts
    - apps/desktop/package.json
ExternalSources:
    - https://github.com/gpuweb/gpuweb/wiki/Implementation-Status
    - https://bugs.webkit.org/show_bug.cgi?id=299237
    - https://developer.apple.com/forums/thread/770862
    - https://github.com/tauri-apps/tauri/issues/6381
Summary: 'How the Mac app is built: an Electron shell around the built studio, a native file API behind one FilesHost interface, grants, export to disk, packaging, tests.'
LastUpdated: 2026-12-01T22:44:45.043891-05:00
WhatFor: 'Reading before touching apps/desktop or the studio''s storage layer; the reasons behind the shell choice and the security model.'
WhenToUse: 'When changing how the studio reads or writes files, adding a native capability, or packaging the app.'
---

# Design: the studio as a Mac app (Electron), the web app unchanged

## Executive summary

The studio stays a web app: the same `apps/studio` build runs in Chrome over `localhost`/HTTPS with the browser's
storage (File System Access handles, OPFS, IndexedDB), exactly as before. In addition, `apps/desktop` wraps that
same build in **Electron** and gives it a small **native file API** (`window.chromobenchNative`) through a preload
script. When the studio finds that API it opens files through the app's own dialogs, keeps **paths on disk** in its
library instead of browser file handles (no permission click after a restart), and **exports straight to disk**. The
GPU engine runs unchanged on Chromium's WebGPU, which on a Mac is Dawn on **Metal**: the same stack the project
measures today in Chrome and in Playwright's headless Chromium.

```
             ┌───────────────────────── one studio build (apps/studio/dist) ─────────────────────────┐
             │  main.ts ──► FilesHost ──┬─► browserFiles()  File System Access, <input>, IndexedDB    │
             │                          └─► nativeFiles(api) window.chromobenchNative                 │
             │  export.ts ─► ByteSink ──┬─► pickerSink / opfsSink / MemorySink (+ download)            │
             │                          └─► NativeSink(api, path)                                     │
             │  engines: WebGPU (Dawn → Metal) │ CPU reference in a worker │ OPFS caches, IndexedDB KV  │
             └──────────────────────────────────────────────────────────────────────────────────────┘
                  ▲ served by Vite / any static host                ▲ served by app://studio/
             ┌────┴─────┐                                   ┌─────────┴──────────────────────────────┐
             │ Chrome   │                                   │ Electron (apps/desktop)                 │
             │ (the web │                                   │  main.cjs: protocol, window, menus,     │
             │  app)    │                                   │    dialogs, grants, fs, downloads       │
             └──────────┘                                   │  preload.cjs: contextBridge → the API   │
                                                            └─────────────────────────────────────────┘
```

## Problem statement

The photographer works on a Mac with folders of scans and camera files. As a web app the studio can reach them only
through the File System Access API: Chrome keeps a handle per file, but after a reload or restart every handle needs
a permission click before it can be read ("Where is raw010.dng?" or a prompt per file); multi-file exports need a
folder picker each time; nothing can be written next to his files without a dialog. Safari and Firefox have no File
System Access at all. The owner asked for a native Mac app that manages files on disk directly, with Metal
acceleration, **while keeping the web app working with OPFS**.

## Goals and non-goals

Goals:

1. One studio codebase and one build; the web app keeps every current behaviour (FSA, OPFS, IndexedDB, service worker).
2. A Mac app (`Chromobench.app`) that runs that build with the GPU engine on Metal.
3. In the app: native open/folder/save dialogs, files read by path, library frames reopened after a restart without
   asking, drops by path, exports written to disk in bands (no whole file in memory), cancelled exports leave nothing.
4. A security model in which the page cannot name arbitrary paths (it renders untrusted text: file names, assistant output).
5. Tests: unit tests for the native side's rules and file operations; an end-to-end test that launches the real app.

Non-goals for this ticket (left as tasks): code signing and notarization, auto-update, Finder "Open With"/file
associations, XMP/sidecar files next to the photos, a native LibRaw decoder, folding the Go bridge (MCP) into the app,
moving the library out of IndexedDB onto disk, Windows/Linux builds.

## The shell: Electron, not WKWebView

The studio's speed comes from its WebGPU engine. The choice of shell is decided by where WebGPU exists:

| Shell | WebGPU on the owner's Mac (macOS 15.6 Sequoia) | Notes |
|---|---|---|
| Electron (Chromium) | yes: Dawn → Metal, the stack tested in Chrome and headless Playwright | ~150 MB app; File System Access exists too |
| WKWebView (Swift, Tauri, Wails) | **no** — `navigator.gpu` requires macOS 26 Tahoe or later | ~10 MB; WebGPU in WebKit untested with this engine |
| Fully native Metal | n/a | rewrite of `packages/gpu` (WGSL → MSL) and the engine glue: months |

Sources: WebGPU in Safari/WebKit is on by default only on macOS Tahoe 26 / iOS 26 ([gpuweb implementation status]
(https://github.com/gpuweb/gpuweb/wiki/Implementation-Status)); on Sequoia with Safari 26 `navigator.gpu` is undefined
and "requires macOS Tahoe" ([WebKit bug 299237](https://bugs.webkit.org/show_bug.cgi?id=299237)); Safari's feature
flags do not reach WKWebView ([Apple forums](https://developer.apple.com/forums/thread/770862)); Tauri cannot set
WKWebView feature flags ([tauri#6381](https://github.com/tauri-apps/tauri/issues/6381)). The owner chose Electron.

Versions (each at least two weeks old on 2026-12-01): Electron 45.3.3, electron-builder 26.18.0, esbuild 0.28.2.

## Proposed solution

### 1. The native API contract (`apps/studio/src/storage/native-api.ts`)

One TypeScript file, types only (plus `nativeApi()`), shared by both sides: the studio programs against it and the
desktop preload is type-checked against it (`import type`, erased at build). Version `1`; the studio ignores an API
of another version. `?web` in the URL forces the browser's way inside the app (debugging).

| Call | What it does | Grant |
|---|---|---|
| `pickFiles({ multiple, types })` | open dialog → `NativeEntry[]` (path, name, relPath, size, mtime) | grants each file (read) |
| `pickFolder({ purpose, write })` | folder dialog → `{ path, name }` | grants the folder (read; write for exports) |
| `pickSaveFile({ suggestedName, types })` | save dialog → path | grants the file (write) |
| `listFolder(path, { depth, extensions })` | scans in a folder, `depth` levels down, sorted by relPath, hidden files skipped | needs read |
| `stat(path)` / `granted(path)` | a file's entry, or null when gone/ungranted | needs read |
| `read(path)` | the bytes (`Uint8Array`) | needs read |
| `adopt(file: File)` | the path of a dropped/input File (`webUtils.getPathForFile` in the preload) | grants it (read) |
| `openWrite(path)` → handle; `write(h, offset, bytes)`; `close(h, size)`; `abort(h)` | banded writing; written to a hidden `.partial` beside the target, renamed on close, deleted on abort | needs write |
| `reveal(path)` | show in Finder | needs read |

### 2. `FilesHost` (`apps/studio/src/storage/files.ts`)

`main.ts` used to call the File System Access helpers in `fsa.ts` directly (pickers, `listScans`, `reconnect`,
`getAsFileSystemHandle` on drops). Those calls now go through one interface with two implementations:

- `browserFiles()` — the previous code moved behind the interface, behaviour unchanged (`canPickFiles`/`canPickFolder`
  report whether Chromium's pickers exist; otherwise the hidden `<input type=file>`s are used, as before).
- `nativeFiles(api)` — the app's dialogs and paths.

`PickedFile.handle?: FileSystemFileHandle` became `PickedFile.ref?: FileRef` with
`FileRef = FileSystemFileHandle | { native: string }`; the library still keeps it in the KV under
`handles/file:<sha>` (both kinds are structured-cloneable). The last folder is `FolderRef =
FileSystemDirectoryHandle | { nativeFolder, name }`; a kept folder of the other kind is ignored. `relink()` (a library
frame whose file is not open) asks `files.reopen(ref)`: in the app a `stat` of the path, no prompt; null leads to the
existing "Where is …?" dialog.

Drops: Chromium hands `FileSystemHandle`s only during the drop event, so `fromDrop` takes everything synchronously
before its first `await`. In the app it calls `api.adopt(file)` per File.

### 3. Export (`apps/studio/src/host/export.ts`, `storage/native-sink.ts`)

`exportBatch` chooses the destination before any other await. In the app, when the page has a user activation (a
click: `navigator.userActivation.isActive`), one frame opens the save dialog and several a folder dialog; cancelling
exports nothing. `NativeSink` implements `ByteSink` (`write`, `writeAt` for TIFF IFD patching, `close`, `abort`), so
the encoders write in bands as into OPFS. Without activation (an agent's `output.export`) the app behaves like the
browser: the file is made in memory and downloaded; the app saves downloads into `~/Downloads` without a dialog
(`will-download`), with a unique name.

### 4. The Electron app (`apps/desktop`)

- `src/main.ts` — the main process:
  - registers `app://` as a privileged scheme (`standard`, `secure`, `supportFetchAPI`, `corsEnabled`, `stream`,
    `codeCache`) before `ready`, and serves the built studio from it (`src/serve.ts`: path → file under the root,
    never outside, MIME by extension incl. `application/wasm`; `/` → `index.html`). The origin is `app://studio`,
    a secure context, so WebGPU, OPFS, IndexedDB and module workers work. In development `CHROMOBENCH_URL`
    (`pnpm --filter @chromobench/desktop dev`) loads the Vite dev server instead.
  - one `BrowserWindow` (`contextIsolation`, `sandbox`, no `nodeIntegration`, `webSecurity`), the preload, the macOS
    menus (app, Edit for copy/paste, View with reload and developer tools, Window), a single-instance lock.
  - navigation stays on the app's origin; other `http(s)` links open in the default browser; new windows are denied.
  - permission requests: clipboard and fullscreen allowed, everything else (camera, location, notifications) denied.
  - IPC handlers for the API, each checking that the sender is the app's own page and validating arguments; the
    grants (`src/grants.ts`) and the file operations (`src/fsops.ts`) are plain Node modules with unit tests.
- `src/preload.ts` — `contextBridge.exposeInMainWorld('chromobenchNative', api)`; `adopt` calls
  `webUtils.getPathForFile` here, so the page can only adopt real dropped files, never a path it made up.
- `scripts/build.ts` — esbuild bundles `main.ts` and `preload.ts` into `build/*.cjs` (Electron external; a sandboxed
  preload must be one CommonJS file).
- packaging: electron-builder (`pnpm --filter @chromobench/desktop app` → `release/mac-arm64/Chromobench.app`); the
  built studio goes into `Contents/Resources/studio`. Unsigned for now (`identity: null`; ad-hoc signature of the
  Electron binary): runs on this Mac; another Mac needs right-click ▸ Open or signing (task).

### 5. Security model (grants)

The page shows text from files and from an assistant, so a script injection in the page must not become arbitrary
disk access. The main process therefore keeps **grants**:

- a grant is a real path (symlinks resolved) of a file or folder, read or read+write, with a timestamp;
- grants are added only by the main process itself: dialog results, and `adopt` paths the preload got from Electron
  for a real `File`;
- every API call checks the grant: a file grant covers that file; a folder grant everything under it (compared on
  real paths, so `..` and symlinks cannot leave it); writing needs a write grant (save dialog file, export folder);
- grants are kept in `<userData>/grants.json` (mode 0600, written atomically); file grants are capped at 20 000,
  oldest first out;
- the preload exposes only the API's functions, never `ipcRenderer`; IPC handlers reject senders whose URL is not
  the app's origin.

### 6. Storage in the two worlds

| What | Web app | Mac app |
|---|---|---|
| library, edits, prefs (KV) | IndexedDB at the page's origin | IndexedDB at `app://studio` in the app's profile |
| file references | `FileSystemFileHandle`s (permission per session) | paths (grants persist) |
| printer profiles, GPU table cache | OPFS | OPFS at `app://studio` |
| exports | save/folder pickers, downloads | native dialogs, written to disk; downloads to `~/Downloads` |
| service worker | registered (offline start) | not registered (the app has its files) |

The two libraries are separate (different origins). Moving a library between them is out of scope.

### 7. Tests

- `apps/desktop/test/grants.test.ts`, `fsops.test.ts`, `serve.test.ts` (vitest, Node): containment, symlink escape,
  write rules, persistence, cap; listing depth/filters/hidden files; banded writes, `.partial` + rename, abort; the
  path mapping of the protocol and its MIME types.
- `apps/studio/test/files.test.ts`: `nativeFiles` over a fake API (pick, list, reopen, adopt fallback) and
  `NativeSink` (offsets, `writeAt`, abort).
- `apps/desktop/test/e2e/app.spec.ts` (Playwright `_electron`, opt-in: `pnpm test:desktop`): launches the real app
  hidden (no window takes the owner's focus), checks the native API, the GPU engine on Metal, opens a synthetic
  negative through a stubbed dialog, reopens it after a restart without a prompt, exports a TIFF to disk.

## Design decisions

1. **Feature detection, not a build flag.** The studio checks for `window.chromobenchNative`; one build serves both.
2. **The contract lives in the studio** (`native-api.ts`), because the studio is the consumer and the web app must
   compile without Electron; the desktop imports its types only (a boundary rule enforces that this is the only
   studio file it may import).
3. **IPC for bytes, not a file protocol.** `read` returns the file over IPC (a copy; ~60 MB RAW in tens of ms). A
   streaming `chromofile://` protocol would avoid the copy but adds a second access path to guard; later if needed.
4. **Writes go to a `.partial` and are renamed on close**, so a cancelled export never destroys an existing file of
   that name, and a crash leaves at most a hidden partial file.
5. **No dialogs without a click** in the app either: an agent's export downloads, as in the browser.
6. **The browser stays the reference.** No browser behaviour changed; `?web` turns the native API off inside the app.

## Alternatives considered

- WKWebView/Tauri/Wails: rejected for now (no WebGPU before macOS 26; untested engine on WebKit). The FilesHost
  split makes a later WKWebView shell a second implementation of the same API.
- Serving the studio from `http://127.0.0.1:<port>` inside the app: the origin (and with it IndexedDB/OPFS) would
  change with the port; a custom scheme has a fixed origin.
- Using Chromium's File System Access API inside Electron unchanged: works, but handles still need permission per
  session and paths are invisible to the app (no "reveal in Finder", no sidecars later).
- Letting the page pass any path (no grants): simpler, but an injection in the page would read his whole disk.

## Implementation plan

1. FilesHost + native API contract + NativeSink in the studio; `main.ts` and `export.ts` through them (web app
   unchanged; typecheck, unit tests).
2. `apps/desktop`: grants, fsops, serve (with unit tests), main, preload, build script; launch and check WebGPU,
   OPFS, IndexedDB, workers and WASM under `app://`.
3. End-to-end test with Playwright's Electron support; packaging with electron-builder; boundary rule and docs
   (HANDOFF, desktop README).
4. Full checks (typecheck, lint, gen:check, vitest, goldens, the browser suite) before merging.

## Open questions

- Signing/notarization identity (Apple Developer ID) for installing on the photographer's Mac.
- Should the library move from IndexedDB onto disk (a catalog file beside the photos, sidecars)? A product decision.
- The Go bridge (MCP): start it from the app, or move the MCP server into the main process?
- Finder integration: "Open With Chromobench", drag onto the Dock icon (`open-file`).

## References

- `docs/HANDOFF.md` §7 (WebGPU on a Mac), §9c (GPU memory), §9d (export).
- CHB-023 (camera RAWs, the service worker), CHB-047 (export sizes and sinks), `bridge/README.md` (the Go bridge).
