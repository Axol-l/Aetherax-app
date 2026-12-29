/** The project DOM typings do not include WebGPU. Keep its dynamic API at this boundary. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { DirectFieldInput } from './direct-field.js';

const USAGE = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
const pipelines = new WeakMap<object, Map<string, { module: any; pipeline: any }>>();

function pipelineFor(device: any, code: string) {
	let shaders = pipelines.get(device);
	if (!shaders) {
		shaders = new Map();
		pipelines.set(device, shaders);
	}
	let cached = shaders.get(code);
	if (!cached) {
		const module = device.createShaderModule({ code });
		const pipeline = device.createComputePipeline({
			layout: 'auto',
			compute: { module, entryPoint: 'main' }
		});
		cached = { module, pipeline };
		shaders.set(code, cached);
	}
	return cached.pipeline;
}

export function packBytes(data?: Uint8Array | null): Uint32Array {
	const packed = new Uint32Array(Math.max(1, Math.ceil((data?.length ?? 0) / 4)));
	if (data) new Uint8Array(packed.buffer).set(data);
	return packed;
}

/** Binding zero is the uniform. Read-only inputs and a single output follow it. */
export async function dispatchDirect(
	device: any,
	code: string,
	uniform: ArrayBuffer,
	inputs: (Float32Array | Uint32Array)[],
	width: number,
	height: number,
	layers: number,
	components = 1
) {
	const size = width * height * layers * components * 4;
	const limits = device.limits;
	const maxStorage = Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize ?? Infinity);
	const groups = [Math.ceil(width / 8), Math.ceil(height / 8), layers];
	if (!Number.isSafeInteger(size) || size <= 0 || size > maxStorage ||
		inputs.some((data) => !data.byteLength || data.byteLength > maxStorage) ||
		groups.some((n) => n > limits.maxComputeWorkgroupsPerDimension)) return null;

	const buffers: Array<{ destroy(): void }> = [];
	function allocate(bytes: number, usage: number) {
		const buffer = device.createBuffer({ size: bytes, usage });
		buffers.push(buffer);
		return buffer;
	}

	try {
		const pipeline = pipelineFor(device, code);
		const bindings = [uniform, ...inputs].map((data, i) => {
			const buffer = allocate(data.byteLength, (i ? USAGE.STORAGE : USAGE.UNIFORM) | USAGE.COPY_DST);
			device.queue.writeBuffer(buffer, 0, data);
			return buffer;
		});
		const output = allocate(size, USAGE.STORAGE | USAGE.COPY_SRC);
		const read = allocate(size, USAGE.MAP_READ | USAGE.COPY_DST);
		const bindGroup = device.createBindGroup({
			layout: pipeline.getBindGroupLayout(0),
			entries: [...bindings, output].map((buffer, binding) => ({ binding, resource: { buffer } }))
		});
		const started = performance.now();
		const encoder = device.createCommandEncoder();
		const pass = encoder.beginComputePass();
		pass.setPipeline(pipeline);
		pass.setBindGroup(0, bindGroup);
		pass.dispatchWorkgroups(...groups);
		pass.end();
		encoder.copyBufferToBuffer(output, 0, read, 0, size);
		device.queue.submit([encoder.finish()]);
		await read.mapAsync(1);
		const data = new Float32Array(read.getMappedRange().slice(0));
		read.unmap();
		return { data, ms: performance.now() - started };
	} finally {
		for (const buffer of buffers) buffer.destroy();
	}
}

export async function dispatchProbe(input: DirectFieldInput, code: string, perAp: boolean) {
	if (typeof navigator === 'undefined' || input.width <= 0 || input.height <= 0 || !input.aps.length) return null;
	let device: any;
	try {
		const adapter = await (navigator as any).gpu?.requestAdapter();
		device = await adapter?.requestDevice();
		if (!device) return null;
		const apData = new Float32Array(input.aps.length * 8);
		input.aps.forEach((ap, i) => {
			const offset = i * 8;
			apData[offset] = ap.x;
			apData[offset + 1] = ap.y;
			apData[offset + 2] = ap.powerDbm;
			apData[offset + 3] = ap.frequencyMhz;
			apData[offset + 4] = ap.verticalGapM;
			apData[offset + 5] = ap.slabLossDb;
			apData[offset + 6] = input.wallMask?.wallLossDb ?? 0;
		});

		const uniform = new ArrayBuffer(64);
		const view = new DataView(uniform);
		view.setUint32(0, input.width, true);
		view.setUint32(4, input.height, true);
		view.setUint32(8, input.aps.length, true);
		view.setUint32(12, input.wallMask?.width ?? 0, true);
		view.setUint32(16, input.wallMask?.height ?? 0, true);
		view.setFloat32(20, input.wallMask?.originX ?? 0, true);
		view.setFloat32(24, input.wallMask?.originY ?? 0, true);
		view.setFloat32(28, input.texel, true);
		view.setFloat32(32, input.worldUnitsPerMeter, true);
		view.setFloat32(36, input.wallMask?.wallLossDb ?? 0, true);
		view.setFloat32(40, input.originX, true);
		view.setFloat32(44, input.originY, true);
		return await dispatchDirect(device, code, uniform, [apData, packBytes(input.wallMask?.data)],
			input.width, input.height, perAp ? input.aps.length : 1, perAp ? 1 : 2);
	} catch {
		return null;
	} finally {
		device?.destroy();
	}
}
