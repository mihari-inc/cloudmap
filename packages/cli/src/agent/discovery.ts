// SPDX-License-Identifier: MIT

/**
 * Where a snapshot comes from.
 *
 * Five sources, one interface. `k8s`, `aws`, `azure` and `gcp` drive the
 * optional provider packages: the CLI supplies no credential of its own and
 * knows nothing about kube-apiservers, AWS APIs, Resource Graph or Cloud Asset
 * Inventory — it loads the package, asks it for the adapter over its port
 * (`KubeSource`, `AwsApi`, `ArgTransport`, `CaiSource`), and lets the provider's
 * own pipeline produce the snapshot. `file` re-reads a snapshot another tool
 * wrote, which is how a CI job or a bring-your-own collector feeds the agent.
 *
 * Whatever the source, the document is validated against `cloudmap.snapshot/v1`
 * **and re-scrubbed** before anything else happens: a provider is not trusted to
 * be correct just because it is installed, and the `file` source in particular
 * carries whatever a bring-your-own collector wrote. This is the same rule
 * `push` applies to a file on disk — the last place a secret can be caught
 * before it is signed and leaves the machine — applied once, for every source,
 * so no future source can be added without it.
 */
import { readFile } from 'node:fs/promises';

import { scrub, validateSnapshot } from '@mihari/cloudmap';
import type { Coverage, Redaction, Snapshot } from '@mihari/cloudmap';

import { CliError } from '../errors.js';
import {
  PROVIDER_ADAPTERS,
  PROVIDER_PACKAGES,
  PROVIDER_PROBES,
  loadProviderModule,
  providerExport,
} from './providers.js';
import type {
  ModuleLoader,
  ProviderModule,
  ProviderName,
} from './providers.js';
import {
  SIMULATED_ACTIONS,
  awsSimulationReport,
  kubeRulesReport,
  unavailableReport,
} from './self-check.js';
import type { SelfCheckReport } from './self-check.js';

/** A discovery source: an optional provider package, or a file another tool writes. */
export type SourceName = ProviderName | 'file';

/** Source names, in documentation order. */
export const SOURCE_NAMES: readonly SourceName[] = Object.freeze([
  'k8s',
  'aws',
  'azure',
  'gcp',
  'file',
] as const);

/** `--file` is required by the `file` source. */
export const E_DISCOVERY_FILE = 'E_DISCOVERY_FILE';
/** `--source` named something this build has no source for. */
export const E_DISCOVERY_SOURCE = 'E_DISCOVERY_SOURCE';
/** Azure discovery was asked for without the subscriptions it must read. */
export const E_DISCOVERY_SUBSCRIPTIONS = 'E_DISCOVERY_SUBSCRIPTIONS';
/** Google Cloud discovery was asked for without a Cloud Asset Inventory scope. */
export const E_DISCOVERY_SCOPE = 'E_DISCOVERY_SCOPE';

/** Environment variable the Azure deploy module sets with the subscriptions to read. */
export const AZURE_SUBSCRIPTIONS_ENV = 'CLOUDMAP_AZURE_SUBSCRIPTIONS';
/** Environment variable the Google Cloud deploy module sets with the CAI scope. */
export const GCP_SCOPE_ENV = 'CLOUDMAP_SCOPE';

/** `true` when `value` names a discovery source. */
export const isSourceName = (value: string): value is SourceName =>
  (SOURCE_NAMES as readonly string[]).includes(value);

/** What one discovery pass produced. */
export interface DiscoveryOutcome {
  readonly snapshot: Snapshot;
  /** `partial` as soon as one coverage row is not `ok` — the exit-2 condition. */
  readonly status: 'complete' | 'partial';
  /** Fields `scrub()` had to remove; non-empty means the source handed over a secret. */
  readonly redactions: readonly Redaction[];
}

/** An open discovery, reusable cycle after cycle. */
export interface Discovery {
  /** One line naming the source, for the operator. */
  readonly describe: string;
  /** Runs the start-up permission check against the credentials in play. */
  readonly selfCheck: () => Promise<SelfCheckReport>;
  /** Produces one snapshot. */
  readonly discover: () => Promise<DiscoveryOutcome>;
  /** Releases whatever the source holds (informers, sockets). */
  readonly close: () => Promise<void>;
}

