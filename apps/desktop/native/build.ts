// Builds chromobench-libraw (CHB-051): LibRaw 0.22.1 (the version of the WebAssembly build the web app uses) with
// OpenMP on, and the helper linked statically against it and libomp. Run: node apps/desktop/native/build.ts
//
// - The source archive is fetched once into native/build/ and checked against its SHA-256.
// - LIBRAW_FORCE_OPENMP: LibRaw's header turns OpenMP off on macOS for the reentrant build ("need to recheck
//   here"); forcing it lets the AHD demosaic's tile loop run on every core.
// - -ffp-contract=off: no fused multiply-add, as in WebAssembly, so the two builds round alike.
// - Needs a clang with OpenMP (Homebrew's llvm or clang; CXX overrides) and libomp (brew install libomp).
//   Homebrew's libomp.a is built for macOS 15 and later, so the helper is too.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';

const LIBRAW = '0.22.1';
const URL_ = `https://github.com/LibRaw/LibRaw/archive/refs/tags/${LIBRAW}.tar.gz`;
const SHA256 = 'e676248284075605aa2697a66eeed7dc258820bd1d4988c724d29edffd726726';

const here = import.meta.dirname;
const build = join(here, 'build');
const src = join(build, `LibRaw-${LIBRAW}`);
const bin = join(here, 'bin');
const out = join(bin, 'chromobench-libraw');
const omp = process.env['LIBOMP'] ?? '/opt/homebrew/opt/libomp';
const cxx = process.env['CXX'] ?? (existsSync('/opt/homebrew/opt/llvm/bin/clang++') ? '/opt/homebrew/opt/llvm/bin/clang++' : 'clang++');
const run = (cmd: string, args: string[], cwd = here): void => void execFileSync(cmd, args, { cwd, stdio: 'inherit' });

mkdirSync(build, { recursive: true });
mkdirSync(bin, { recursive: true });
const tgz = join(build, `LibRaw-${LIBRAW}.tar.gz`);
if (!existsSync(tgz)) run('curl', ['-sSL', '-o', tgz, URL_]);
const got = createHash('sha256').update(readFileSync(tgz)).digest('hex');
if (got !== SHA256) throw new Error(`LibRaw ${LIBRAW} archive: SHA-256 ${got}, expected ${SHA256}`);
if (!existsSync(join(src, 'Makefile.dist'))) run('tar', ['xzf', tgz], build);
if (!existsSync(join(omp, 'include/omp.h'))) throw new Error(`no libomp at ${omp} (brew install libomp, or LIBOMP=…)`);

const flags = ['-O3', '-I.', '-w', '-fopenmp', '-DLIBRAW_FORCE_OPENMP', '-DUSE_ZLIB', '-ffp-contract=off', `-I${omp}/include`, '-mmacosx-version-min=15.0'];
const stamp = join(build, 'flags.txt');
const want = JSON.stringify({ cxx, flags });
if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== want) {
  // different flags than the last build: rebuild LibRaw's objects
  run('make', ['-f', 'Makefile.dist', 'clean'], src);
  writeFileSync(stamp, want);
}
run('make', ['-f', 'Makefile.dist', `-j${cpus().length}`, 'lib/libraw.a', `CXX=${cxx}`, `CC=${cxx}`, `CFLAGS=${flags.join(' ')}`], src);
const obj = join(build, 'main.o');
run(cxx, ['-c', '-O3', '-std=c++17', '-ffp-contract=off', '-fopenmp', '-mmacosx-version-min=15.0', `-I${src}`, `-I${omp}/include`, join(here, 'libraw-helper/main.cpp'), '-o', obj]);
// linked without -fopenmp, which would add libomp.dylib: libomp comes from its static archive, so the helper is one file
run(cxx, ['-mmacosx-version-min=15.0', obj, join(src, 'lib/libraw.a'), join(omp, 'lib/libomp.a'), '-lz', '-o', out]);
const deps = execFileSync('otool', ['-L', out], { encoding: 'utf8' });
if (/libomp/.test(deps)) throw new Error(`the helper links libomp dynamically:\n${deps}`);
console.log(`built ${out}`);
