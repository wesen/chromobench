# Tasks

## TODO

- [x] Measurements and design doc (decode bench, app timings, native LibRaw timing) <!-- t:p001 -->
- [x] Dust kernels with identical results: squareMinMax (van Herk/Gil-Werman), gaussianBlur (row-contiguous), medians by selection; bit-exact tests; measure <!-- t:p002 -->
- [ ] Raw cache in the engine worker (LRU, byte budget, ?rawCache=MB, forget drops); tests; measure the export <!-- t:p003 -->
- [ ] LibRaw warm-up job at idle after boot (?nowarm); measure the first open <!-- t:p004 -->
- [ ] Native LibRaw 0.22.1 helper: build script (pinned source), stage timings, multi-core <!-- t:p005 -->
- [ ] Adapter split (RawImage builders shared), NativeLibRawDecoder, worker relay, IPC, helper pool, fallback to WebAssembly <!-- t:p006 -->
- [ ] Parity native vs WebAssembly on the owner's files; packaging the helper; measure open and export in the app <!-- t:p007 -->
- [ ] Checks: typecheck, lint, gen:check, vitest, goldens, browser suite, test:desktop <!-- t:p008 -->
