#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { main } from '../dist/index.js';

// `cloudmap doctor | head` closes the pipe under us; that is not a failure.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => {
    if (error?.code !== 'EPIPE') throw error;
    process.exit(0);
  });
}

process.exitCode = await main(process.argv.slice(2));
