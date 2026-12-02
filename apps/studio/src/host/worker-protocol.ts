// The engine worker's messages (CHB-027 WS-B, F4). The main thread posts jobs; the worker (host/engine-worker.ts)
// decodes files and, without WebGPU, hosts the reference engine. Pixels move as transferables both ways.
// Contract types only, so the main-thread side (host/worker-engine.ts) stays free of core, gpu and ingest.
import type { Box, Diagnostic, EngineCaps, ImageInfo, MeasureSpec, NodeDef, Precision, SourceInfo, TableKey } from '@chromobench/contract';
import type { Decoded } from './studio-engine.ts';

/** How a file is opened: a photo (scene light shot on film, CHB-012) or a scan of a negative. */
export type DecodeMode = 'photo' | 'scan';

export interface InitJob {
  kind: 'init';
  id: number;
  /** 'reference': the worker hosts RefEngine; 'none': it only decodes (the GPU engine runs on the main thread). */
  engine: 'reference' | 'none';
  /** libraw.wasm as the host serves it. */
  librawWasmUrl: string;
  /** The raw cache's budget in bytes (CHB-051; default RAW_CACHE_DEFAULT_BYTES, 0 = off). */
  rawCacheBytes?: number;
  /**
   * CHB-051: camera RAW goes to the Mac app's native LibRaw (the worker asks the page with a `raw` message; the
   * WebAssembly LibRaw when that fails).
   */
  nativeRaw?: boolean;
  /** Data packs' base URL (default `<origin>/packs/`). */
  packsBase?: string;
  cacheLimit?: number;
  cacheBytes?: number;
  /** RefEngine computes previews on the sample grid (CHB-027). */
  sampled?: boolean;
  /**
   * The reference engine's physics (CHB-031 F10): 'exact' (default) per pixel; 'tabulated': previews through core's
   * tables as the GPU engine's previews, exports exact (engine-serve.ts TabulatedPreviews).
   */
  mode?: 'exact' | 'tabulated';
}

export interface DecodeJob {
  kind: 'decode';
  id: number;
  /** The file's bytes, transferred. */
  bytes: ArrayBuffer;
  sha256: string;
  name: string;
  mode: DecodeMode;
  /** Working image long side (0 = the file's own size). */
  long: number;
  dust: boolean;
  /** The first print's analysis image's long side (CHB-034 fusz; decode.ts withAnalysis); absent: none. */
  analysisLong?: number;
  /**
   * 'register': the pixels stay in the worker (no copy back) until a 'register' message makes them the engine's
   * source (StudioEngine.openAs may decode twice, or forget the old decode first); 'return': they come back (the GPU
   * engine registers them).
   */
  keep: 'register' | 'return';
}

/**
 * A file's pixels at an export's size (CHB-047, decode.ts decodePixels), under the source id `id`: 'register' keeps
 * them in the worker for a 'register' message (the reference engine), 'return' sends them back (the GPU engine).
 */
export interface PixelsJob {
  kind: 'pixels';
  id: number;
  bytes: ArrayBuffer;
  sha256: string;
  /** The export image's source id (exportSourceSha). */
  source: string;
  name: string;
  mode: DecodeMode;
  /** Long side (0 = the file's own size). */
  long: number;
  keep: 'register' | 'return';
}

export interface EvaluateJob {
  kind: 'evaluate';
  id: number;
  node: string;
  target: { scale: number | 'full'; region?: Box; precision: Precision };
}

export interface MeasureJob {
  kind: 'measure';
  id: number;
  node: string;
  spec: Omit<MeasureSpec, 'signal'>;
}

export type ToWorker =
  | InitJob
  | DecodeJob
  | PixelsJob
  | EvaluateJob
  | MeasureJob
  | { kind: 'prepare'; id: number; keys: TableKey[] }
  /** CHB-051: LibRaw and the decode paths run once on a small synthetic camera RAW, so the first file opens warm. */
  | { kind: 'warm'; id: number }
  /** Registers the last 'register' decode of a source with the worker's engine (no reply; ordered before later jobs). */
  | { kind: 'register'; sha256: string }
  /** Drops a source and everything computed from it (RefEngine.forgetSource; no reply). */
  | { kind: 'forget'; sha256: string }
  /** CHB-051: the native LibRaw's reply to a `raw` request (handled at once, not queued: a decode job waits for it) */
  | { kind: 'rawReply'; rid: number; ok: true; reply: ArrayBuffer }
  | { kind: 'rawReply'; rid: number; ok: false; error: string }
  /** Makes nodes known to the worker's engine (no reply; ordered before later jobs). */
  | { kind: 'adopt'; defs: NodeDef[] }
  /** Drops a queued job, or aborts a running one between stages (no reply; the job rejects with E_CANCELLED). */
  | { kind: 'cancel'; id: number }
  | { kind: 'dispose' };

export interface WireResult {
  node: string;
  info: ImageInfo;
  scale: number;
  region: Box;
  width: number;
  height: number;
  format: 'f32' | 'f64' | 'u16';
  warnings: Diagnostic[];
  preview?: boolean;
  /** Transferred. */
  data: Float64Array | Float32Array | Uint16Array;
}

/** An export's pixels (PixelsJob): without data when they stay in the worker ('register'). */
export interface WirePixels { info: SourceInfo; data?: Float32Array; ms: number }

/** A decoded file: without data when the worker's engine registered it ('register'). */
export type WireDecoded = Omit<Decoded, 'data'> & { data?: Float32Array; ms: number };

export interface InitReply {
  caps: EngineCaps | null;
}

export type FromWorker =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: Diagnostic }
  /** CHB-038: what the worker would have written to its console, for the page's diagnostics journal */
  | { id: 0; log: WorkerLog }
  /** CHB-051: the worker asks the page to run the native LibRaw on a file (answered with a `rawReply`) */
  | { id: 0; raw: { rid: number; bytes: ArrayBuffer; mode: 'photo' | 'scan' | 'info' } };

/** One event of the worker for the journal (source 'worker'). */
export interface WorkerLog {
  level: 'info' | 'warn' | 'error';
  message: string;
  code?: string;
  data?: unknown;
}
