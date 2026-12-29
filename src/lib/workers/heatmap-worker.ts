/**
 * 热力图生成 Worker。
 *
 * 单层热力图的全平面扫描从主线程移到这里；结果用 OffscreenCanvas 传回。
 * 卡片缩略图仍可在主线程用 `generateFor` 生成。
 */
import { HeatmapLayer, type HeatmapInput } from '$canvas/renderers/heatmap.js';
import { registerCustomMaterials } from '$lib/domain/materials.js';
import { invalidateAttenCache, setPathLossN } from '$lib/rf/propagation.js';

interface HeatmapWorkerRequest {
	id: number;
	key: string;
	input: HeatmapInput;
}

/** 轻量采样哈希：用于检测墙体/材质掩码内容变化，避免 Worker 侧 attenCache 命中旧阴影。 */
function rasterHash(data: Uint8Array | null | undefined): string {
	if (!data) return '0';
	let h = data.length;
	const step = Math.max(1, Math.floor(data.length / 256));
	for (let i = 0; i < data.length; i += step) {
		h = (Math.imul(h, 31) + data[i]!) | 0;
	}
	return `${data.length}:${h}`;
}

function wallFingerprint(input: HeatmapInput): string {
	const cf = input.aps
		.map((ap) =>
			ap.crossFloor
				? `${ap.crossFloor.defaultMaterial}:${rasterHash(ap.crossFloor.mask.data)}:${rasterHash(ap.crossFloor.materialMap)}`
				: ''
		)
		.join(',');
	const custom = (input.customMaterials ?? [])
		.map((m) => `${m.id}:${m.typicalThickness}:${m.dbPerMeter['5ghz'] ?? 0}`)
		.join(',');
	return `${input.maskTag ?? ''}|${input.defaultMaterial}|${rasterHash(input.wallMask?.data)}|${rasterHash(input.materialMap)}|${custom}|${cf}`;
}

let lastWallFingerprint = '';

self.onmessage = (event: MessageEvent<HeatmapWorkerRequest>) => {
	const { id, key, input } = event.data;
	try {
		// 同步自定义材质；如有墙体/材质/自定义材质变化，重置 Worker 侧 attenCache。
		registerCustomMaterials(input.customMaterials ?? []);
		const fp = wallFingerprint(input);
		if (fp !== lastWallFingerprint) {
			lastWallFingerprint = fp;
			invalidateAttenCache();
		}
		// 每次按本请求设置路径损耗指数，避免跨请求残留旧值。
		setPathLossN(input.pathLossExponent && input.pathLossExponent > 0 ? input.pathLossExponent : 4);
		const layer = new HeatmapLayer();
		layer.coherent = true;
		layer.gpuDirectEnabled = false;
		layer.reflectingWalls = input.reflectingWalls ?? [];
		layer.columnObstacles = input.columns ?? [];
		layer.wallHeightM = input.wallHeightM ?? 3;
		layer.clientHeightM = input.clientHeightM ?? 1.5;
		layer.metric = input.metric ?? 'rssi';
		layer.receiverPolarizationAngleDeg = input.receiverPolarizationAngleDeg ?? 0;

		const result = layer.generateFor(input);
		if (!result) {
			self.postMessage({ id, key, pixels: null });
			return;
		}
		const context = (result.canvas as unknown as OffscreenCanvas).getContext('2d')!;
		const image = context.getImageData(0, 0, result.canvas.width, result.canvas.height);
		const probe = layer.exportProbe();
		let colored = 0;
		for (let i = 0; i < image.data.length; i += 4) {
			const r = image.data[i]!;
			const g = image.data[i + 1]!;
			const b = image.data[i + 2]!;
			const max = Math.max(r, g, b);
			const min = Math.min(r, g, b);
			if (max - min > 24 && max > 40) colored++;
		}
		self.postMessage(
			{
				id,
				key,
				pixels: image.data.buffer,
				colored,
				wallCount: input.reflectingWalls?.length ?? 0,
				wupm: input.worldUnitsPerMeter,
				wallHeightM: input.wallHeightM,
				surfaceCount: input.surfaces?.length ?? 0,
				width: image.width,
				height: image.height,
				x0: result.x0,
				y0: result.y0,
				texel: result.texel,
				probeLevels: probe?.levels,
				probeMcs: probe?.mcs,
				probeWidthMhz: probe?.widthMhz,
				probeX0: probe?.x0,
				probeY0: probe?.y0,
				probeTexel: probe?.texel,
				probeCols: probe?.cols,
				probeRows: probe?.rows
			},
			[image.data.buffer]
		);
	} catch (err) {
		console.warn('[heatmap-worker] render failed:', err);
		self.postMessage({ id, key, pixels: null });
	}
};
