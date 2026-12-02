# chromobench desktop (the Mac app)

The studio as a Mac app (CHB-050): Electron around the **same build** of `apps/studio` that runs in Chrome. The web
app is unchanged (File System Access, OPFS, IndexedDB); inside the app the studio finds `window.chromobenchNative` and
uses the app's dialogs and paths on disk instead. The GPU engine runs on Chromium's WebGPU, which on a Mac is Metal.

Design and reasons (why Electron and not WKWebView: WebGPU in WebKit needs macOS 26): CHB-050
`design-doc/01-design-the-studio-as-a-mac-app-electron-the-web-app-unchanged.md`.

## Run, test, package

From the repository root:

```sh
pnpm desktop                                   # build the app shell and start it on the built studio
pnpm --filter @chromobench/studio build        # (once, or after studio changes: the app serves apps/studio/dist)
pnpm --filter @chromobench/studio dev &        # development: the Vite dev server …
pnpm --filter @chromobench/desktop dev         # … loaded in the app (CHROMOBENCH_URL), with hot reload
pnpm test:desktop                              # end-to-end: the real app, hidden, fresh profile (~20 s)
node apps/desktop/native/build.ts              # the native LibRaw helper (CHB-051; brew install llvm libomp)
pnpm --filter @chromobench/desktop app         # release/mac-arm64/Chromobench.app (ad-hoc signed, with the helper)
pnpm --filter @chromobench/desktop dmg         # a .dmg of it
```

Unit tests (grants, file operations, the `app://` protocol) run with the rest: `pnpm test`.

## How it fits together

| File | What |
|---|---|
| `src/main.ts` | the main process: `app://studio` serving the built studio, the window, menus, navigation lock, permissions, downloads, the native API's IPC handlers |
| `src/preload.ts` | `window.chromobenchNative` (contextBridge); `adopt(file)` gets a dropped file's path from Electron |
| `src/grants.ts` | what the page may read and write: only files and folders he chose (dialogs, drops), kept in `grants.json` |
| `src/fsops.ts` | listing folders, file entries, banded writes to a hidden `.partial` renamed on close |
| `src/serve.ts` | `app://studio/…` → files under the built studio, with MIME types |
| `scripts/build.ts` | esbuild → `build/main.cjs`, `build/preload.cjs` |
| `src/libraw.ts` | runs the native LibRaw helper (a pool of two, each on every core; time limit) |
| `native/build.ts`, `native/libraw-helper/main.cpp` | `chromobench-libraw`: LibRaw 0.22.1 (pinned) with OpenMP, linked statically; CHB-051 |
| `../studio/src/storage/native-api.ts` | the API contract, shared with the studio (types) |
| `../studio/src/storage/files.ts` | the studio's `FilesHost`: `browserFiles()` or `nativeFiles(api)` |

## Environment

| Variable | Effect |
|---|---|
| `CHROMOBENCH_URL` | load this URL instead of the built studio (the dev server) |
| `CHROMOBENCH_STUDIO` | the built studio's folder |
| `CHROMOBENCH_USER_DATA` | the app's data folder (default `~/Library/Application Support/Chromobench`) |
| `CHROMOBENCH_DOWNLOADS` | where downloads go (default `~/Downloads`) |
| `CHROMOBENCH_HIDDEN=1` | no window and no Dock icon (tests: nothing takes the focus) |
| `CHROMOBENCH_QUERY` | query string for the studio, e.g. `engine=reference` or `long=0` |
| `CHROMOBENCH_LIBRAW` | the native LibRaw helper's path, or `off` (WebAssembly LibRaw) |

`?web` in the studio's URL turns the native API off inside the app (the browser's way, for comparison).

## Installing on another Mac

The app is ad-hoc signed, not notarized. Copied to another Mac (AirDrop, a download) it is quarantined: open it once
with right-click ▸ Open, or `xattr -dr com.apple.quarantine /Applications/Chromobench.app`. Signing with a Developer
ID and notarization (with the hardened runtime on) are a CHB-050 task.

## Data

- Library, edits, prefs: IndexedDB of the `app://studio` origin in the app's profile (separate from the browser's).
- Printer profiles, GPU table cache: OPFS of the same origin.
- `grants.json`: the files and folders the studio may reach.
