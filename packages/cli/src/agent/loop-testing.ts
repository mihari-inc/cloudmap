// SPDX-License-Identifier: MIT

/**
 * What the tests of the loop share: a server that says yes, a fake clock, and
 * a discovery that hands over one snapshot. Never imported by the CLI.
 */
import type { Snapshot } from '@mihari/cloudmap';

import type { CliIo } from '../io.js';
import type { SigningIdentity } from '../push/credentials.js';
import type { IngestResponder } from '../testing.js';
import type { Discovery } from './discovery.js';
import type { AgentDeps, AgentOptions } from './loop.js';

export const SEED = 'C+MHNZbBpwPhi+E5oQqSDlG5DzYnQxV7qEXKKYcvnFY=';
/** The seed of another key, for a rotation made beside the agent. */
export const ROTATED_SEED = 'tR2bN0mVh7m6mQ0m5i9Vb0aUuFh1B8x0oJ0Jm3n1b2Y=';
const TOKEN = 'mih_ingest_test_token';
export const SOURCE_ID = 'src-1';

export const CONFIG = {
  fullIntervalMin: 60,
  deltaIntervalSec: 30,
  excludedKinds: [],
  maxResources: 5000,
  scopeStatus: 'active',
} as const;

/** A server that knows the agent, approved its scope and takes everything. */
export const ok: IngestResponder = (request) =>
  request.route.startsWith('config')
    ? { status: 200, body: { sourceId: SOURCE_ID, config: CONFIG } }
    : request.route === 'hello' || request.route === 'heartbeat'
      ? { status: 200, body: { sourceId: SOURCE_ID, config: CONFIG } }
      : { status: 202, body: { sourceId: SOURCE_ID, accepted: true, lastSeq: 1, config: CONFIG } };

/** What a test sees of a run. */
export interface LoopProbe {
  readonly out: () => string;
  readonly err: () => string;
  readonly delays: readonly number[];
  readonly discoveries: () => number;
  readonly setSnapshot: (next: Snapshot) => void;
}

/** A fake clock, a discovery that hands over `base`, and what the run printed, waited and discovered. */
export const loopHarness = (base: Snapshot): { readonly deps: AgentDeps; readonly discovery: Discovery; readonly probe: LoopProbe } => {
  let out = '';
  let err = '';
  let clock = 1_700_000_000_000;
  let current: Snapshot = base;
  let discoveries = 0;
  const delays: number[] = [];
  const io: CliIo = {
    write: (text) => {
      out += text;
    },
    writeErr: (text) => {
      err += text;
    },
  };
  const discovery: Discovery = {
    describe: 'test',
    selfCheck: () => Promise.resolve({ provider: 'aws', findings: [], refused: false, checked: 'test' }),
    discover: () => {
      discoveries += 1;
      return Promise.resolve({ snapshot: current, status: 'complete', redactions: [] });
    },
    close: () => Promise.resolve(),
  };
  return {
    deps: {
      io,
      now: () => {
        clock += 60_000;
        return clock;
      },
      sleep: (ms: number) => {
        delays.push(ms);
        clock += ms;
        return Promise.resolve();
      },
      random: () => 0.5,
    },
    discovery,
    probe: {
      out: () => out,
      err: () => err,
      delays,
      discoveries: () => discoveries,
      setSnapshot: (next: Snapshot) => {
        current = next;
      },
    },
  };
};

/** One agent on `url`, that keeps its key in the test. */
export const agentOptions = (url: string, key: SigningIdentity, discovery: Discovery, maxCycles: number): AgentOptions => ({
  session: {
    baseUrl: url,
    token: TOKEN,
    key,
    agent: { id: key.agentId, version: '0.1.0-test', engineVersion: '0.1.0-test', publicKey: key.publicKey },
  },
  discovery,
  maxCycles,
});

/** A discovery that works once — it introduces the scope — and fails from then on. */
export const failingAfterFirst = (discovery: Discovery): Discovery => {
  let discoveries = 0;
  return {
    ...discovery,
    discover: () => {
      discoveries += 1;
      return discoveries === 1 ? discovery.discover() : Promise.reject(new Error('the cloud API is throttling'));
    },
  };
};
