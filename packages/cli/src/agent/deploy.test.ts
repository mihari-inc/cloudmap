// SPDX-License-Identifier: MIT

/**
 * The shipped systemd unit, read as the contract it is.
 *
 * A unit file is world-readable and `systemctl show` prints the command line,
 * so the rule the CLI enforces in `argv` has to hold here too: the secrets come
 * from an `EnvironmentFile`, never from `ExecStart`.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

const unitPath = fileURLToPath(new URL('../../deploy/systemd/cloudmap-agent.service', import.meta.url));
const installPath = fileURLToPath(new URL('../../deploy/systemd/install.sh', import.meta.url));

let unit: string;
let install: string;

beforeAll(async () => {
  unit = await readFile(unitPath, 'utf8');
  install = await readFile(installPath, 'utf8');
});

const directive = (name: string): string | undefined =>
  unit.split('\n').find((line) => line.startsWith(`${name}=`))?.slice(name.length + 1);

/** The `[Section]` a directive is written under, or `undefined` when it is absent. */
const sectionOf = (name: string): string | undefined => {
  let section: string | undefined;
  for (const line of unit.split('\n')) {
    if (line.startsWith('[') && line.endsWith(']')) section = line.slice(1, -1);
    if (line.startsWith(`${name}=`)) return section;
  }
  return undefined;
};

describe('cloudmap-agent.service', () => {
  it('runs the agent and puts no secret on the command line', () => {
    const exec = directive('ExecStart') ?? '';
    expect(exec).toMatch(/cloudmap agent\b/);
    expect(exec).not.toMatch(/--token|--key-env=|CLOUDMAP_TOKEN|CLOUDMAP_AGENT_KEY/);
  });

  it('reads the secrets from a file, not from the unit', () => {
    expect(directive('EnvironmentFile')).toBe('/etc/cloudmap/agent.env');
    expect(unit).not.toMatch(/^Environment=.*CLOUDMAP_(TOKEN|AGENT_KEY)/m);
  });

  it('runs unprivileged, with only its own state directory writable', () => {
    expect(directive('User')).toBe('cloudmap');
    expect(directive('NoNewPrivileges')).toBe('yes');
    expect(directive('ProtectSystem')).toBe('strict');
    expect(directive('ReadWritePaths')).toBe('/var/lib/cloudmap');
    expect(directive('StateDirectoryMode')).toBe('0700');
    expect(directive('CapabilityBoundingSet')).toBe('');
  });

  it('restarts with a rate limit, so a crash loop is not a request loop', () => {
    expect(directive('Restart')).toBe('always');
    expect(Number.parseInt(directive('RestartSec') ?? '0', 10)).toBeGreaterThanOrEqual(10);
    expect(directive('StartLimitBurst')).toBeDefined();
  });

  it('puts the rate limit where systemd reads it', () => {
    // Since v230 both directives are [Unit] keys. In [Service] systemd logs
    // "Unknown key name" and applies no limit at all, so a unit that looks
    // rate-limited restarts every RestartSec for ever.
    expect(sectionOf('StartLimitIntervalSec')).toBe('Unit');
    expect(sectionOf('StartLimitBurst')).toBe('Unit');
  });
});

describe('install.sh', () => {
  it('creates the environment file 0600 and leaves it empty of secrets', () => {
    expect(install).toMatch(/chmod 0600 "\$\{ENV_FILE\}"/);
    expect(install).toMatch(/CLOUDMAP_TOKEN=$/m);
    expect(install).toMatch(/CLOUDMAP_AGENT_KEY=$/m);
  });

  it('tells the operator to approve the fingerprint the agent prints', () => {
    expect(install).toMatch(/Fingerprint/);
  });
});
