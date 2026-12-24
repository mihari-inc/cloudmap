// SPDX-License-Identifier: MIT

/** Shapes and error codes shared by the Terraform / OpenTofu importers. */
import type { IacFormat } from '../registry/index.js';
import type { SensitivePath } from '../scrub/index.js';
import type { Redaction, ScrubOptions } from '../scrub/index.js';
import type { Source } from '../model/resource.js';
import type { Snapshot } from '../model/snapshot.js';

/** The input is not an object, or has no `version` field at all. */
export const E_TFSTATE_INVALID = 'E_TFSTATE_INVALID';
/** A raw state file of a format version this importer does not read (only v4 is supported). */
export const E_TFSTATE_VERSION_UNSUPPORTED = 'E_TFSTATE_VERSION_UNSUPPORTED';
/** A `terraform show -json` document whose `format_version` is not `1.x`. */
export const E_TF_SHOW_VERSION_UNSUPPORTED = 'E_TF_SHOW_VERSION_UNSUPPORTED';
/** A `terraform show -json` document without the block the importer needs. */
export const E_TF_SHOW_INVALID = 'E_TF_SHOW_INVALID';
/** `importTerraform()` could not tell which of the three documents it was given. */
export const E_IAC_FORMAT_UNKNOWN = 'E_IAC_FORMAT_UNKNOWN';
/** The document is not a CloudFormation / SAM template, or its YAML does not parse. */
export const E_CFN_INVALID = 'E_CFN_INVALID';
/** The document is not a Pulumi `DeploymentV3` stack export. */
export const E_PULUMI_INVALID = 'E_PULUMI_INVALID';
/** A Pulumi export produced with `--show-secrets`: refused whole, never partially imported. */
export const E_PULUMI_PLAINTEXT_SECRETS = 'E_PULUMI_PLAINTEXT_SECRETS';
/** The directory is not a CDK cloud assembly, or its `manifest.json` fails the schema. */
export const E_CDK_INVALID = 'E_CDK_INVALID';

/** The only raw state format version this package reads. */
export const SUPPORTED_TFSTATE_VERSION = 4;
/** The only `format_version` major this package reads. */
export const SUPPORTED_SHOW_FORMAT_MAJOR = '1';

/** Terraform attributes of one instance, verbatim except for the scrub passes. */
export type TfAttributes = Readonly<Record<string, unknown>>;

/**
 * One managed resource instance, normalised across the three input formats.
 * `attributes` are still unscrubbed here; `sensitivePaths` carries what the
 * document marked sensitive so the builder can strip it before anything else.
 */
export interface TfInstance {
  /** Full Terraform address, index included (`module.data.aws_db_instance.main`, `aws_subnet.private[0]`). */
  readonly address: string;
  /** Address without the index (`aws_subnet.private`) — the key used by `configuration` blocks. */
  readonly configAddress: string;
  /** Module address (`module.data`), empty for the root module. */
  readonly module: string;
  /** Terraform type (`aws_instance`). */
  readonly type: string;
  /** Terraform local name (`private`). */
  readonly name: string;
  /** `count` index, `for_each` key, or `null` for a single instance. */
  readonly indexKey: string | number | null;
  readonly attributes: TfAttributes;
  readonly sensitivePaths: readonly SensitivePath[];
  /** Addresses this instance depends on, as written in the document. */
  readonly dependencies: readonly string[];
}

/** A `configuration.*.expressions.*.references[]` edge, before instance expansion. */
export interface DeclaredReference {
  readonly from: string;
  readonly to: string;
  /** Expression the reference was read from (`vpc_security_group_ids`). */
  readonly attribute: string;
}

/** `resource_changes[].change.actions` values of the plan format. */
export const PLAN_ACTIONS = Object.freeze(['no-op', 'create', 'read', 'update', 'delete'] as const);
export type PlanAction = (typeof PLAN_ACTIONS)[number];

/** The single verb a set of actions means; `['delete','create']` and its mirror are a `replace`. */
export const PLAN_ACTION_KINDS = Object.freeze(['no-op', 'create', 'read', 'update', 'delete', 'replace'] as const);
export type PlanActionKind = (typeof PLAN_ACTION_KINDS)[number];

/** What a plan says about one address. */
export interface PlanChange {
  readonly address: string;
  readonly type: string;
  readonly actions: readonly PlanAction[];
  readonly action: PlanActionKind;
  /** Engine id of the matching resource, absent for edge-only types and deleted rows. */
  readonly resourceId?: string;
}

/** Plan verbs kept beside the snapshot; the snapshot itself stays a plain `declared` snapshot. */
export interface TerraformPlanOverlay {
  readonly changes: readonly PlanChange[];
  /** `resourceId` → change, for the rows that made it into the snapshot. */
  readonly byResourceId: Readonly<Record<string, PlanChange>>;
}

/** Options every importer accepts. */
export interface ImportOptions {
  /** `Snapshot.takenAt`; defaults to now. Pass a fixed value for reproducible output. */
  readonly takenAt?: string;
  /** `provenance.observedAt`; defaults to `takenAt`. */
  readonly observedAt?: string;
  /** `Snapshot.ref`; defaults to `<lineage>@<serial>` or the Terraform version. */
  readonly ref?: string;
  /** Account id for rows without an ARN; defaults to the most frequent ARN account, then `tf:<lineage>`. */
  readonly account?: string;
  /** Region for rows without an ARN or `availability_zone`. */
  readonly region?: string;
  /** Forwarded to `scrubRaw` (allowlist, `maxRawBytes`). */
  readonly scrub?: ScrubOptions;
}

/** Result of an import: a `declared` snapshot, what the scrub removed, and the plan overlay when there was one. */
export interface TerraformImport {
  readonly snapshot: Snapshot;
  readonly redactions: readonly Redaction[];
  readonly plan?: TerraformPlanOverlay;
}

/** Everything the shared builder needs from a format parser. */
export interface BuildInput {
  readonly instances: readonly TfInstance[];
  readonly source: Extract<Source, 'terraform-state' | 'terraform-plan' | 'pulumi' | 'cloudformation'>;
  /**
   * Which alias table resolves `TfInstance.type`. Terraform is the default
   * because it was the only format when the builder was written; the
   * CloudFormation, CDK and Pulumi importers set their own so one instance
   * shape covers every document.
   */
  readonly format?: IacFormat;
  readonly ref?: string;
  readonly lineage?: string;
  readonly references?: readonly DeclaredReference[];
}

/** The document is not the JSON `hcl2json` writes for a .tf file. */
export const E_HCL_INVALID = 'E_HCL_INVALID';
