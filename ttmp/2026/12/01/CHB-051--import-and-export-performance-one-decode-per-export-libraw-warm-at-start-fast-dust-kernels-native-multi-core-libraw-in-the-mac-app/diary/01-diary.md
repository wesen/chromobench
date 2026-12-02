---
Title: Diary
Ticket: CHB-051
Status: active
Topics:
    - performance
    - ingest
    - export
    - desktop
DocType: diary
Intent: long-term
Owners: []
RelatedFiles: []
ExternalSources: []
Summary: 'CHB-051 implementation diary: import/export performance.'
LastUpdated: 2026-12-01T23:24:20.037075-05:00
WhatFor: ""
WhenToUse: ""
---


## Goal

CHB-051 shortens opening and exporting: the export reuses the open's LibRaw decode, LibRaw is warmed at start, the
dust kernels get fast with identical results, and the Mac app gets a native multi-core LibRaw. The design with the
"before" measurements is `design-doc/01-design-faster-import-and-export.md`.

## Step 1: measurements, design, and the dust kernels (43 s → 13 s, the same spots)

The owner asked about import/export performance, native compilation, and how dust detection works (and whether it
uses the separate `2026-11-07--dust-scanning` project: it does not; chromobench runs a port of goja-cv's classical
detector, the other project is a learned detector — candidates plus a ResNet18 crop classifier trained on his
Lightroom heals). The measurements and the plan are in the design doc. Then the dust kernels, first because they
are pure functions with an obvious correctness check: the previous loops kept as references, compared bit for bit.

### Prompt Context

- "what about inproving import/export performance?"
- "how about native compilation?" / "how is dust detection done currently?" / "is it using any of
  2026-11-07--dust-scanning ?"
- "ok, perfect, create a new docmgr ticket and a design doc for the improvements, and do 1, 2, 5, then native libraw
  with multi-core support"

### What I did

- `apps/studio/test/decode-bench.test.ts` (BENCH=1, private files, no names printed): stage times with a CPU profile
  through `node:inspector`; a cold-start case; a digest of the dust spots.
- App timings through Playwright's Electron driver with the dialog stubbed (scripts in the session's scratchpad).
- Native LibRaw 0.21.4 (Homebrew): `dcraw_emu -q 3 -4` 2.05 s; `OMP_NUM_THREADS=1` vs 10 the same, user ≈ real.
- `packages/ingest/src/conditioning/select.ts`: `selectKth` (three-way quickselect; −0/+0 and NaN as the typed-array
  sort orders them) and `medianSel`.
- `dust/kernels.ts`: `medianOf` by selection; `gaussianBlur` with direct interior indexing and a row-accumulated
  vertical pass (same tap order per pixel, f64 accumulators); `squareMinMax` by van Herk/Gil-Werman with ±∞ padding.
- `sigma.ts`: `median` and `sigmaD`'s departure median by selection (`median([])` still returns undefined).
- `packages/ingest/test/dust-kernels-exact.test.ts`: the previous `squareMinMax`, `gaussianBlur`, `medianOf` and
  `sigmaD` verbatim as references; bit-level comparisons over sizes 1×1…101×37, r 0…12, σ 0…25, ±0, NaN, ±∞.

### Why

- Exact first: dust detection decides which heal layers a document gets; a faster kernel that moved a threshold by
  one ulp could change a spot, and nobody would notice.

### What worked

- 93 MB scanner DNG, dust on (Node): **42.5 s → 12.9 s**, 124 spots in both, digest `353fc7c2f61f98fd` in both
  (old kernels via `git stash` of `packages/ingest/src`, same bench). `squareMinMax` 18.6 s → 0.4 s, `medianOf` +
  `sigmaD` ≈ 6 s → 1.6 s (`selectKth` 0.6 s, `sigmaD` 1.0 s), GC 2.5 s → negligible.
- `dust-kernels-exact` 5 tests, `dust` and `dust-layers` unchanged: 19 passed.

### What didn't work

