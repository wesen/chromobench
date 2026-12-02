// app://studio/… → the built studio's files (CHB-050). A fixed origin (app://studio) keeps the studio's IndexedDB and
// OPFS in one place across launches; the scheme is registered as standard and secure (main.ts), so WebGPU, OPFS and
// module workers work as on https. Plain Node: tested without Electron.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { Readable } from 'node:stream';

export const APP_SCHEME = 'app';
export const APP_HOST = 'studio';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wgsl': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.icc': 'application/vnd.iccprofile',
};

export const mimeOf = (path: string): string => MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';

/**
 * The file under `root` for a request URL, or null (another origin, a path that leaves the root). '/' and paths
 * ending in '/' are index.html. The query and hash are ignored.
 */
export function fileFor(root: string, url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${APP_SCHEME}:` || u.host !== APP_HOST) return null;
  let rel: string;
  try {
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (rel.includes('\0')) return null;
  if (rel.endsWith('/')) rel += 'index.html';
  const base = normalize(root.endsWith(sep) ? root : root + sep);
  const full = normalize(join(base, rel));
  return full.startsWith(base) ? full : null;
}

/** The response for a request: the file with its type, 404 when missing, 403 outside the root. */
export async function serve(root: string, req: { url: string; method?: string }): Promise<Response> {
  const path = fileFor(root, req.url);
  if (!path) return new Response('forbidden', { status: 403 });
  let size: number;
  try {
    const s = await stat(path);
    if (!s.isFile()) return new Response('not found', { status: 404 });
    size = s.size;
  } catch {
    return new Response('not found', { status: 404 });
  }
  const headers = {
    'content-type': mimeOf(path),
    'content-length': String(size),
    // the studio's own files; the app reloads them from disk on each start
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  };
  if (req.method === 'HEAD') return new Response(null, { status: 200, headers });
  const body = Readable.toWeb(createReadStream(path)) as unknown as ReadableStream<Uint8Array>;
  return new Response(body, { status: 200, headers });
}
