// SPDX-License-Identifier: MIT

/**
 * Test-only helpers: spawning the CLI from the workspace sources, locating the
 * repository fixtures and creating throwaway output directories.
 *
 * Not part of the public API and never re-exported from `src/index.ts`.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { execa } from 'execa';

/** The development entry point: `src/index.ts` behind the source resolve hook. */
export const CLI_ENTRY = fileURLToPath(new URL('./dev/cloudmap.mjs', import.meta.url));

/** Absolute path of a file under the repository's `fixtures/` directory. */
export const fixture = (relative: string): string =>
  fileURLToPath(new URL(`../../../fixtures/${relative}`, import.meta.url));

/** Absolute path of a file under the CLI package's committed goldens. */
export const golden = (relative: string): string =>
  fileURLToPath(new URL(`./__goldens__/${relative}`, import.meta.url));

/** Outcome of one CLI invocation. */
export interface CliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Options of {@link runCli}. */
export interface RunCliOptions {
  /** Extra environment variables; the parent environment is inherited. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Milliseconds before the child is killed (default 60 s). */
  readonly timeout?: number;
}

/** Flags {@link CLI_ENTRY} is run with: before 22.18 Node strips types only when asked to. */
export const NODE_FLAGS = ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'];

/**
 * Spawns the CLI with `argv` and resolves with its exit code and output. Never
 * rejects on a non-zero exit: the exit code is part of the contract under test.
 */
export const runCli = async (argv: readonly string[], options: RunCliOptions = {}): Promise<CliResult> => {
  const result = await execa(process.execPath, [...NODE_FLAGS, CLI_ENTRY, ...argv], {
    reject: false,
    timeout: options.timeout ?? 60_000,
    env: { ...options.env },
    extendEnv: true,
  });
  return {
    exitCode: typeof result.exitCode === 'number' ? result.exitCode : 1,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : '',
  };
};

/** Creates a temporary directory and returns it with its cleanup function. */
export const tempDir = async (): Promise<{ readonly path: string; readonly cleanup: () => Promise<void> }> => {
  const path = await mkdtemp(join(tmpdir(), 'cloudmap-cli-'));
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
};

/** One request a {@link FakeIngest} received. */
export interface RecordedRequest {
  readonly method: string;
  /** Path without the query string. */
  readonly route: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

/** Decides what the fake ingest answers; `earlier` excludes the request being answered. */
export type IngestResponder = (
  request: RecordedRequest,
  earlier: readonly RecordedRequest[],
) => { readonly status: number; readonly body: unknown };

/** A throwaway ingest endpoint on the loopback interface. */
export interface FakeIngest {
  /** Base URL, shaped like the real one: `…/v1/ingest/cloudmap`. */
  readonly url: string;
  readonly requests: readonly RecordedRequest[];
  /** Requests on one route, in order. */
  readonly on: (route: string) => readonly RecordedRequest[];
  readonly close: () => Promise<void>;
}

const readBody = async (request: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

const headerRecord = (request: IncomingMessage): Record<string, string> =>
  Object.fromEntries(
    Object.entries(request.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(',') : (value ?? '')]),
  );

/**
 * Starts a fake ingest endpoint.
 *
 * @param respond - what to answer; called with the request and the ones before it.
 * @returns the running endpoint; the caller closes it in `afterEach`.
 */
export const startFakeIngest = async (respond: IngestResponder): Promise<FakeIngest> => {
  const requests: RecordedRequest[] = [];
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const path = request.url ?? '/';
      const recorded: RecordedRequest = {
        method: request.method ?? 'GET',
        route: (path.split('?')[0] ?? '').split('/').pop() ?? '',
        path,
        headers: headerRecord(request),
        body: await readBody(request),
      };
      const earlier = [...requests];
      requests.push(recorded);
      const { status, body } = respond(recorded, earlier);
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}/v1/ingest/cloudmap`,
    requests,
    on: (route: string) => requests.filter((request) => request.route === route),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};
