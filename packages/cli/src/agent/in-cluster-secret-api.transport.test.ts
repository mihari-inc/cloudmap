// SPDX-License-Identifier: MIT

/**
 * The transport the agent's key travels through, against real TLS servers on
 * the loopback interface: which server it accepts, and what it does when one
 * does not answer.
 *
 * The certificates are made for the run by `openssl` and thrown away with the
 * temporary directory. Where there is no `openssl` these tests are skipped,
 * and the transport is then covered by a real cluster only.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { tempDir } from '../testing.js';
import { sendToApiServer } from './in-cluster-secret-api.js';

const hasOpenssl = spawnSync('openssl', ['version']).status === 0;

interface Certificate {
  readonly key: string;
  readonly cert: string;
}

/** A self-signed certificate naming one IP address: its own authority. */
const certificateFor = (dir: string, name: string, address: string): Certificate => {
  const key = join(dir, `${name}.key`);
  const cert = join(dir, `${name}.crt`);
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=kubernetes', '-addext', `subjectAltName=IP:${address}`],
    { stdio: 'ignore' },
  );
  return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
};

interface Listening {
  readonly url: string;
  readonly seen: string[];
  readonly close: () => Promise<void>;
}

/** A TLS server that records the `authorization` header of every request it receives. */
const listen = async (certificate: Certificate): Promise<Listening> => {
  const seen: string[] = [];
  const server: Server = createServer({ key: certificate.key, cert: certificate.cert }, (request, response) => {
    seen.push(request.headers.authorization ?? '');
    if (request.url === '/silent') return;
    if (request.url === '/moved') {
      response.writeHead(307, { location: '/elsewhere' });
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"kind":"Secret"}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `https://127.0.0.1:${String(port)}`,
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

describe.skipIf(!hasOpenssl)('sendToApiServer', () => {
  let temp: Awaited<ReturnType<typeof tempDir>>;
  let own: Certificate;
  let other: Certificate;
  let server: Listening;
  let misnamed: Listening;
  let misnamedCertificate: Certificate;

  beforeAll(async () => {
    temp = await tempDir();
    own = certificateFor(temp.path, 'own', '127.0.0.1');
    other = certificateFor(temp.path, 'other', '127.0.0.1');
    misnamedCertificate = certificateFor(temp.path, 'misnamed', '10.96.0.1');
    server = await listen(own);
    misnamed = await listen(misnamedCertificate);
  });
  afterAll(async () => {
    await server.close();
    await misnamed.close();
    await temp.cleanup();
  });

  const ask = (url: string, ca: string, timeoutMs?: number) =>
    sendToApiServer({ method: 'GET', url, headers: { authorization: 'Bearer pod-token' }, ca }, timeoutMs);

  it('reaches the server its authority signed, and hands back the status and the body', async () => {
    const answer = await ask(`${server.url}/api/v1/namespaces/mihari/secrets/key`, own.cert);

    expect(answer).toEqual({ status: 200, body: '{"kind":"Secret"}' });
    expect(server.seen).toContain('Bearer pod-token');
  });

  it('refuses a server another authority signed, before the token is sent', async () => {
    const before = server.seen.length;

    await expect(ask(`${server.url}/api`, other.cert)).rejects.toThrow();
    expect(server.seen).toHaveLength(before);
  });

  it('refuses a certificate that does not name the address it called, before the token is sent', async () => {
    await expect(ask(`${misnamed.url}/api`, misnamedCertificate.cert)).rejects.toThrow();
    expect(misnamed.seen).toHaveLength(0);
  });

  it('does not follow a redirect: the token goes to the address it was given and nowhere else', async () => {
    const before = server.seen.length;

    const answer = await ask(`${server.url}/moved`, own.cert);

    expect(answer.status).toBe(307);
    expect(server.seen).toHaveLength(before + 1);
  });

  it('gives up on a server that does not answer', async () => {
    await expect(ask(`${server.url}/silent`, own.cert, 150)).rejects.toThrow(/no answer within 150 ms/);
  });
});