/** What {@link openDiscovery} needs. Never a credential: those stay ambient. */
export interface DiscoveryRequest {
  readonly source: SourceName;
  /** `--provider-module`: load this module instead of the published package. */
  readonly module?: string | undefined;
  /** `--file`: the snapshot the `file` source re-reads. */
  readonly file?: string | undefined;
  /**
   * `--scope`: `self` or `account` on AWS, and the Cloud Asset Inventory scope
   * (`organizations/<id>`, `folders/<id>`, `projects/<id>`) on Google Cloud.
   */
  readonly scope?: string | undefined;
  /**
   * `--subscriptions`: the Azure subscriptions a pass reads.
   *
   * An input, never something discovery works out for itself: Resource Graph
   * requires an explicit list, and making the caller state it means the blast
   * radius of a pass is decided by whoever deployed the job rather than by
   * whatever the credential can see this week.
   */
  readonly subscriptions?: readonly string[] | undefined;
  /** `--regions`. */
  readonly regions?: readonly string[] | undefined;
  /** Display name of the scope. */
  readonly name?: string | undefined;
  /** `--role-arn`: the role the adapter should assume. Not a credential. */
  readonly roleArn?: string | undefined;
  /**
   * Where the AssumeRole ExternalId is to be read from (03-ARCHITECTURE §3/§10).
   *
   * The **source** travels, never the value: the CLI passes a descriptor and the
   * provider package reads it with its own `readExternalId()`, so the secret
   * never enters this process at all and cannot reach a log line, a crash dump
   * or `argv`. An inline command-line value has no variant, by construction.
   */
  readonly externalId?: ExternalIdSource | undefined;
  /** `true` when an intentional role hop was requested. */
  readonly roleHop?: boolean | undefined;
  /**
   * `true` for `cloudmap agent`, which stays up for weeks. 05-TECH-DOC §12 makes
   * the self-check mandatory there as well as under `--scope account`: a
   * long-running agent is exactly where a dedicated role is expected, so a
   * provider that cannot be asked what its credentials may do is a refusal, not
   * a printed shrug.
   */
  readonly longRunning?: boolean | undefined;
  /** Loader used instead of `import()`. */
  readonly load?: ModuleLoader | undefined;
}

/** Where the AWS provider is told to read the ExternalId from. */
export type ExternalIdSource =
  | { readonly kind: 'env' }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'stdin' };

/**
 * Turns the two flags into a source descriptor.
 *
 * @param file - `--external-id-file <path>`.
 * @param stdin - `--external-id-stdin`.
 * @returns the descriptor, or `undefined` to leave the provider on its default
 *   (`$CLOUDMAP_EXTERNAL_ID`, when it needs one at all).
 */
export const externalIdSource = (
  file: string | undefined,
  stdin: boolean | undefined,
): ExternalIdSource | undefined => {
  if (stdin === true) return { kind: 'stdin' };
  if (file !== undefined && file !== '') return { kind: 'file', path: file };
  return undefined;
};

/** `partial` as soon as a coverage row is not `ok`. */
export const statusOf = (snapshot: Snapshot): DiscoveryOutcome['status'] =>
  snapshot.coverage.every((row) => row.status === 'ok')
    ? 'complete'
    : 'partial';

/**
 * Merges extra coverage rows into an outcome — the start-up self-check's own
 * findings, which belong on the map and not only on stderr.
 *
 * `Snapshot.id` is derived from resources and relationships alone, so adding a
 * row leaves the content hash (and therefore the agent's unchanged-estate
 * heartbeat) exactly where it was; only `status` can move to `partial`, which
 * is precisely what a degraded check is meant to signal.
 *
 * @param value - the outcome to extend.
 * @param rows - rows to append; an empty list returns the input unchanged.
 * @returns a new outcome; the input is never mutated.
 */
export const withCoverage = (
  value: DiscoveryOutcome,
  rows: readonly Coverage[],
): DiscoveryOutcome => {
  if (rows.length === 0) return value;
  const snapshot: Snapshot = {
    ...value.snapshot,
    coverage: [...value.snapshot.coverage, ...rows],
  };
  return { ...value, snapshot, status: statusOf(snapshot) };
};

const outcome = async (value: unknown): Promise<DiscoveryOutcome> => {
  const scrubbed = await scrub(validateSnapshot(value));
  return {
    snapshot: scrubbed.snapshot,
    status: statusOf(scrubbed.snapshot),
    redactions: scrubbed.redactions,
  };
};

