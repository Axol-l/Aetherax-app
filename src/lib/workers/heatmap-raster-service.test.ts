import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeatmapInput } from '$canvas/renderers/heatmap.js';
import { HeatmapRasterService } from './heatmap-raster-service.js';

const workers = vi.hoisted(() => ({
	instances: [] as Array<{ onerror(): void; onmessageerror(): void; terminate(): void }>,
	post: vi.fn()
}));

vi.mock('./heatmap-worker.ts?worker', () => ({
	default: class {
		onerror = vi.fn();
		onmessageerror = vi.fn();
		terminate = vi.fn();
		postMessage = workers.post;
		constructor() { workers.instances.push(this); }
	}
}));

describe('heatmap raster worker', () => {
	const input = {} as HeatmapInput;
	beforeEach(() => {
		workers.instances.length = 0;
		vi.useFakeTimers();
		vi.stubGlobal('Worker', class {});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it.each(['onerror', 'onmessageerror'] as const)('settles all requests and restarts after %s', async (event) => {
		const service = new HeatmapRasterService();
		const pending = [service.request(input), service.request(input)];
		const first = workers.instances[0]!;
		first[event]();
		expect(await Promise.all(pending)).toEqual([null, null]);
		expect(first.terminate).toHaveBeenCalledOnce();
		const next = service.request(input);
		expect(workers.instances).toHaveLength(2);
		service.terminate();
		expect(await next).toBeNull();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('recovers from a failed post and a silent worker', async () => {
		const service = new HeatmapRasterService();
		workers.post.mockImplementationOnce(() => { throw new Error('clone failed'); });
		expect(await service.request(input)).toBeNull();
		const pending = service.request(input);
		vi.advanceTimersByTime(60_000);
		expect(await pending).toBeNull();
		expect(workers.instances).toHaveLength(2);
		for (const worker of workers.instances) expect(worker.terminate).toHaveBeenCalledOnce();
	});
});
