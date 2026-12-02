# Tasks

## TODO

- [x] Measurements and design doc (decode bench, app timings, native LibRaw timing) <!-- t:p001 -->
- [x] Dust kernels with identical results: squareMinMax (van Herk/Gil-Werman), gaussianBlur (row-contiguous), medians by selection; bit-exact tests; measure <!-- t:p002 -->
- [x] Raw cache in the engine worker (LRU, byte budget, ?rawCache=MB, forget drops); tests; measure the export <!-- t:p003 -->
- [x] LibRaw warm-up job at idle after boot (?nowarm); measure the first open <!-- t:p004 -->
- [x] Native LibRaw 0.22.1 helper: build script (pinned source), stage timings, multi-core <!-- t:p005 -->
- [x] Adapter split (RawImage builders shared), NativeLibRawDecoder, worker relay, IPC, helper pool, fallback to WebAssembly <!-- t:p006 -->
- [x] Parity native vs WebAssembly on the owner's files; packaging the helper; measure open and export in the app <!-- t:p007 -->
- [x] Checks: typecheck, lint, gen:check, vitest, goldens, browser suite, test:desktop <!-- t:p008 -->
- [ ] Open: bit-exact photo mode (musl powf in the helper), linearise/resample in the helper, libomp for macOS < 15 <!-- t:p009 -->
- [ ] Open: dust's Gaussian blur on the GPU (now 5 of the 13 s) <!-- t:p010 -->
- [ ] Open: raw cache budget from device memory; disk cache in the Mac app <!-- t:p011 -->
