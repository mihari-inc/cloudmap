// SPDX-License-Identifier: MIT

/**
 * The EC2 handler: the networking pass, the FR-DIS-15 long-tail pass, the
 * compute pass and the zone probe.
 */
import { scanAvailabilityZones, scanEc2Compute } from './ec2-compute.js';
import { scanEc2LongTail } from './ec2-longtail.js';
import { scanEc2Network } from './ec2-network.js';
import { okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';

/** EC2 contributes the backbone of the map and runs once per region. */
export const ec2Handler: ServiceHandler = Object.freeze({
  service: 'ec2' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const [network, longTail, compute] = await Promise.all([scanEc2Network(ctx), scanEc2LongTail(ctx), scanEc2Compute(ctx)]);
    await scanAvailabilityZones(ctx);
    const resources = [...network.resources, ...longTail.resources, ...compute.resources];
    return {
      resources,
      relationships: [...network.relationships, ...longTail.relationships, ...compute.relationships],
      coverage: [...network.coverage, ...longTail.coverage, ...compute.coverage, okRow(ctx, 'ec2', resources.length)],
    };
  },
});