- `gaussianBlur` barely moved (7.2 → 5.2 s): 121 taps per pixel per pass at σ = 20 on a working-size image is
  ~5·10⁹ multiply-adds; reordering memory access does not reduce them, and the faster algorithms (recursive, FFT,
  symmetric folding) round differently. Left for the GPU (the CHB-006 WGSL kernels) in a later ticket.

### What I learned

- The cold first open in the app is ~1 s, not the 2.8 s of the very first launch of a profile (that one compiles
  the code cache); idling does not help; a small warm-up decode recovers about half.
- Loading LibRaw's module is 11 ms in Node; the first decode's extra cost is first-use work in the decode paths.

### What was tricky to build

- `Math.min` over a set is order-independent even for ±0 and NaN, which is what makes van Herk/Gil-Werman exact
  here; a comparison-based min (`a < b ? a : b`) would not have been (−0 vs +0).
- A quickselect's zero has no reliable sign; `signed()` gives it the sign the sort would put at index k.

### What warrants a second pair of eyes

- `selectKth`'s three-way partition with the pivot at `hi` after median-of-three: correct by the tests (300 random
  arrays with duplicates, ±0, NaN; a 200 001-element array of 5 values), worth reading once.

### What should be done in the future

- The blur on the GPU; the learned detector of the dust-scanning project compared against this one.

### Code review instructions

- `npx vitest run packages/ingest/test/dust-kernels-exact.test.ts`; the kernels diff in `dust/kernels.ts`.
- `BENCH=1 npx vitest run apps/studio/test/decode-bench.test.ts --pool=forks --silent=false -t "scanner DNG"`.

### Technical details

- Bench (Node, M1 Max): camera RAW `decodePhoto` 4000 + 640: 5.6 s; `decodePixels` full: 4.6 s; LibRaw alone 3.6 s.

## Step 2: one decode per export (the raw cache): full-size TIFF 9.8 s → 5.4 s, JPEG 7.6 s → 3.4 s

Every decode runs in the engine worker; the open (`decodeFile`) and the export (`decodePixels`, CHB-047) both begin
with `decodeAsync`, i.e. LibRaw for a camera RAW. The worker now keeps LibRaw's `RawImage` of recently decoded files
(LRU, 640 MB by default) and the export starts from it; linearising and resampling run again as before, so the
export's pixels are made by the same code from the same input.

### Prompt Context

