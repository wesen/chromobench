// LibRaw run natively (CHB-051): the Mac app's helper (apps/desktop/native, chromobench-libraw: LibRaw 0.22.1 on every
// core) decodes, and this turns its reply into the RawImage the WebAssembly LibRawDecoder would make — through the
// same infoOf and imageFrom (adapter.ts), so the two differ only in who ran LibRaw. The host supplies `run`: in the
// app, the engine worker asks the page, the page asks the app, the app runs the helper.
//
// Reply: "CBLR", u32 version 1, u32 header length, the header (JSON), then the image (16-bit samples, little-endian,
// 8-byte aligned).
import type { DecodeOptions } from '@chromobench/contract';
import { sourceSha256 } from '../decode/identity.ts';
import type { RawDecoder } from '../decode/registry.ts';
import type { RawImage } from '../decode/types.ts';
import { imageFrom, infoOf, type LibRawLike } from './adapter.ts';
import type { RawInfo } from './protocol.ts';

export type NativeRawMode = 'photo' | 'scan' | 'info';
/** Runs the helper on a file's bytes; resolves with its reply. */
export type NativeRawRun = (bytes: Uint8Array, mode: NativeRawMode) => Promise<Uint8Array>;

export interface NativeRawHeader {
  libraw: string;
  make: string;
  model: string;
  iso: number;
  shutter: number;
  aperture: number;
  filters: number;
  /** COLOR(r, c) for r, c < 16, row-major */
  color16: number[];
  rawWidth: number;
  rawHeight: number;
  leftMargin: number;
  topMargin: number;
  width: number;
  height: number;
  flip: number;
  black: number;
  cblack: number[];
  maximum: number;
  linearMax: number[];
  camMul: number[];
  preMul: number[];
  camXyz: number[][];
  threads: number;
  image?: { kind: 'mem' | 'raw' | 'color4' | 'color3' | 'none'; width: number; height: number; colors: number; bits: number };
}

export function parseNativeReply(reply: Uint8Array): { header: NativeRawHeader; image: Uint8Array } {
  const dv = new DataView(reply.buffer, reply.byteOffset, reply.byteLength);
  if (reply.byteLength < 12 || String.fromCharCode(reply[0]!, reply[1]!, reply[2]!, reply[3]!) !== 'CBLR') throw new Error('not a chromobench-libraw reply');
  if (dv.getUint32(4, true) !== 1) throw new Error(`chromobench-libraw reply version ${dv.getUint32(4, true)}, expected 1`);
  const n = dv.getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(reply.subarray(12, 12 + n))) as NativeRawHeader;
  return { header, image: reply.subarray(12 + n) };
}

/** 16-bit samples over the reply's bytes (a copy only when they are not 2-byte aligned). */
function u16(b: Uint8Array): Uint16Array {
  return b.byteOffset % 2 === 0 ? new Uint16Array(b.buffer, b.byteOffset, b.byteLength >> 1) : new Uint16Array(b.slice().buffer);
}

/** The helper's reply answering LibRaw's calls (processing setters are no-ops: the helper ran with the adapter's settings). */
export function replyLibRaw(header: NativeRawHeader, image: Uint8Array): LibRawLike {
  const h = header;
  const img = h.image;
  return {
    getIParams: () => ({ make: h.make, model: h.model }),
    getFilters: () => h.filters,
    color: (r, c) => h.color16[(r % 16) * 16 + (c % 16)]!,
    getBlack: () => h.black,
    getCblack: (i) => h.cblack[i] ?? 0,
    getCamXyz: (i, j) => h.camXyz[i]?.[j] ?? 0,
    getImgOther: () => ({ iso_speed: h.iso, shutter: h.shutter, aperture: h.aperture }),
    getRawWidth: () => h.rawWidth,
    getRawHeight: () => h.rawHeight,
    getLeftMargin: () => h.leftMargin,
    getTopMargin: () => h.topMargin,
    getActiveWidth: () => h.width,
    getActiveHeight: () => h.height,
    getColorMaximum: () => h.maximum,
    getLinearMax: (i) => h.linearMax[i] ?? 0,
    getCamMul: (i) => h.camMul[i] ?? 0,
    getPreMul: (i) => h.preMul[i] ?? 0,
    getFlip: () => h.flip,
    setOutputColor: () => undefined,
    setUserMul: () => undefined,
    setNoAutoBright: () => undefined,
    setGamma: () => undefined,
    setOutputBps: () => undefined,
    setAdjustMaximumThr: () => undefined,
    setHighlight: () => undefined,
    setDemosaic: () => undefined,
    dcrawProcess: () => undefined,
    dcrawMakeMemImage: () => {
      if (img?.kind !== 'mem') throw new Error('the helper made no processed image (photo mode)');
      return { width: img.width, height: img.height, colors: img.colors, bits: img.bits, data: image };
    },
    getRawImage: () => (img?.kind === 'raw' ? u16(image) : null),
    getColor4Image: () => (img?.kind === 'color4' ? u16(image) : null),
    getColor3Image: () => (img?.kind === 'color3' ? u16(image) : null),
  };
}

/** A RawDecoder over the native helper: LibRaw 0.22.1 compiled for the machine, the demosaic on every core. */
export class NativeLibRawDecoder implements RawDecoder {
  readonly name = 'libraw-native';
  private readonly run: NativeRawRun;
  constructor(run: NativeRawRun) {
    this.run = run;
  }

  async probe(bytes: Uint8Array): Promise<{ sha256: string; info: RawInfo }> {
    const { header, image } = parseNativeReply(await this.run(bytes, 'info'));
    return { sha256: sourceSha256(bytes), info: infoOf(replyLibRaw(header, image), header.libraw) };
  }

  async decode(bytes: Uint8Array, o: Partial<DecodeOptions> = {}): Promise<RawImage> {
    const { header, image } = parseNativeReply(await this.run(bytes, o.mode === 'photo' ? 'photo' : 'scan'));
    const lr = replyLibRaw(header, image);
    return imageFrom(lr, infoOf(lr, header.libraw), bytes, o);
  }
}

/**
 * The native decoder, and the WebAssembly one when the native one fails for a file (the helper is missing, crashed, or
 * refused it): a file LibRaw cannot read fails in both, with the WebAssembly decoder's error.
 */
export class FallbackRawDecoder implements RawDecoder {
  readonly name: string;
  private readonly first: RawDecoder;
  private readonly second: RawDecoder;
  private readonly onFallback: (e: unknown) => void;
  constructor(first: RawDecoder, second: RawDecoder, onFallback: (e: unknown) => void = () => undefined) {
    this.first = first;
    this.second = second;
    this.onFallback = onFallback;
    this.name = `${first.name}+${second.name}`;
  }

  async decode(bytes: Uint8Array, o: Partial<DecodeOptions>): Promise<RawImage> {
    try {
      return await this.first.decode(bytes, o);
    } catch (e) {
      this.onFallback(e);
      return this.second.decode(bytes, o);
    }
  }
}
