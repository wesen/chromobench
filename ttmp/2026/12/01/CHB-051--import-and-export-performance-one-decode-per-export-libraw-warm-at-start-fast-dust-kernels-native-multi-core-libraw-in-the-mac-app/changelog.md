# Changelog

## 2026-12-01

- Initial workspace created
- Design doc 01 with measurements; decode bench
- Dust kernels with identical results: 93 MB scan with dust 42.5 s -> 12.9 s, same 124 spots
- Raw cache in the engine worker: full-size export TIFF 16 9.8 s -> 5.4 s, JPEG 7.6 s -> 3.4 s (24 MP NEF)
- LibRaw warm-up at idle after boot (?nowarm): first open 6.3 s -> 5.5-5.7 s
- Native LibRaw 0.22.1 with OpenMP in the Mac app: 24 MP NEF opens in ~2.4 s instead of ~5.4 s; parity test
