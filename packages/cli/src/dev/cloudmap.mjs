// SPDX-License-Identifier: MIT
/**
 * Development entry point: the same dispatcher `bin/cloudmap.mjs` runs, but loaded
 * from `src/*.ts` through the resolve hook of `./resolver.mjs`. Used by the spawn
 * tests and for local runs before `pnpm build`.
 */
import { register } from 'node:module';

register('./resolver.mjs', import.meta.url);

for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => {
    if (error?.code !== 'EPIPE') throw error;
    process.exit(0);
  });
}

const { main } = await import('../index.ts');

process.exitCode = await main(process.argv.slice(2));
