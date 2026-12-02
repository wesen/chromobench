---
Title: 'Design: faster import and export'
Ticket: CHB-051
Status: active
Topics:
    - performance
    - ingest
    - export
    - desktop
DocType: design-doc
Intent: long-term
Owners: []
RelatedFiles:
    - apps/studio/src/host/decode.ts
    - apps/studio/src/host/engine-serve.ts
    - apps/studio/src/host/worker-protocol.ts
    - apps/studio/src/host/worker-engine.ts
    - apps/studio/src/host/engines.ts
    - packages/ingest/src/libraw/adapter.ts
    - packages/ingest/src/conditioning/dust/kernels.ts
    - packages/ingest/src/conditioning/dust/specks.ts
    - packages/ingest/src/conditioning/sigma.ts
    - apps/desktop/src/main.ts
    - apps/desktop/native/
    - apps/studio/test/decode-bench.test.ts
ExternalSources:
    - https://www.libraw.org/docs
    - https://github.com/LibRaw/LibRaw/tree/0.22.1
Summary: 'Measurements, then: reuse the open''s decode for export, LibRaw warmed at start, dust kernels in O(1) per pixel, a native multi-core LibRaw decoder for the Mac app.'
LastUpdated: 2026-12-01T23:24:19.09036-05:00
WhatFor: 'Why opening and exporting take the time they do, and the four changes that shorten it.'
WhenToUse: 'Before touching the decode path (decode.ts, the engine worker, the LibRaw adapter), the dust kernels, or the Mac app''s native decoder.'
---

# Design: faster import and export

## Executive summary

Opening a 24 MP camera RAW takes ~5.2 s and exporting it at its own size ~9.3 s on an M1 Max (GPU engine, Metal).
Half of every full-size export is **a second decode of the same file**; the decode itself is LibRaw's AHD demosaic
in WebAssembly (3.6 s), single-threaded; opting into dust detection on a 93 MB scan costs **43 s**. This ticket:

1. **One decode per export** — the engine worker keeps LibRaw's output of recently opened files (a byte-budgeted
   LRU cache), so the export's decode skips LibRaw (≈ −4.7 s per full-size export of a frame still in the cache).
2. **LibRaw warm at start** — the worker loads LibRaw and runs a small synthetic decode when the studio is idle
   after boot, so the first file opens without the first-use cost (≈ −0.5 s, first file only; measured, modest).
3. **Fast dust kernels** — the same results bit for bit, with O(1)-per-pixel min/max (van Herk/Gil-Werman), a
   cache-friendly blur, and selection instead of sorting for medians (43 s → a few seconds, to be measured).
