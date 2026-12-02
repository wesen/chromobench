// Export straight to disk in the Mac app (CHB-050): a ByteSink over the app's openWrite/write/close/abort, so the
// encoders write in bands as they do into OPFS or a picked file, and a cancelled export leaves no partial file.

import type { ByteSink } from '@chromobench/output';
import type { NativeApi } from './native-api.ts';

export class NativeSink implements ByteSink {
  private n = 0;
  private done = false;
  readonly path: string;
  private readonly api: NativeApi;
  private readonly h: number;
  private constructor(api: NativeApi, path: string, h: number) {
    this.api = api;
    this.path = path;
    this.h = h;
  }
  /** Opens `path` (granted for writing by a save or folder dialog), created or truncated. */
  static async open(api: NativeApi, path: string): Promise<NativeSink> {
    return new NativeSink(api, path, await api.openWrite(path));
  }
  get size(): number { return this.n; }
  async write(chunk: Uint8Array): Promise<void> {
    await this.api.write(this.h, this.n, chunk);
    this.n += chunk.length;
  }
  async writeAt(offset: number, chunk: Uint8Array): Promise<void> {
    if (offset + chunk.length > this.n) throw Object.assign(new Error('writeAt past the end'), { code: 'E_SINK' });
    await this.api.write(this.h, offset, chunk);
  }
  /** On failure the app has already deleted the partial file (Writes.finish), so a later abort has nothing to do. */
  async close(): Promise<void> {
    if (this.done) return;
    this.done = true;
    await this.api.close(this.h, this.n);
  }
  async abort(): Promise<void> {
    if (this.done) return;
    this.done = true;
    await this.api.abort(this.h);
  }
}

/** `dir/name` with the platform's separator ('/' on the Mac, where the app runs). */
export const joinPath = (dir: string, name: string): string => `${dir.replace(/[\\/]+$/, '')}/${name}`;
