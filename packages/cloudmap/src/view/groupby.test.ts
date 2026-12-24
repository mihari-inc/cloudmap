// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';

import { isCloudmapError } from '../errors.js';
import type { SceneGraph } from '../render/scene.js';
import { emptyScene } from '../render/scene.js';
import { E_VIEW_RELAYOUT_UNAVAILABLE, createGroupByController } from './groupby.js';
import type { GroupByRequest } from './groupby.js';
import { demoScene } from './testing.js';

const other = (): SceneGraph => ({ ...emptyScene(), nodes: demoScene().nodes.slice(0, 2) });

describe('createGroupByController', () => {
  it('delegates the re-layout and swaps the scene', async () => {
    const grouped = other();
    const apply = vi.fn();
    const relayout = vi.fn(async (request: GroupByRequest) => {
      expect(request.key).toBe('region');
      expect(request.scene.nodes).toHaveLength(4);
      return grouped;
    });
    const controller = createGroupByController({ scene: demoScene, relayout, apply });

    const result = await controller.run('region');

    expect(result).toEqual({ key: 'region', scene: grouped, applied: true });
    expect(apply).toHaveBeenCalledExactlyOnceWith(grouped, 'region');
    expect(controller.key()).toBe('region');
  });

  it('rejects with a typed error when the host supplied no re-layout function', async () => {
    const controller = createGroupByController({ scene: demoScene, apply: vi.fn() });
    const error: unknown = await controller.run('region').catch((e: unknown) => e);
    expect(isCloudmapError(error) && error.code).toBe(E_VIEW_RELAYOUT_UNAVAILABLE);
    expect(controller.key()).toBeNull();
  });

  it('never applies a superseded re-layout', async () => {
    const slow = other();
    const fast = demoScene();
    const apply = vi.fn();
    const relayout = async (request: GroupByRequest): Promise<SceneGraph> => {
      if (request.key === 'slow') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return slow;
      }
      return fast;
    };
    const controller = createGroupByController({ scene: demoScene, relayout, apply });

    const first = controller.run('slow');
    const second = await controller.run('fast');
    const stale = await first;

    expect(second.applied).toBe(true);
    expect(stale.applied).toBe(false);
    expect(apply).toHaveBeenCalledExactlyOnceWith(fast, 'fast');
    expect(controller.key()).toBe('fast');
  });

  it('resolves without applying when a superseded re-layout rejects on abort', async () => {
    const fast = demoScene();
    const apply = vi.fn();
    const relayout = (request: GroupByRequest): Promise<SceneGraph> =>
      request.key === 'slow'
        ? new Promise<SceneGraph>((_resolve, reject) => {
            request.signal.addEventListener('abort', () => {
              reject(new Error('layout aborted'));
            });
          })
        : Promise.resolve(fast);
    const controller = createGroupByController({ scene: demoScene, relayout, apply });

    const first = controller.run('slow');
    const stale: unknown = first.then((value) => value as unknown, (error: unknown) => error);
    const second = await controller.run('fast');

    expect(await stale).toEqual({ key: 'slow', scene: null, applied: false });
    expect(second.applied).toBe(true);
    expect(apply).toHaveBeenCalledExactlyOnceWith(fast, 'fast');
  });

  it('resolves without applying when destroy aborts a re-layout that rejects', async () => {
    const apply = vi.fn();
    const relayout = (request: GroupByRequest): Promise<SceneGraph> =>
      new Promise<SceneGraph>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => {
          reject(new Error('layout aborted'));
        });
      });
    const controller = createGroupByController({ scene: demoScene, relayout, apply });

    const pending = controller.run('region');
    const settled: unknown = pending.then((value) => value as unknown, (error: unknown) => error);
    controller.destroy();

    expect(await settled).toEqual({ key: 'region', scene: null, applied: false });
    expect(apply).not.toHaveBeenCalled();
    expect(controller.key()).toBeNull();
  });

  it('propagates the failure of a re-layout that is still current', async () => {
    const apply = vi.fn();
    const boom = new Error('layout engine crashed');
    const relayout = (): Promise<SceneGraph> => Promise.reject(boom);
    const controller = createGroupByController({ scene: demoScene, relayout, apply });

    await expect(controller.run('region')).rejects.toBe(boom);
    expect(apply).not.toHaveBeenCalled();
    expect(controller.key()).toBeNull();
  });

  it('aborts the in-flight request on destroy and stays inert afterwards', async () => {
    const apply = vi.fn();
    let seen: AbortSignal | undefined;
    const relayout = async (request: GroupByRequest): Promise<SceneGraph> => {
      seen = request.signal;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return other();
    };
    const controller = createGroupByController({ scene: demoScene, relayout, apply });

    const pending = controller.run('region');
    controller.destroy();
    expect(seen?.aborted).toBe(true);
    expect((await pending).applied).toBe(false);
    expect(await controller.run('zone')).toEqual({ key: 'zone', scene: null, applied: false });
    expect(apply).not.toHaveBeenCalled();
  });
});