4. **Native multi-core LibRaw in the Mac app** — LibRaw 0.22.1 (the WebAssembly build's version) compiled for arm64
   in a helper process, with the demosaic spread over the cores; the web app keeps WebAssembly.

## Measurements (2026-12-01, M1 Max, before)

App = the Mac app (CHB-050), GPU engine on Metal; Node = `apps/studio/test/decode-bench.test.ts` (`BENCH=1`, the
owner's private files; it prints no file names). 24 MP = a Nikon NEF of 31 MB, 6032 × 4032.

| What | Time | Notes |
|---|---|---|
| Open a 24 MP NEF, first in a new profile (app) | 8.1 s | the profile's first launch also compiles everything |
| Open, first after an app start (app) | 6.0–6.1 s | idling 15 s first changes nothing (nothing is preloaded) |
| Open, later files (app) | 5.1–5.2 s | |
| Open after a 2000 × 1333 synthetic DNG (app) | 5.5 s | the warm-up effect: about half the first-use cost |
| `decodePhoto` 4000 + analysis 640 (Node) | 5.6 s | LibRaw ≈ 3.6 s, `region` (area resample) 0.6 s, `linearise` 0.4 s |
| LibRaw `decode` photo/AHD alone (Node, WebAssembly) | 3.6 s | ≈ 1.3 s of it in Emscripten's `invoke_*` trampolines (JS-based C++ exceptions) |
| Native LibRaw 0.21.4 (Homebrew `dcraw_emu -q 3 -4`) | 2.05 s | user 2.0 s = real: **one core**, also with `OMP_NUM_THREADS=10` |
| Export at own size, TIFF 16 / PNG 16 / PNG 8 / JPEG (app) | 9.3 / 9.7 / 8.9 / 7.3 s | `decodeMs` 4.7–5.2 s in each: the second decode |
| Open a 93 MB scanner DNG as a negative, no dust (Node) | 1.9 s | TIFF decode 0.3 s, resample 0.5 s, film layout 0.3 s |
| Same with dust detection (Node) | 43.3 s | `squareMinMax` 18.8 s, `gaussianBlur` 8.0 s, `sigmaD` 3.9 s, GC 2.4 s, `medianOf` 2.0 s, closing/opening 3.5 s |

## 1. One decode per export: a raw cache in the engine worker

**Where.** Every decode runs in the engine worker (`engine-serve.ts`): `decode` jobs at open (`decodeFile`) and
`pixels` jobs at export (`decodePixels`, CHB-047). Both start with `decodeAsync(bytes, { options })` — LibRaw for
camera RAW (photo: AHD; scan: CFA-binned), the TIFF decoder for scans — then `linearise` and `region`.

**What is kept.** The `RawImage` that `decodeAsync` returns (LibRaw's output, before `linearise`), keyed by the
file's SHA-256 and the decode options (`photo`, `scan:cfa`, `scan:cfa-half`). It is what costs time; linearising
and resampling again (~1 s at 24 MP) keeps the export's pixels made by exactly the code that made them before.

**Budget.** A 24 MP photo decode is 146 MB (3 × uint16), a scan's somewhat more. The cache holds entries up to a byte
budget, least recently used out: default 640 MB (four camera frames), `?rawCache=MB` overrides (0 turns it off),
an entry bigger than the budget is not kept. A `forget` of a source (closed, reopened another way) drops its
entries. The bytes are counted from the planes' buffers (a plane that is a view into the file's bytes counts that
buffer once).

**Correctness.** A `RawImage` is read, never written, after `decodeAsync` (checked in the code; a test decodes, runs
the open and the export paths, and compares the export's pixels with and without the cache). Exports of frames no
longer in the cache decode as before.

**Expected.** Full-size export of a frame still cached: 9.3 s → ~4.6 s (the decode's ~4.7 s becomes ~1 s of
`linearise` + `region`). Batch exports of a whole roll mostly miss (the cache holds the last few opened frames).

## 2. LibRaw warm at start

The cold cost in the app (6.0 s vs 5.2 s) is first-use work: loading LibRaw is only 11 ms in Node, and idling does
not help because nothing runs before the first open. A warm-up decode helps: opening a small synthetic DNG first
brings the first NEF to 5.5 s.

**How.** After the studio is ready and idle (`requestIdleCallback`, else a timer), the host sends the engine worker a
`warm` job: it loads LibRaw and decodes a small synthetic camera DNG made in memory (`writeTiff`, the e2e scene's
recipe at 512 × 342, photo mode and scan mode) through `decodePhoto`/`decodeScan`, so LibRaw's WebAssembly and the
JS kernels have run once. The job is queued like any other: a file opened in that second waits for it (≈ 0.3 s);
`?nowarm` turns it off. The expected effect is small (~0.5 s on the first file only) and is measured, not assumed.

## 3. Dust kernels, same results

`detectSpecks` (`specks.ts`) on a working-size scan: background by `speckBackground` (Gaussian σ = 1, then twice: a
trend Gaussian σ = 2r with r = 10, odd padding, square opening and closing, box mean), residual, MAD threshold,
components, scores; `sigmaD` for the noise per channel. Changes, each producing **identical** output:

- `squareMinMax`: van Herk/Gil-Werman per row and per column (block prefix/suffix extrema; 3 comparisons per pixel
  for any r) with the borders handled as the clipped window does (pad with ±∞); explicit comparisons instead of
  `Math.min/max` as a function value. NaN: the old code propagated NaN through `Math.min`; inputs here are finite
  (densities of clamped transmittances, odd padding of them); the new code checks for NaN once and falls back to the
  reference loop if any is present.
- `gaussianBlur`: the horizontal pass indexes the row directly in the interior (the mirror table only at the edges);
  the vertical pass accumulates whole rows into a `Float64Array` in the same tap order, so every output is the same
  double sum rounded to float32 as before, read row-contiguously instead of down columns.
- `medianOf`, `median` (sigma.ts), `madSigma`: Floyd–Rivest/quickselect on the f64 copy finds the same element the
  sort put at `n >> 1` (with a NaN check falling back to the sort).
- `sigmaD`: the departures array is filled densely (no gaps) before the selection; the arithmetic is unchanged.

Tests keep the old implementations as references and compare bit for bit on random planes (odd/even sizes, r up to
12, borders) and on the planted-dust frames; the existing dust and WGSL parity tests run unchanged.

## 4. Native multi-core LibRaw in the Mac app

**Finding.** Homebrew's LibRaw links libomp, yet its AHD runs on one core (user ≈ real). Whether 0.22.1's AHD has
working OpenMP is checked by building it; if its tile loop is not parallel, the helper parallelises the parts that
are independent by construction (AHD processes 512 px tiles with a 6 px overlap, each written only inside its own
tile), or runs the stages that are (convert to RGB, the copy out) in threads. The choice is recorded in the diary
with the stage timings.

**Shape.**

- `apps/desktop/native/libraw-helper/`: a small C++ program (`chromobench-libraw`) linked statically against LibRaw
  0.22.1 (fetched by a build script, checksum pinned) and libomp. It reads the file's bytes from stdin, runs the
  adapter's settings exactly (photo: output colour raw, unit multipliers, no auto-bright, gamma 1/1, 16 bit, no
  maximum adjustment, highlight clip, AHD; scan: `raw_image` or the 3/4-component images) and writes a binary reply
  to stdout: a JSON header with every field `infoOf` reads (IParams, filters/colour map, margins, black/cblack,
  maximum, linear_max, cam_mul, pre_mul, cam_xyz, flip, other) and the image buffer.
- `packages/ingest/src/libraw/adapter.ts`: the code that turns LibRaw's results into a `RawImage` is split from the
  calls into LibRaw, so the WebAssembly decoder and the native one build `RawImage`s with the same code. A
  `NativeLibRawDecoder` implements `RawDecoder` over a `run(bytes, mode, bin) → reply` function.
- The engine worker cannot reach the preload's API (it lives in the page's main world). The worker's raw decoder in
  the app is a relay: it posts the request to the page (`worker-protocol.ts`, a `raw` request with an id), the page
  calls `chromobenchNative.decodeRaw(bytes, mode, bin)`, the main process runs the helper (a pool sized to the
  cores, one process per decode, killed on timeout), and the reply's buffers go back to the worker as transferables.
  Any failure falls back to the WebAssembly decoder for that file (logged once).
- Packaging: the helper binary goes into the app's `Contents/Resources/bin`, signed with the app.
- Parity: a test decodes the owner's files with both decoders and compares the planes (bit-identical expected with
  the same LibRaw version and settings; any difference is reported with its size before going further).

## Alternatives considered

- Caching the linear float image instead of the `RawImage`: twice the memory (292 MB at 24 MP) for ~1 s more.
- Decoding the export in the background right after open: costs every open a second decode the user may never use.
- Faster WebAssembly (native wasm exceptions, SIMD, threads): helps the web app too and is worth a ticket of its
  own; threads need cross-origin isolation (COOP/COEP) for SharedArrayBuffer.
- Dust on the GPU (the CHB-006 WGSL kernels): faster still, but the detection would then depend on the engine and
  its parity tolerances; the exact CPU kernels come first.
- A Node-API addon instead of a helper process: no process start (~10 ms) but a crash in LibRaw would take the main
  process down, and the build would depend on Electron's headers.

## Implementation plan

1. Dust kernels with bit-exact tests; measure.
2. The raw cache in the worker; tests; measure the export.
3. The warm-up job; measure the first open.
4. The native helper: build LibRaw 0.22.1, stage timings, parallelism, the helper, the relay, parity, packaging;
   measure open and export in the app.

## Open questions

- Whether the raw cache should persist on disk in the Mac app (a roll exported days later).
- Whether the export should be decoded ahead (in idle time) for the frame on screen.
