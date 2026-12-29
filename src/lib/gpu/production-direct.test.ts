import { afterEach, describe, expect, it, vi } from 'vitest';
import { directFieldGpu, syntheticDirectFieldInput } from './direct-field.js';
import { directFieldPerApGpu } from './direct-field-per-ap.js';
import { productionDirectGpu, productionDirectCpu, type ProductionDirectInput } from './production-direct.js';

function input(): ProductionDirectInput {
	return {
		width: 8,
		height: 8,
		originX: 0,
		originY: 0,
		texel: 10,
		worldUnitsPerMeter: 20,
		aps: [
			{ x: 5, y: 5, referenceDbm: 20, pathLossExponent: 4, verticalGapM: 1.5, slabLossDb: 0 }
		],
		wallMask: {
			data: new Uint8Array(64),
			width: 8,
			height: 8,
			originX: 0,
			originY: 0,
			materialMap: null,
			materialDb: [],
			fallbackDb: 0,
			defaultMaterialId: 0,
			stride: 2
		}
	};
}

describe('production direct field', () => {
	it('returns one layer per AP', () => {
		const result = productionDirectCpu(input());
		expect(result.dbm).toHaveLength(64);
		expect(result.apCount).toBe(1);
		expect([...result.dbm].every(Number.isFinite)).toBe(true);
	});

	it('counts a material wall crossing', () => {
		const mask = new Uint8Array(64);
		const material = new Uint8Array(64);
		for (let y = 0; y < 8; y++) {
			mask[y * 8 + 6] = 1;
			material[y * 8 + 6] = 2;
		}
		const base = productionDirectCpu(input());
		const withWall = productionDirectCpu({
			...input(),
			wallMask: {
				...input().wallMask!,
				data: mask,
				materialMap: material,
				materialDb: [0, 4, 9, 0],
				stride: 1
			}
		});
		const pixel = 3 * 8 + 7;
		expect(withWall.dbm[pixel]!).toBeLessThan(base.dbm[pixel]! - 4);
	});
});

describe('GPU lifecycle', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('falls back without a browser and skips empty dispatches', async () => {
		vi.stubGlobal('navigator', undefined);
		expect(await directFieldGpu(syntheticDirectFieldInput())).toBeNull();
		expect(await directFieldPerApGpu(syntheticDirectFieldInput())).toBeNull();
		expect(await productionDirectGpu(input())).toBeNull();
		const requestAdapter = vi.fn();
		vi.stubGlobal('navigator', { gpu: { requestAdapter } });
		expect(await productionDirectGpu({ ...input(), aps: [] })).toBeNull();
		expect(await directFieldGpu({ ...syntheticDirectFieldInput(), width: 0 })).toBeNull();
		expect(requestAdapter).not.toHaveBeenCalled();
	});

	it('destroys partial allocations and the temporary probe device on failure', async () => {
		const destroy = vi.fn();
		const device = {
			limits: { maxStorageBufferBindingSize: 1 << 25 },
			destroy: vi.fn(),
			createShaderModule: vi.fn(),
			createComputePipeline: vi.fn(() => ({})),
			createBuffer: () => ({ destroy }),
			queue: { writeBuffer: () => { throw new Error('write failed'); } }
		};
		const adapter = { requestDevice: async () => device };
		vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => adapter } });
		expect(await directFieldPerApGpu(syntheticDirectFieldInput())).toBeNull();
		expect(destroy).toHaveBeenCalledOnce();
		expect(device.destroy).toHaveBeenCalledOnce();
	});

	it('retries after rejection and device loss, caches pipelines and guards storage sizes', async () => {
		let lose!: () => void;
		const destroy = vi.fn();
		const device = {
			lost: new Promise<void>((resolve) => { lose = resolve; }),
			limits: { maxStorageBufferBindingSize: 128 },
			createShaderModule: vi.fn(),
			createComputePipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn() })),
			createBuffer: vi.fn(() => ({ destroy })),
			queue: { writeBuffer: vi.fn() },
			createBindGroup: () => { throw new Error('bind failed'); }
		};
		const requestDevice = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(device);
		const requestAdapter = vi.fn(async () => ({ requestDevice }));
		vi.stubGlobal('navigator', { gpu: { requestAdapter } });
		expect(await productionDirectGpu(input())).toBeNull();
		expect(await productionDirectGpu(input())).toBeNull();
		expect(requestDevice).toHaveBeenCalledTimes(2);
		expect(device.createBuffer).not.toHaveBeenCalled();
		device.limits.maxStorageBufferBindingSize = 512;
		for (let i = 0; i < 2; i++) expect(await productionDirectGpu(input())).toBeNull();
		expect(device.createShaderModule).toHaveBeenCalledOnce();
		expect(device.createComputePipeline).toHaveBeenCalledOnce();
		expect(destroy).toHaveBeenCalledTimes(14);
		for (const call of device.queue.writeBuffer.mock.calls) expect(call[2].byteLength).toBeGreaterThan(0);
		lose();
		await Promise.resolve();
		await productionDirectGpu(input());
		expect(requestAdapter).toHaveBeenCalledTimes(3);
	});
});
