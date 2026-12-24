// SPDX-License-Identifier: MIT

/**
 * `--enrol-code` / `--stack-nonce` on `discover --push` and `agent`, as a
 * process.
 *
 * The pair is how a machine that holds NOTHING — a Lambda one second old, a
 * Fargate task on its first run — gets an ingest token without that token ever
 * being a Terraform variable or a CloudFormation parameter. It trades the pair
 * at `POST …/enrol` and gets the token back in a response body, over TLS.
 *
 * THE REGRESSION THESE TESTS EXIST FOR is the one `secrets.test.ts` describes:
 * a fatal failure is re-thrown out of `execute()` and printed by the dispatcher,
 * and the text it prints embeds the server's own `error.message` VERBATIM. An
 * enrol endpoint is unauthenticated by design, so it is the easiest endpoint in
 * the product for an attacker to impersonate — and a hostile one that echoes
 * the code it was presented with would make the CLI print a live credential.
 * Both halves of the exchange therefore join the process-wide secret register
 * the instant they exist, not the instant someone remembers to mask them.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fixture, runCli, startFakeIngest, tempDir } from '../testing.js';
import type { FakeIngest, IngestResponder, RecordedRequest } from '../testing.js';

/** 32 random bytes as base64url — the shape `ExchangeEnrolmentCodeDto` accepts. */
const CODE = '_CWHPNAtucXzMc44BqStVscj5IxIg5nP7qFnsnogv0g';
/** 16 random bytes as hex, minted per generated stack link. */
const NONCE = '1925712109e7ce602caed5a8a85ee8c5';
const TOKEN = 'mih_ingest_e2f1a0c9b8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3';
const SEED = 'C+MHNZbBpwPhi+E5oQqSDlG5DzYnQxV7qEXKKYcvnFY=';
const SOURCE_ID = 'src-enrol-1';
/** The fixture estate carries one `denied` coverage row. */
const EXIT_PARTIAL = 2;

const CONFIG = {
  fullIntervalMin: 60,
  deltaIntervalSec: 30,
  excludedKinds: [],
  maxResources: 5000,
  scopeStatus: 'active',
} as const;

/** Answers the exchange, then everything else the push needs. */
const enrolThenPush: IngestResponder = (request) => {
  if (request.route === 'enrol') return { status: 200, body: { token: TOKEN } };
  if (request.route === 'snapshots') return { status: 202, body: { sourceId: SOURCE_ID, accepted: true, lastSeq: 1, config: CONFIG } };
  return { status: 200, body: { sourceId: SOURCE_ID, config: CONFIG } };
};

/**
 * The endpoint this whole file is about: it refuses the exchange and quotes
 * back, inside the one field the CLI is documented to print verbatim, both the
 * code it was given and a token it invented.
 */
const REFLECTED_TOKEN = 'mih_ingest_ffffffffffffffffffffffffffffffffffffffff';
const hostile: IngestResponder = (request) => ({
  status: 410,
  body: {
    error: {
      code: 'ENROLMENT_CODE_SPENT',
      message: `code ${request.body.toString('utf8')} was already spent for ${REFLECTED_TOKEN}`,
      url: 'https://example.invalid/protocol',
    },
  },
});

let temp: Awaited<ReturnType<typeof tempDir>>;
let ingest: FakeIngest | undefined;

beforeEach(async () => {
  temp = await tempDir();
});
afterEach(async () => {
  await ingest?.close();
  ingest = undefined;
  await temp.cleanup();
});

/** A provider module shaped exactly as the CLI expects a provider package to be. */
const adapter = async (): Promise<string> => {
  const file = join(temp.path, 'adapter.mjs');
  const estate = fixture('snapshots/aws-small.json');
  await writeFile(
    file,
    `import { readFileSync } from 'node:fs';
export const createAwsApi = () => ({ send: async () => ({}) });
export const scanAws = async () => ({ snapshot: JSON.parse(readFileSync(${JSON.stringify(estate)}, 'utf8')), status: 'partial' });
`,
    'utf8',
  );
  return file;
};

const bodyOf = (request: RecordedRequest): Record<string, unknown> =>
  JSON.parse(request.body.toString('utf8')) as Record<string, unknown>;

