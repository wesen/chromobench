// CHB-050: app://studio/… serves the built studio and nothing outside it.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fileFor, mimeOf, serve } from '../src/serve.ts';

function dist(): string {
  const r = mkdtempSync(join(tmpdir(), 'chb050-serve-'));
  mkdirSync(join(r, 'assets'));
  writeFileSync(join(r, 'index.html'), '<!doctype html>');
  writeFileSync(join(r, 'assets/libraw.wasm'), new Uint8Array([0, 97, 115, 109]));
  writeFileSync(join(r, 'assets/a b.js'), 'export {}');
  writeFileSync(join(r, '..', 'chb050-secret.txt'), 'secret');
  return r;
}

describe('the app:// protocol', () => {
  it('maps URLs under the root, / to index.html, and nothing else', () => {
    const r = dist();
    expect(fileFor(r, 'app://studio/')).toBe(join(r, 'index.html'));
    expect(fileFor(r, 'app://studio/assets/a%20b.js?x=1#h')).toBe(join(r, 'assets/a b.js'));
    // the URL parser resolves .. (and %2e%2e) inside the URL first: these stay in the root (and are not found)
    expect(fileFor(r, 'app://studio/../chb050-secret.txt')).toBe(join(r, 'chb050-secret.txt'));
    expect(fileFor(r, 'app://studio/%2e%2e/chb050-secret.txt')).toBe(join(r, 'chb050-secret.txt'));
    // an encoded slash is decoded after parsing: that one would leave the root, and is refused
    expect(fileFor(r, 'app://studio/assets/..%2f..%2fchb050-secret.txt')).toBeNull();
    expect(fileFor(r, 'app://other/index.html')).toBeNull();
    expect(fileFor(r, 'https://studio/index.html')).toBeNull();
    expect(fileFor(r, 'app://studio/%E0%A4%A')).toBeNull();
    expect(fileFor(r, 'app://studio/a%00b')).toBeNull();
  });

  it('answers files with their types, 404 when missing, 403 outside', async () => {
    const r = dist();
    const w = await serve(r, { url: 'app://studio/assets/libraw.wasm' });
    expect(w.status).toBe(200);
    expect(w.headers.get('content-type')).toBe('application/wasm');
    expect([...new Uint8Array(await w.arrayBuffer())]).toEqual([0, 97, 115, 109]);
    expect((await serve(r, { url: 'app://studio/' })).headers.get('content-type')).toMatch(/text\/html/);
    expect((await serve(r, { url: 'app://studio/nope.js' })).status).toBe(404);
    expect((await serve(r, { url: 'app://studio/assets' })).status).toBe(404);
    expect((await serve(r, { url: 'app://studio/%2e%2e/chb050-secret.txt' })).status).toBe(404);
    expect((await serve(r, { url: 'app://studio/x/..%2f..%2fchb050-secret.txt' })).status).toBe(403);
    const head = await serve(r, { url: 'app://studio/index.html', method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('15');
    expect(mimeOf('x.JS')).toMatch(/javascript/);
    expect(mimeOf('pack.safetensors')).toBe('application/octet-stream');
  });
});
