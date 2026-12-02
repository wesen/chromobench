# Changelog

## 2026-12-01

- Initial workspace created
- Design doc 01: Electron (WebGPU in WKWebView needs macOS 26), the native API, FilesHost, grants, export to disk, packaging, tests
- Studio: FilesHost (browser and native), the native API contract, NativeSink; main.ts and export.ts through them; web app unchanged
- Desktop: grants, fsops, app:// serving, main process, preload, build; first launch: app://studio on Metal, OPFS, IndexedDB
- Desktop: end-to-end test with Playwright's Electron support (pnpm test:desktop): app:// + engine, reopen after restart without asking, export to disk and agent download
- Packaging: Chromobench.app (electron-builder, ad-hoc signed, icon), desktop README, HANDOFF §9e
- Checks: typecheck, lint, gen:check, vitest 3628, goldens 68/68, browser suite on Metal 177 passed

## 2026-12-02

- Review fixes (PR #3): the partial file is created new under a random name (O_EXCL, O_NOFOLLOW), so a planted symlink cannot truncate an ungranted file; a failed finish deletes it