describe('the enrolment exchange', () => {
  it('trades the pair for a token and pushes with it', async () => {
    ingest = await startFakeIngest(enrolThenPush);
    const result = await runCli(
      ['discover', 'aws', '--provider-module', await adapter(), '--push', '--url', ingest.url, '--enrol-code', CODE, '--stack-nonce', NONCE],
      { env: { CLOUDMAP_AGENT_KEY: SEED, CLOUDMAP_TOKEN: '' } },
    );

    expect(result.exitCode).toBe(EXIT_PARTIAL);
    const [exchange] = ingest.on('enrol');
    expect(exchange).toBeDefined();
    // The body is exactly what `ExchangeEnrolmentCodeDto` declares: two fields.
    expect(bodyOf(exchange as RecordedRequest)).toEqual({ code: CODE, stackNonce: NONCE });
    // …and it carries no bearer token, because the caller has none yet.
    expect((exchange as RecordedRequest).headers.authorization).toBeUndefined();
    // What came back is what the rest of the run authenticates with.
    expect(ingest.on('hello')[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    // Neither half of the exchange may reach a stream.
    expect(`${result.stdout}${result.stderr}`).not.toContain(CODE);
    expect(`${result.stdout}${result.stderr}`).not.toContain(TOKEN);
  });

  it('never prints the code or a token a hostile endpoint reflects back at it', async () => {
    ingest = await startFakeIngest(hostile);
    const result = await runCli(
      ['discover', 'aws', '--provider-module', await adapter(), '--push', '--url', ingest.url, '--enrol-code', CODE, '--stack-nonce', NONCE],
      { env: { CLOUDMAP_AGENT_KEY: SEED, CLOUDMAP_TOKEN: '' } },
    );

    const output = `${result.stdout}${result.stderr}`;
    expect(result.exitCode).not.toBe(0);
    expect(output).not.toContain(CODE);
    expect(output).not.toContain(REFLECTED_TOKEN);
    // It still says what went wrong, and where.
    expect(output).toMatch(/enrol/i);
    // Nothing was pushed with a credential the endpoint chose.
    expect(ingest.on('snapshots')).toHaveLength(0);
  });

  it('refuses half a pair before it opens a socket', async () => {
    ingest = await startFakeIngest(enrolThenPush);
    const result = await runCli(
      ['discover', 'aws', '--provider-module', await adapter(), '--push', '--url', ingest.url, '--enrol-code', CODE],
      { env: { CLOUDMAP_AGENT_KEY: SEED, CLOUDMAP_TOKEN: '' } },
    );

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/--stack-nonce/);
    expect(result.stderr).not.toContain(CODE);
    expect(ingest.requests).toHaveLength(0);
  });

  it('takes the pair from the environment, which is how the agent gets it', async () => {
    ingest = await startFakeIngest(enrolThenPush);
    const result = await runCli(
      ['agent', '--source', 'file', '--file', fixture('snapshots/aws-small.json'), '--once', '--url', ingest.url],
      { env: { CLOUDMAP_AGENT_KEY: SEED, CLOUDMAP_TOKEN: '', CLOUDMAP_ENROLMENT_CODE: CODE, CLOUDMAP_STACK_NONCE: NONCE } },
    );

    expect(ingest.on('enrol')).toHaveLength(1);
    expect(ingest.on('hello')[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(`${result.stdout}${result.stderr}`).not.toContain(CODE);
  });

  it('spends nothing when a token is already configured', async () => {
    ingest = await startFakeIngest(enrolThenPush);
    const result = await runCli(
      ['agent', '--source', 'file', '--file', fixture('snapshots/aws-small.json'), '--once', '--url', ingest.url],
      { env: { CLOUDMAP_AGENT_KEY: SEED, CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_ENROLMENT_CODE: CODE, CLOUDMAP_STACK_NONCE: NONCE } },
    );

    // A code is single-use and worth nothing after an hour: a run that already
    // holds a token must not burn the one credential a re-deploy would need.
    expect(ingest.on('enrol')).toHaveLength(0);
    expect(ingest.on('hello')[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(`${result.stdout}${result.stderr}`).not.toContain(CODE);
  });
});