(continuing Step 1's request: items 1, 2, 5, then native LibRaw)

### What I did

- `apps/studio/src/host/raw-cache.ts`: `RawCache<T>` (key = SHA-256 + mode + bin; camera RAW only; byte budget from
  the planes' and clipping mask's buffers, each buffer once; `forget(sha)`), structural `CachedRaw` so the file does
  not import ingest (the boundary rule allows that only to the three host files).
- `decode.ts`: `decodeCached()` used by `photoPixels`, `decodeScan` and `decodePixels`; `DecodeOptions.cache`.
- `engine-serve.ts`: one cache per worker; `init.rawCacheBytes`; `forget` drops a file's entries; a `RAW_CACHE_HIT`
  journal row when an export image came from the cache. `engines.ts`: a cache for decodes on the main thread too.
- `main.ts`: `?rawCache=MB` (0 = off).
- `apps/studio/test/raw-cache.test.ts`: LRU/budget/forget/shared buffers; a synthetic camera DNG through LibRaw in
  Node: photo and scan, the export image with the cache equals the one without byte for byte, LibRaw runs once.

### Why

- `RawImage` rather than the linear float image: half the memory (146 MB vs 292 MB at 24 MP) for ~1 s of work.
- Camera RAW only: a TIFF scan decodes in ~0.3 s; keeping it would only take memory.

### What worked

- App, 24 MP NEF, GPU on Metal, full-size export: TIFF 16 **9782 → 5432 ms** (`decodeMs` 5208 → 894), JPEG
  **7588 → 3398 ms** (4922 → 899). Opening unchanged (6.5 s first file in both runs).
- Tests: raw-cache 5, host + worker-engine unchanged (22 passed); typecheck, lint.

### What didn't work

- Test expectations of mine: an export at 400 px uses the binned read (≤ `BINNED_PHOTO_MAX_LONG` = 1024), a different
  decode by design, so LibRaw runs again there; the test now uses 1600 px. A hit/miss count I had miscounted.
- First version imported `RawImage` from ingest in `raw-cache.ts`: `pnpm lint` → "imports @chromobench/ingest — the UI
  never calls physics code directly". Made the cache generic over a structural type.

### What I learned

- The worker's log has levels error/info/warn only (no debug).

### What was tricky to build

- Nothing; the decode path already had one entry point per decode (`decodeAsync`).

### What warrants a second pair of eyes

- Memory: the worker can now hold up to 640 MB more than before. On an 8 GB machine `?rawCache=` lower, or a budget
  from `navigator.deviceMemory`, may be wiser (not done).
- With the GPU engine, closing a frame does not send `forget` to the worker (that message is the reference engine's);
  its cache entries leave by LRU only.

### What should be done in the future

- A budget from the device's memory; a disk cache in the Mac app for exports of whole rolls.

### Code review instructions

- `apps/studio/src/host/raw-cache.ts`, the `decodeCached` diff in `decode.ts`, `engine-serve.ts`.
- `npx vitest run apps/studio/test/raw-cache.test.ts`.

### Technical details

- Key: `${sha256}|${mode}|${bin}` — photo `|photo|`, scan `|scan|cfa`, binned photo `|scan|cfa-half`.

## Step 3: LibRaw warm at start: the first open 6.3 s → 5.5–5.7 s

After the studio is ready and idle (`requestIdleCallback`, timeout 3 s), the host sends the engine worker a `warm`
job: a 1280 × 856 synthetic camera DNG made in memory (`warmUpDng`, the e2e scene's DNG recipe with gradients) goes
through `decodePhoto` (LibRaw AHD) and `decodeScan` (LibRaw CFA read), without the cache. `?nowarm` skips it.

### Prompt Context

(continuing Step 1's request) — and, while it ran: "this is warming it up for the JIT?" Yes, mostly: loading LibRaw
is 11 ms; the cost is V8's tiers (WebAssembly from Liftoff to TurboFan for hot functions, JS kernels from the
interpreter to optimised code) plus one-time setup. The run makes the hot paths optimised before his first file.

### What I did

- `decode.ts`: `warmUpDng()`, `warmUp(raw)`; `worker-protocol.ts`: `{ kind: 'warm' }`; `engine-serve.ts`: runs it
  and logs `RAW_WARM` with its time; `worker-engine.ts`: `warm()`; `engines.ts`: `HostEngine.warm()` (worker or
  main thread; a failure is a warning); `main.ts`: calls it at idle after `ready`.
- Test: `warmUp` on LibRaw in Node (the synthetic file probes as Bayer, both paths run).

### Why

- The design's measurement: idling alone changes nothing (nothing runs before the first open); a small decode
  first recovers about half to three quarters of the first-use cost.

### What worked

- App, two rounds each, 4 s after `ready`, a 24 MP NEF: `?nowarm` 6260 / 6293 ms; with the warm-up 5503 / 5715 ms;
  the warm-up itself 490 / 485 ms in the worker. Later files: ~5.2 s in both.

### What didn't work

- Nothing.

### What I learned

- The warm-up is worth ~0.6–0.75 s once per session: modest, as the design said.

### What was tricky to build

- The job is queued like any other: a file opened within that half second waits behind it (it would have paid the
  same first-use cost anyway).

### What warrants a second pair of eyes

- With the reference engine in the worker, the warm-up delays that engine's first renders by ~0.5 s if they are
  queued at the same moment (it runs at idle, after `ready`, so normally nothing is waiting).

### What should be done in the future

- In the Mac app, `--js-flags=--no-wasm-dynamic-tiering` would compile LibRaw with TurboFan up front; moot once the
  native decoder runs there.

### Code review instructions

- `warmUp` in `decode.ts`; the `warm` case in `engine-serve.ts`; the idle call at the end of `main.ts`'s `main()`.

### Technical details

- Journal row: `RAW_WARM` (worker), `E_RAW_WARM` on failure.
