/**
 * WebGPU 直射场的逐 AP 版本。
 *
 * 输出 `apIndex * pixelCount + pixel` 的 dBm，CPU 侧可再叠加反射/绕射/散射。
 * 仍是原型：不接入生产热力图。
 */
import { dispatchProbe } from './direct-dispatch.js';
import type { DirectFieldInput } from './direct-field.js';
import { syntheticDirectFieldInput } from './direct-field.js';

export interface DirectFieldPerApResult {
	dbm: Float32Array;
	apCount: number;
	pixels: number;
	ms: number;
}

const WALL_THRESHOLD = 128;

function wallAt(
	mask: NonNullable<DirectFieldInput['wallMask']>,
	x: number,
	y: number
): boolean {
	const px = Math.floor(x - mask.originX);
	const py = Math.floor(y - mask.originY);
	if (px < 0 || py < 0 || px >= mask.width || py >= mask.height) return false;
	return mask.data[py * mask.width + px]! >= WALL_THRESHOLD;
}

function wallCrossings(
	mask: NonNullable<DirectFieldInput['wallMask']>,
	ax: number,
	ay: number,
	bx: number,
	by: number
): number {
	const dx = bx - ax;
	const dy = by - ay;
	const length = Math.hypot(dx, dy);
	if (!(length > 0)) return 0;
	const steps = Math.max(1, Math.ceil(length / 0.75));
	let previous = wallAt(mask, ax, ay);
	let count = 0;
	for (let step = 1; step <= steps; step++) {
		const t = step / steps;
		const wall = wallAt(mask, ax + dx * t, ay + dy * t);
		if (wall && !previous) count++;
		previous = wall;
	}
	return count;
}

/** CPU 参考：每个 AP 一张电平图。 */
export function directFieldPerApCpu(input: DirectFieldInput): DirectFieldPerApResult {
	const started = performance.now();
	const pixels = input.width * input.height;
	const dbm = new Float32Array(pixels * input.aps.length);
	for (let apIndex = 0; apIndex < input.aps.length; apIndex++) {
		const ap = input.aps[apIndex]!;
		const offset = apIndex * pixels;
		for (let py = 0; py < input.height; py++) {
			const wy = input.originY + (py + 0.5) * input.texel;
			for (let px = 0; px < input.width; px++) {
				const wx = input.originX + (px + 0.5) * input.texel;
				const dx = wx - ap.x;
				const dy = wy - ap.y;
				const horizontalM = Math.hypot(dx, dy) / input.worldUnitsPerMeter;
				const distanceM = Math.max(0.1, Math.hypot(horizontalM, ap.verticalGapM));
				const fspl = -27.55 + 20 * Math.log10(ap.frequencyMhz) + 20 * Math.log10(distanceM);
				const wallLoss = input.wallMask
					? wallCrossings(input.wallMask, ap.x, ap.y, wx, wy) * input.wallMask.wallLossDb
					: 0;
				dbm[offset + py * input.width + px] =
					ap.powerDbm - fspl - wallLoss - ap.slabLossDb;
			}
		}
	}
	return { dbm, apCount: input.aps.length, pixels, ms: performance.now() - started };
}