const NO_CREDENTIAL: SelfCheckReport = Object.freeze({
  provider: 'terraform',
  findings: [],
  refused: false,
  checked:
    'not applicable: this source reads a file and holds no cloud credential',
});

const fileDiscovery = (path: string): Discovery => ({
  describe: `file ${path}`,
  selfCheck: () => Promise.resolve(NO_CREDENTIAL),
  discover: async () => await outcome(JSON.parse(await readFile(path, 'utf8'))),
  close: () => Promise.resolve(),
});

/** The Kubernetes collector, as the provider package exposes it. */
interface KubeCollector {
  readonly start: () => Promise<unknown>;
  readonly stop: () => Promise<unknown> | unknown;
  readonly snapshot: () => Promise<unknown>;
}

type Factory<T> = (options: Record<string, unknown>) => T | Promise<T>;
type Review = (source: unknown) => Promise<unknown>;

/**
 * The optional permission probe of a provider module, when it ships one.
 *
 * `name` is `undefined` for a provider whose control plane has no
 * permission-simulation call at all (Azure, Google Cloud), which is not the same
 * thing as a package that omitted its probe — both end in a degraded report, and
 * neither is a crash.
 */
const probeOf = <T>(module: ProviderModule, name: string | undefined): T | undefined =>
  name !== undefined && typeof module[name] === 'function' ? (module[name] as T) : undefined;

const kubeDiscovery = async (request: DiscoveryRequest): Promise<Discovery> => {
  const module = await loadProviderModule('k8s', {
    specifier: request.module,
    load: request.load,
  });
  const createSource = providerExport<Factory<unknown>>(
    module,
    'createKubeSource',
    'k8s',
  );
  const createCollector = providerExport<Factory<KubeCollector>>(
    module,
    'createCollector',
    'k8s',
  );
  const source = await createSource({
    ...(request.name === undefined ? {} : { name: request.name }),
  });
  const collector = await createCollector({
    source,
    ...(request.name === undefined ? {} : { name: request.name }),
  });
  await collector.start();

  const review = probeOf<Review>(module, PROVIDER_PROBES.k8s);
  return {
    describe: `kubernetes cluster via ${request.module ?? '@mihari/cloudmap-k8s'}`,
    selfCheck: async () =>
      review === undefined
        ? unavailableReport(
            'kubernetes',
            'the provider package exposes no SelfSubjectRulesReview',
          )
        : await probeOrUnavailable(
            'kubernetes',
            'the SelfSubjectRulesReview was refused',
            {},
            async () => kubeRulesReport(await review(source)),
          ),
    discover: async () => await outcome(await collector.snapshot()),
    close: async () => {
      await collector.stop();
    },
  };
};

/**
 * Runs a self-check probe, degrading to an 'unavailable' report when the probe
 * itself is refused rather than letting the refusal end the run.
 *
 * This is the common case, not an edge one: a role that lacks the
 * `CloudmapSelfCheck` statement makes IAM deny `iam:SimulatePrincipalPolicy`,
 * and a cluster may deny `SelfSubjectRulesReview` outright. 05-TECH-DOC §12
 * says such a refusal leaves the check unavailable — a warning on `--scope
 * self`, a refusal on `--scope account` or a long-running agent — and never
 * aborts a discovery that is otherwise perfectly able to run.
 */
const probeOrUnavailable = async (
  provider: Parameters<typeof unavailableReport>[0],
  reason: string,
  options: Parameters<typeof unavailableReport>[2],
  run: () => Promise<SelfCheckReport>,
): Promise<SelfCheckReport> => {
  try {
    return await run();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return unavailableReport(provider, `${reason}: ${detail}`, options);
  }
};

type Scan = (
  api: unknown,
  options: Record<string, unknown>,
) => Promise<unknown>;

/**
 * The `iam:SimulatePrincipalPolicy` probe an AWS provider package exposes.
 *
 * `resourceArns` is the third argument on purpose, even though nothing passes
 * it yet: 05-TECH-DOC §12.2 specifies two simulations — one against `'*'`,
 * which sees broad grants only, and one against ≤ 10 ARNs discovered in the
 * bootstrap pass, which catches grants scoped to a single bucket or role. The
 * port carries the parameter from the start so adding call (2) later does not
 * change a contract an adapter has already been published against. Until it
 * does, `awsSimulationReport` describes itself as broad-only.
 */
type Simulate = (
  api: unknown,
  actions: readonly string[],
  resourceArns?: readonly string[],
) => Promise<unknown>;

