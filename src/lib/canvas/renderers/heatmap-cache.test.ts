import { expect, it, vi } from 'vitest';
import { HeatmapLayer } from './heatmap.js';

it('restores Rate and MCS probes when a previous floor is drawn from cache', () => {
	vi.useFakeTimers();
	vi.stubGlobal('requestAnimationFrame', vi.fn());
	vi.stubGlobal('ImageData', class {});
	vi.stubGlobal('document', {
		createElement: () => ({ getContext: () => ({ putImageData: vi.fn() }) })
	});
	const layer = new HeatmapLayer();
	const postMessage = vi.fn();
	const worker = { postMessage, terminate: vi.fn() } as unknown as Worker;
	layer.attachWorker(worker);
	layer.metric = 'rate';
	layer.aps = [{ id: 'ap', x: 0, y: 0, band: '5ghz' }] as HeatmapLayer['aps'];
	function render(floor: string, mcs: number) {
		layer.floorId = floor;
		layer.ensureGenerated();
		vi.advanceTimersByTime(60);
		const { id, key } = postMessage.mock.lastCall![0];
		worker.onmessage!({ data: {
			id, key, pixels: new ArrayBuffer(4), width: 1, height: 1, x0: 0, y0: 0, texel: 1,
			probeCols: 1, probeRows: 1, probeLevels: new Float32Array([mcs * 10]),
			probeMcs: new Int8Array([mcs])
		} } as MessageEvent);
	}
	try {
		render('first', 4);
		render('second', 7);
		expect(layer.probe(0, 0)?.mcs).toBe(7);
		layer.floorId = 'first';
		layer.ensureGenerated();
		expect(layer.probe(0, 0)).toMatchObject({ mcs: 4, phyMbps: 40 });
		expect(postMessage).toHaveBeenCalledTimes(2);
	} finally {
		layer.destroy();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	}
});
