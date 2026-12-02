# Tasks

## TODO

- [x] Design doc: Electron vs WKWebView (WebGPU needs macOS 26 in WebKit), FilesHost, native API, grants, export, packaging, tests <!-- t:d001 -->
- [x] Studio: native API contract (native-api.ts), FilesHost with browser and native implementations (files.ts), FileRef/FolderRef in fsa.ts, main.ts through FilesHost, no service worker in the app <!-- t:d002 -->
- [x] Studio: export to disk in the app (NativeSink, save/folder dialogs with a click, downloads without one) <!-- t:d003 -->
- [x] Studio unit tests: nativeFiles over a fake API, NativeSink <!-- t:d004 -->
- [x] Desktop: grants (real paths, folder containment, write rule, persistence, cap) with unit tests <!-- t:d005 -->
- [x] Desktop: fsops (list, stat, read, banded writes to .partial, rename, abort) with unit tests <!-- t:d006 -->
- [x] Desktop: app:// protocol serving the built studio (serve.ts) with unit tests <!-- t:d007 -->
- [x] Desktop: main process (window, menus, navigation lock, permissions, IPC with sender checks, downloads, single instance) and preload <!-- t:d008 -->
- [x] Desktop: build script (esbuild), launch, check WebGPU (Metal), OPFS, IndexedDB, workers, WASM under app:// <!-- t:d009 -->
- [x] Desktop: end-to-end test with Playwright's Electron support (hidden window): open by dialog, reopen after restart without a prompt, export to disk <!-- t:d010 -->
- [x] Packaging: electron-builder .app (unsigned), launched and checked <!-- t:d011 -->
- [x] Boundary rule for apps/desktop, tsconfig include, root scripts, desktop README, HANDOFF section <!-- t:d012 -->
- [x] Checks: typecheck, lint, gen:check, vitest, goldens, browser suite <!-- t:d013 -->
- [ ] Open: signing and notarization (Developer ID) for other Macs; turn the hardened runtime back on with its entitlements <!-- t:d014 -->
- [ ] Open: Finder integration (Open With, drop on the Dock icon: open-file) <!-- t:d015 -->
- [ ] Open: the Go bridge (MCP) started by the app or folded into the main process <!-- t:d016 -->
- [ ] Open: library on disk (catalog/sidecars) instead of IndexedDB; native LibRaw decode <!-- t:d017 -->