const scanOptions = (request: DiscoveryRequest): Record<string, unknown> => ({
  ...(request.scope === undefined ? {} : { scope: request.scope }),
  ...(request.regions === undefined ? {} : { regions: request.regions }),
});

const snapshotOf = (result: unknown): unknown =>
  typeof result === 'object' && result !== null && 'snapshot' in result
    ? (result as { snapshot: unknown }).snapshot
    : result;

const awsDiscovery = async (request: DiscoveryRequest): Promise<Discovery> => {
  const module = await loadProviderModule('aws', {
    specifier: request.module,
    load: request.load,
  });
  const createApi = providerExport<Factory<unknown>>(
    module,
    'createAwsApi',
    'aws',
  );
  const scan = providerExport<Scan>(module, 'scanAws', 'aws');
  const api = await createApi({
    ...scanOptions(request),
    ...(request.roleArn === undefined ? {} : { roleArn: request.roleArn }),
    // Deliberately not named `externalId`: the provider refuses that member,
    // because it is the one an inline secret would arrive under.
    ...(request.externalId === undefined
      ? {}
      : { externalIdSource: request.externalId }),
  });
  const simulate = probeOf<Simulate>(module, PROVIDER_PROBES.aws);

  return {
    describe: `aws account via ${request.module ?? '@mihari/cloudmap-aws'} (--scope ${request.scope ?? 'self'})`,
    selfCheck: async () =>
      simulate === undefined
        ? unavailableReport(
            'aws',
            'the provider package exposes no iam:SimulatePrincipalPolicy probe',
            {
              required:
                request.scope === 'account' || request.longRunning === true,
            },
          )
        : await probeOrUnavailable(
            'aws',
            'the iam:SimulatePrincipalPolicy probe was refused',
            {
              required:
                request.scope === 'account' || request.longRunning === true,
            },
            async () =>
              awsSimulationReport(await simulate(api, SIMULATED_ACTIONS), {
                roleHop:
                  request.roleHop === true || request.roleArn !== undefined,
              }),
          ),
    discover: async () =>
      await outcome(snapshotOf(await scan(api, scanOptions(request)))),
    close: () => Promise.resolve(),
  };
};

/**
 * A discovery pass as `@mihari/cloudmap-azure` exposes it: the transport, the
 * subscriptions to read, and paging options.
 */
type AzureDiscover = (
  transport: unknown,
  subscriptions: readonly string[],
  options: Record<string, unknown>,
) => Promise<unknown>;

/** `discover(source, options)` as `@mihari/cloudmap-gcp` exposes it. */
type GcpDiscover = (
  source: unknown,
  options: Record<string, unknown>,
) => Promise<{ readonly assets: readonly unknown[]; readonly coverage?: readonly Coverage[] }>;

/** `buildSnapshot(assets, options)` as `@mihari/cloudmap-gcp` exposes it. */
type GcpBuildSnapshot = (
  assets: readonly unknown[],
  options: Record<string, unknown>,
) => Promise<unknown>;

/**
 * The report for a provider whose cloud offers no permission probe.
 *
 * Azure Resource Graph and Cloud Asset Inventory have no equivalent of
 * `iam:SimulatePrincipalPolicy` or `SelfSubjectRulesReview`: there is no call
 * that answers "what may this credential do" for the price of one request. The
 * check is therefore reported `unavailable` — it lands on the map as a coverage
 * row, so a reader sees the credentials were never vetted — but it is never a
 * refusal, not even for a long-running agent: refusing what no API can answer
 * would leave both providers impossible to run, which is the defect this wiring
 * exists to fix. §12's mandatory check binds where a probe exists.
 */
const noProbeReport = (
  provider: 'azure' | 'gcp',
  api: string,
): SelfCheckReport =>
  unavailableReport(
    provider,
    `${api} exposes no permission-simulation call, so these credentials cannot be vetted before the first read`,
  );

/**
 * The discovery inputs a deploy module exports, when the flags are absent.
 *
 * The Azure Container Apps job and the Cloud Run job both configure the agent
 * through the environment — they have no command line to pass flags on — so the
 * variables they set are read here, at the one place both `discover` and `agent`
 * go through. They are addresses, never credentials: the subscriptions to read
 * and the CAI scope to read them under.
 */
const fromEnvironment = (name: string, env: Readonly<Record<string, string | undefined>> = process.env): string | undefined => {
  const value = env[name];
  return value === undefined || value.trim() === '' ? undefined : value;
};