const SHADER_PER_AP = /* wgsl */ `
struct Uniforms {
	width: u32,
	height: u32,
	apCount: u32,
	maskWidth: u32,
	maskHeight: u32,
	maskOriginX: f32,
	maskOriginY: f32,
	texel: f32,
	worldUnitsPerMeter: f32,
	wallLossDb: f32,
	originX: f32,
	originY: f32,
	pad0: f32,
	pad1: f32,
};

struct Ap {
	x: f32,
	y: f32,
	power: f32,
	frequencyMhz: f32,
	verticalGapM: f32,
	slabLossDb: f32,
	wallLossDb: f32,
	pad: f32,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> aps: array<Ap>;
@group(0) @binding(2) var<storage, read> maskBits: array<u32>;
@group(0) @binding(3) var<storage, read_write> out: array<f32>;

fn wallAt(x: f32, y: f32) -> bool {
	if (u.maskWidth == 0u || u.maskHeight == 0u) { return false; }
	let px = i32(floor(x - u.maskOriginX));
	let py = i32(floor(y - u.maskOriginY));
	if (px < 0 || py < 0 || px >= i32(u.maskWidth) || py >= i32(u.maskHeight)) { return false; }
	let index = u32(py) * u.maskWidth + u32(px);
	let bits = maskBits[index >> 2u];
	let value = (bits >> ((index & 3u) * 8u)) & 255u;
	return value >= 128u;
}

fn wallCrossings(ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
	if (u.maskWidth == 0u || u.maskHeight == 0u) { return 0.0; }
	let dx = bx - ax;
	let dy = by - ay;
	let length = sqrt(dx * dx + dy * dy);
	if (length <= 0.0) { return 0.0; }
	let steps = max(1u, u32(ceil(length / 0.75)));
	var previous = wallAt(ax, ay);
	var count = 0u;
	for (var step = 1u; step <= steps; step = step + 1u) {
		let t = f32(step) / f32(steps);
		let wall = wallAt(ax + dx * t, ay + dy * t);
		if (wall && !previous) { count = count + 1u; }
		previous = wall;
	}
	return f32(count);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
	if (gid.x >= u.width || gid.y >= u.height || gid.z >= u.apCount) { return; }
	let ap = aps[gid.z];
	let wx = u.originX + (f32(gid.x) + 0.5) * u.texel;
	let wy = u.originY + (f32(gid.y) + 0.5) * u.texel;
	let dx = wx - ap.x;
	let dy = wy - ap.y;
	let horizontalM = sqrt(dx * dx + dy * dy) / u.worldUnitsPerMeter;
	let distanceM = max(0.1, sqrt(horizontalM * horizontalM + ap.verticalGapM * ap.verticalGapM));
	let fspl = -27.55 + 20.0 * log2(ap.frequencyMhz) / log2(10.0) + 20.0 * log2(distanceM) / log2(10.0);
	let wallLoss = wallCrossings(ap.x, ap.y, wx, wy) * ap.wallLossDb;
	let level = ap.power - fspl - wallLoss - ap.slabLossDb;
	let index = gid.z * u.width * u.height + gid.y * u.width + gid.x;
	out[index] = level;
}
`;

export async function directFieldPerApGpu(
	input: DirectFieldInput
): Promise<DirectFieldPerApResult | null> {
	const result = await dispatchProbe(input, SHADER_PER_AP, true);
	if (!result) return null;
	return { dbm: result.data, apCount: input.aps.length, pixels: input.width * input.height, ms: result.ms };
}

export interface GpuPerApProbe {
	supported: boolean;
	reason?: string;
	cpuMs: number;
	gpuMs: number;
	pixels: number;
	apCount: number;
	maxAbsErrorDb: number;
	meanAbsErrorDb: number;
}

export async function runGpuPerApProbe(): Promise<GpuPerApProbe> {
	const input = syntheticDirectFieldInput();
	const cpu = directFieldPerApCpu(input);
	const gpu = await directFieldPerApGpu(input);
	if (!gpu) {
		return {
			supported: false,
			reason: 'WebGPU adapter/device unavailable',
			cpuMs: cpu.ms,
			gpuMs: 0,
			pixels: cpu.pixels,
			apCount: cpu.apCount,
			maxAbsErrorDb: 0,
			meanAbsErrorDb: 0
		};
	}
	let maxAbsErrorDb = 0;
	let sum = 0;
	for (let i = 0; i < cpu.dbm.length; i++) {
		const error = Math.abs(cpu.dbm[i]! - gpu.dbm[i]!);
		maxAbsErrorDb = Math.max(maxAbsErrorDb, error);
		sum += error;
	}
	return {
		supported: true,
		cpuMs: cpu.ms,
		gpuMs: gpu.ms,
		pixels: cpu.pixels,
		apCount: cpu.apCount,
		maxAbsErrorDb,
		meanAbsErrorDb: sum / cpu.dbm.length
	};
}
