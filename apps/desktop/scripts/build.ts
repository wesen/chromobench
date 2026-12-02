// Bundles the Mac app's main process and preload into build/*.cjs (CHB-050). Electron is external; a sandboxed preload
// must be one CommonJS file, and the main process imports only Node and Electron. Run: node scripts/build.ts
import { build, type BuildOptions } from 'esbuild';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
rmSync(join(root, 'build'), { recursive: true, force: true });
const common: BuildOptions = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], sourcemap: 'linked', logLevel: 'warning' };
await build({ ...common, entryPoints: [join(root, 'src/main.ts')], outfile: join(root, 'build/main.cjs') });
await build({ ...common, entryPoints: [join(root, 'src/preload.ts')], outfile: join(root, 'build/preload.cjs') });
console.log('built build/main.cjs and build/preload.cjs');