/** Splits a comma-separated list, dropping empties and surrounding space. */
const listOf = (value: string | undefined): readonly string[] =>
  value === undefined ? [] : value.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '');

const azureDiscovery = async (request: DiscoveryRequest): Promise<Discovery> => {
  const module = await loadProviderModule('azure', {
    specifier: request.module,
    load: request.load,
  });
  const createTransport = providerExport<Factory<unknown>>(
    module,
    PROVIDER_ADAPTERS.azure,
    'azure',
  );
  const discoverAzure = providerExport<AzureDiscover>(module, 'discover', 'azure');
  // Checked after the module loads, so a missing package still answers with the
  // install hint rather than with a flag the operator cannot use yet.
  const subscriptions = request.subscriptions ?? listOf(fromEnvironment(AZURE_SUBSCRIPTIONS_ENV));
  if (subscriptions.length === 0) {
    throw new CliError(
      E_DISCOVERY_SUBSCRIPTIONS,
      `azure discovery reads the subscriptions it is given: pass --subscriptions <id>[,<id>] or set $${AZURE_SUBSCRIPTIONS_ENV}`,
    );
  }
  const transport = await createTransport({
    ...(request.name === undefined ? {} : { name: request.name }),
  });

  return {
    describe: `azure subscriptions (${String(subscriptions.length)}) via ${request.module ?? PROVIDER_PACKAGES.azure}`,
    selfCheck: () => Promise.resolve(noProbeReport('azure', 'Azure Resource Graph')),
    discover: async () => await outcome(await discoverAzure(transport, subscriptions, {})),
    close: () => Promise.resolve(),
  };
};

const gcpDiscovery = async (request: DiscoveryRequest): Promise<Discovery> => {
  const module = await loadProviderModule('gcp', {
    specifier: request.module,
    load: request.load,
  });
  const createSource = providerExport<Factory<unknown>>(
    module,
    PROVIDER_ADAPTERS.gcp,
    'gcp',
  );
  const discoverGcp = providerExport<GcpDiscover>(module, 'discover', 'gcp');
  const buildSnapshot = providerExport<GcpBuildSnapshot>(module, 'buildSnapshot', 'gcp');
  const scope = request.scope ?? fromEnvironment(GCP_SCOPE_ENV) ?? '';
  if (scope === '') {
    throw new CliError(
      E_DISCOVERY_SCOPE,
      `gcp discovery needs the scope it reads: pass --scope organizations/<id>, folders/<id> or projects/<id>, or set $${GCP_SCOPE_ENV}`,
    );
  }
  const source = await createSource({});

  return {
    describe: `google cloud ${scope} via ${request.module ?? PROVIDER_PACKAGES.gcp}`,
    selfCheck: () => Promise.resolve(noProbeReport('gcp', 'Cloud Asset Inventory')),
    discover: async () => {
      // A refused or throttled CAI read comes back as coverage, not as a throw,
      // so the rows must reach the snapshot the provider builds from them.
      const result = await discoverGcp(source, { scope });
      return await outcome(
        await buildSnapshot(result.assets, {
          ...(result.coverage === undefined ? {} : { coverage: result.coverage }),
        }),
      );
    },
    close: () => Promise.resolve(),
  };
};

/**
 * Opens a discovery source.
 *
 * @param request - which source, and the flags that shape it.
 * @returns the open discovery; the caller must `close()` it.
 * @throws CliError when the source is unknown, `--file` is missing, or the
 *   provider package is absent or ships no adapter.
 */
export const openDiscovery = async (
  request: DiscoveryRequest,
): Promise<Discovery> => {
  if (request.source === 'file') {
    if (request.file === undefined || request.file === '') {
      throw new CliError(
        E_DISCOVERY_FILE,
        'the file source needs --file <snapshot.json>: it pushes what another tool wrote',
      );
    }
    return fileDiscovery(request.file);
  }
  if (request.source === 'k8s') return await kubeDiscovery(request);
  if (request.source === 'aws') return await awsDiscovery(request);
  if (request.source === 'azure') return await azureDiscovery(request);
  if (request.source === 'gcp') return await gcpDiscovery(request);
  throw new CliError(
    E_DISCOVERY_SOURCE,
    `unknown source '${String(request.source)}'; use ${SOURCE_NAMES.join(', ')}`,
  );
};
