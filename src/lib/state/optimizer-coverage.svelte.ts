/**
 * 实时覆盖估算：屏幕上这一层有多少在门限之上，供用户布点时看的那根条。
 * 对当前楼层按房间密度采样，报一个百分比。它的缓存
 * （解码后的掩码、采样网格、密度图）也只有这里用。
 */
import { debug } from '$lib/log.js';
import {
	apHeightAboveFloor,
	apSplitFor,
	apVerticalOffsetTo,
	antennaProfileFor,
	wupmForFloor
} from './ap-state.svelte.js';
import { scaleBetween } from './floor-scale.js';
import { antennaRayLossDb } from '$lib/rf/antenna.js';
import { columnLossDelta } from '$lib/rf/columns.js';
import { surfaceHeightAt, deckCrossing } from '$lib/rf/surface-height.js';
import { bestReflection, secondOrderReflection } from '$lib/rf/reflection.js';
import { reflectionPairsForAp } from '$lib/rf/path-candidates.js';
import { bandWavelengthM, diffractionPaths, edgesOf } from '$lib/rf/diffraction.js';
import { rayWallLossDb } from '$lib/rf/wall-crossings.js';
import { scatteringFactor } from '$lib/rf/scattering.js';
import { scatterSamplesForAp } from '$lib/rf/path-candidates.js';
import type { Band } from '@aetherax/channels';
import { decodeMask, type DecodedWallMask } from '$canvas/mask-codec.js';
import { decodeMaterialMask } from '$canvas/region-labels.js';
import { getMaterialDbTable } from '$lib/domain/materials.js';
import { isVoidRoomType } from '$lib/domain/room-types.js';
import { buildRoomDomain } from '$canvas/rooms.js';
import {
	ccaThresholdDbm,
	coverageMarginDb,
	coverageThresholdMarginDb,
	coverageHorizontalReach,
	slabDbOf,
	RECEIVER_SENSITIVITY_DBM,
	thermalNoiseFloorDbm
} from '$lib/rf/propagation.js';
import { makeInterferenceLookup } from '$lib/rf/channel-overlap.js';
import { contendsAt, violatesAt } from '$lib/rf/interference.js';
import { slabLossFactor, type SlabCrossing } from '$lib/rf/cross-floor.js';
import { splitWallRunLoss, wallRunLoss, type WallRun } from '$lib/rf/link-budget.js';
import {
	CAPACITY_UTILIZATION,
	apCapacityMbps,
	requiredAps,
	roomDemandMbps
} from '$lib/rf/capacity-plan.js';
import { floorState, currentFloor, getFloorSlabAttenuation, type Floor } from './floor-state.svelte.js';
import { projectMeta } from './project-meta.svelte.js';
import { wallState } from './wall-state.svelte.js';
import { minRoomRadiusWu } from './room-domain.js';
import { clipInteriorToPlanningArea, isUsablePlanningArea } from './planning-area.js';
import { apState } from '$state/ap-state.svelte.js';
import { canvasState } from '$state/canvas.svelte.js';
import { coverageBasis, dropStaleCoverage, optimizerState, floorCoverage } from './optimizer-state.svelte.js';
import { buildDensityMap, crossingSlabsFor, sourceFloorMaskFor } from './optimizer-support.js';



/** 拖动时被推迟的那次计算，见 `updateCoverage`。 */
let coverageAfterDrag: ReturnType<typeof setTimeout> | null = null;

let cachedMaskUrl: string | null = null;
/** 缓存的掩码原点放在哪。楼层平移时 URL 不会变，所以要单独记。 */
let cachedMaskOriginX = 0;
let cachedMaskOriginY = 0;
let cachedMaterialMaskUrl: string | null = null;
let cachedRoomTypeMaskUrl: string | null = null;
let cachedPlanningAreaKey = '';
let cachedMinRoomRadius = 0;
let cachedMask: DecodedWallMask | null = null;
let cachedSamples: Array<{ x: number; y: number }> | null = null;
let cachedSamplePixelIdx: number[] | null = null;
let cachedInteriorPixelCount = 0;
/** 当前覆盖采样集的室内掩膜，用来做全楼层的容量需求聚合。 */
let cachedInteriorMask: Uint8Array | null = null;
/**
 * 密度图和它的输入。为什么缓存见使用处；缓存安不安全全靠这个 key。
 */
let densityCache: Awaited<ReturnType<typeof buildDensityMap>> | null = null;
let densityCacheKey = '';
/** 正在后台构建的那个 key，避免同一个请求重复起两次。 */
let densityBuilding: string | null = null;

function densityKeyFor(width: number, height: number, floor: Floor): string {
	return [
		floor.id,
		`${width}x${height}`,
		floor.wallMask?.dataUrl ?? cachedMaskUrl ?? '',
		floor.roomTypeMask?.dataUrl ?? '',
		JSON.stringify(floor.roomDensityOverrides ?? {}),
		JSON.stringify(floor.roomCustomLabels ?? {})
	].join('|');
}

/**
 * 在后台算某层的密度图
 */
function buildDensityInBackground(
	key: string,
	width: number,
	height: number,
	floor: Floor
): void {
	if (densityBuilding === key) return;
	densityBuilding = key;
	setTimeout(() => {
		void (async () => {
			try {
				const built = await buildDensityMap(width, height, floor);
				// 算的时候楼层或掩码可能已经变了，只保留仍然符合当前楼层与 key 的结果。
				const active = currentFloor();
				if (
					!active ||
					active.id !== floor.id ||
					densityKeyFor(width, height, active) !== key
				) {
					return;
				}
				densityCache = built;
				densityCacheKey = key;
				// 先清掉用均匀权重算出的旧缓存项，否则 updateCoverage() 会直接命中缓存跳过重算。
				floorCoverage.delete(floor.id);
				await updateCoverage();
			} catch {
				// 密度图算失败就继续用均匀的那份
			} finally {
				if (densityBuilding === key) densityBuilding = null;
			}
		})();
	}, 0);
}
/** 缓存掩码的逐像素材质 id，没有就是 null。 */
let cachedMaterialData: Uint8Array | null = null;

let coverageRequest = 0;

async function ensureCoverageCache(request: number): Promise<boolean> {
	const mask = wallState.wallMask;
	if (!mask) return false;
	const floor = floorState.floors.find((f) => f.id === floorState.currentFloorId);
	const matUrl = wallState.materialMask?.dataUrl ?? null;
	const rtUrl = wallState.roomTypeMask?.dataUrl ?? null;
	const areaKey = isUsablePlanningArea(floor?.planningArea)
		? floor!.planningArea!.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(';')
		: '';
	const minRadius = minRoomRadiusWu(floorState.currentFloorId);
	if (
		mask.dataUrl === cachedMaskUrl &&
		(mask.originX ?? 0) === cachedMaskOriginX &&
		(mask.originY ?? 0) === cachedMaskOriginY &&
		matUrl === cachedMaterialMaskUrl &&
		rtUrl === cachedRoomTypeMaskUrl &&
		areaKey === cachedPlanningAreaKey &&
		minRadius === cachedMinRoomRadius &&
		cachedMask?.width === mask.width && cachedMask.height === mask.height &&
		cachedSamples
	) {
		return cachedSamples.length > 0;
	}

	// Publish decoded layers together so a new request never sees a half-updated cache.
	const decodeLayer = (layer: Floor['materialMask']) =>
		layer && layer.width === mask.width && layer.height === mask.height
			? decodeMaterialMask(layer.dataUrl, layer.width, layer.height)
			: null;
	const [decoded, material, rtData] = await Promise.all([
		decodeMask(mask.dataUrl, mask.width, mask.height),
		decodeLayer(wallState.materialMask),
		decodeLayer(wallState.roomTypeMask)
	]);
	if (request !== coverageRequest || floor !== currentFloor()) return false;
	cachedMask = decoded;
	cachedMaterialData = material;
	cachedMask.originX = mask.originX ?? 0;
	cachedMask.originY = mask.originY ?? 0;
	cachedMaskUrl = mask.dataUrl;
	cachedMaskOriginX = mask.originX ?? 0;
	cachedMaskOriginY = mask.originY ?? 0;
	cachedMaterialMaskUrl = matUrl;
	cachedRoomTypeMaskUrl = rtUrl;
	cachedPlanningAreaKey = areaKey;
	cachedMinRoomRadius = minRadius;

	// 覆盖采样集
	const { interior } = buildRoomDomain(cachedMask.data, mask.width, mask.height, {
		minRegionRadius: minRadius,
		trimWallAdjacent: true
	});

	// 空洞/中庭（Void / Atrium）不计入可覆盖室内与业务需求。
	if (rtData) {
		for (let i = 0; i < interior.length; i++) {
			if (interior[i] && isVoidRoomType(rtData[i]!)) interior[i] = 0;
		}
	}

	if (isUsablePlanningArea(floor?.planningArea)) {
		clipInteriorToPlanningArea(
			interior,
			mask.width,
			mask.height,
			mask.originX ?? 0,
			mask.originY ?? 0,
			floor!.planningArea!
		);
	}

	const interiorPixels: number[] = [];
	for (let i = 0; i < mask.width * mask.height; i++) {
		if (interior[i]) interiorPixels.push(i);
	}

	/*
	 * 实时覆盖在多少个点上采样
	 */
	const sampleCount = Math.min(140, interiorPixels.length);
	cachedInteriorPixelCount = interiorPixels.length;
	cachedInteriorMask = interior;
	const step = interiorPixels.length / sampleCount;
	cachedSamples = [];
	cachedSamplePixelIdx = [];
	for (let i = 0; i < sampleCount; i++) {
		const idx = interiorPixels[Math.floor(i * step)]!;
		cachedSamples.push({ x: idx % mask.width, y: Math.floor(idx / mask.width) });
		cachedSamplePixelIdx.push(idx);
	}

	return cachedSamples.length > 0;
}

/** 按当前 AP 位置算实时覆盖率 */
function resetCoverage(): void {
	optimizerState.coverage = 0;
	optimizerState.interference = 0;
	optimizerState.contention = 0;
	optimizerState.interferenceMeasured = false;
	optimizerState.interferenceKnown = false;
}

export async function updateCoverage(): Promise<void> {
	const request = ++coverageRequest;
	/*
	 * 在这次计算加上自己那个数之前，先把每个存下来的数字和它声称描述的方案对一遍。
	 */
	dropStaleCoverage();

	/*
	 * 拖动 AP 的时候不跑
	 */
	if (canvasState.isDragging) {
		if (coverageAfterDrag) clearTimeout(coverageAfterDrag);
		coverageAfterDrag = setTimeout(() => {
			coverageAfterDrag = null;
			if (canvasState.isDragging) return;
			// 挑空闲帧再算，和存盘一样：这是应用在主线程上最贵的活，
			// 不能压在用户松手的那一帧上。
			if (typeof requestIdleCallback === 'function') {
				requestIdleCallback(() => void updateCoverage(), { timeout: 1200 });
			} else {
				void updateCoverage();
			}
		}, 600);
		return;
	}
	if (apState.aps.length === 0 || !wallState.wallMask) {
		resetCoverage();
		return;
	}

	const curFloorId = floorState.currentFloorId;
	const basis = coverageBasis(curFloorId);
	/*
	 * 切回已经算过的楼层时直接复用该层缓存。
	 * 覆盖率和设备负载只取决于这一层的几何/AP/门限，全部包含在 basis 里。
	 */
	const cachedFloor = floorCoverage.get(curFloorId);
	if (cachedFloor && cachedFloor.basis === basis && cachedFloor.devices !== undefined) {
		debug(`[coverage] ${curFloorId} cache hit`);
		optimizerState.coverage = cachedFloor.coverage;
		optimizerState.interference = cachedFloor.interference ?? 0;
		optimizerState.contention = cachedFloor.contention ?? 0;
		optimizerState.interferenceMeasured = cachedFloor.interferenceMeasured ?? false;
		optimizerState.interferenceKnown = cachedFloor.interferenceKnown ?? false;
		return;
	}
	debug(`[coverage] ${curFloorId} cache miss`);

	const ready = await ensureCoverageCache(request);
	if (request !== coverageRequest || curFloorId !== floorState.currentFloorId) return;
	if (!ready || !cachedMask || !cachedSamples) {
		// 这一步失败时覆盖率会静默读成 0
		console.warn(
			'[optimizer] coverage unavailable:',
			cachedMask ? 'wall mask decoded' : 'wall mask NOT decoded',
			cachedSamples ? 'samples ready' : 'NO interior samples - is any room enclosed by walls?'
		);
		resetCoverage();
		return;
	}

	const { data, width, height } = cachedMask;
	const ox = cachedMask.originX ?? 0;
	const oy = cachedMask.originY ?? 0;
	const wallDb = wallState.wallAttenuation;

	// 各频段的材质表
	const materialTables = new Map<Band, number[]>();
	const tablesFor = (band: Band) => {
		let t = materialTables.get(band);
		if (!t) {
			t = getMaterialDbTable(band);
			materialTables.set(band, t);
		}
		return t;
	};

	/*
	 * 密度图缓存
	 */
	const densityFloor = currentFloor();
	const densityKey = densityKeyFor(width, height, densityFloor);
	if (densityKey !== densityCacheKey) {
		if (densityCache) densityCache = null;
		buildDensityInBackground(densityKey, width, height, densityFloor);
	}
	const densityResult = densityCache;
	const baseline = densityResult
		? densityResult.medianDensity > 0
			? densityResult.medianDensity
			: 0.3
		: 0.3;
	const sampleDensity: number[] = [];
	for (let i = 0; i < cachedSamples.length; i++) {
		if (densityResult && cachedSamplePixelIdx) {
			const raw = densityResult.map[cachedSamplePixelIdx[i]!]!;
			sampleDensity.push(raw >= 0 ? raw : baseline);
		} else {
			sampleDensity.push(1);
		}
	}
	// 密度全为 0 就退回均匀权重（免得除零）
	if (Math.max(...sampleDensity) <= 0) {
		for (let i = 0; i < sampleDensity.length; i++) sampleDensity[i] = 1;
	}

	// 把别的楼层的虚拟 AP 也当成固定信号源
	const localAps = apState.aps.filter((ap) => ap.floorId === curFloorId);
	const virtualAps: Array<
		(typeof apState.aps)[0] & {
			signalScale: number;
			verticalGapWu: number;
			source: Awaited<ReturnType<typeof sourceFloorMaskFor>>;
			sourceT: number;
			targetT: number;
			/**
			 * 这条路径穿过的每道楼板，带每道楼板所属楼层的房间类型，以及在这里摊掉的总损耗份额。
			 */
			slabs: SlabCrossing[];
		}
	> = [];
	const wupmForGap = wupmForFloor(curFloorId);
	for (const otherFloor of floorState.floors) {
		if (otherFloor.id === curFloorId) continue;
		const otherAps = apState.aps.filter((ap) => ap.floorId === otherFloor.id);
		if (otherAps.length === 0) continue;
		// 垂直间距既进距离也进损耗：隔两层的 AP 是更远，不只是衰减更多。
		//
		// 按楼层缓存
		const source = await sourceFloorMaskFor(otherFloor.id, ox, oy, curFloorId);
		const k = scaleBetween(otherFloor.id, curFloorId);
		// 楼板损耗和频段有关，所以按每个 AP 自己的频段推
		const slabsByKey = new Map<string, SlabCrossing[]>();
		for (const ap of otherAps) {
			const apHeightM = apHeightAboveFloor(ap);
			const key = `${ap.band}|${apHeightM}`;
			if (!slabsByKey.has(key)) {
				slabsByKey.set(
					key,
					(await crossingSlabsFor(
						otherFloor.id,
						curFloorId,
						projectMeta.clientHeight,
						ap.band,
						ox,
						oy,
						densityResult?.roomTypeData ?? null,
						apHeightM
					)) ?? []
				);
			}
			const split = apSplitFor(ap, curFloorId, projectMeta.clientHeight);
			virtualAps.push({
				...ap,
				x: ap.x * k,
				y: ap.y * k,
				interferenceRadius: ap.interferenceRadius * k,
				signalScale: Math.pow(10, -getFloorSlabAttenuation(curFloorId, otherFloor.id, ap.band) / 10),
				verticalGapWu: apVerticalOffsetTo(ap, curFloorId, projectMeta.clientHeight) * wupmForGap,
				source,
				sourceT: split.sourceT,
				targetT: split.targetT,
				slabs: slabsByKey.get(key) ?? []
			});
		}
	}
	if (request !== coverageRequest || curFloorId !== floorState.currentFloorId ||
		basis !== coverageBasis(curFloorId)) return;
	const allAps = [
		...localAps.map((ap) => ({
			...ap,
			signalScale: 1,
			// 同层路径在「安装高度」关掉时是平的，开了之后就是 AP 与客户端的高度差。
			verticalGapWu: apVerticalOffsetTo(ap, curFloorId, projectMeta.clientHeight) * wupmForGap,
			source: null as Awaited<ReturnType<typeof sourceFloorMaskFor>>,
			sourceT: 0,
			targetT: 0,
			slabs: [] as SlabCrossing[]
		})),
		...virtualAps
	];

	// 覆盖就是（按密度加权的）楼面里，落在至少一个 AP 覆盖圈内的比例
	const columnObstacles = (currentFloor()?.columns ?? []).map((column) => ({
		shape: column.shape,
		ax: column.ax,
		ay: column.ay,
		bx: column.bx,
		by: column.by,
		material: column.material
	}));
	let coveredWeight = 0;
	let totalWeight = 0;

	const surfaces = currentFloor().surfaces ?? [];
	const surfaceWupm = wupmForFloor(curFloorId);
	/*
	 * 射线能反射的墙段
	 */
	const reflectingWalls = (currentFloor().walls ?? []).map((wall) => ({
		ax: wall.ax,
		ay: wall.ay,
		bx: wall.bx,
		by: wall.by,
		material: wall.material
	}));
	const reflectionReach = 24 * surfaceWupm;
	const secondOrderPairs = allAps.map((ap) =>
		reflectingWalls.length > 0
			? reflectionPairsForAp(reflectingWalls, ap.band as Band, 8)
			: []
	);
	/** 每个墙头都是刀锋，用来算墙后面的阴影。 */
	const diffractionEdges =
		reflectingWalls.length > 0
			? edgesOf(reflectingWalls, (currentFloor()?.ceilingHeight ?? 3) * wupmForGap)
			: [];
	const sampleHeightWu = cachedSamples.map(
		(sample) => surfaceHeightAt(surfaces, sample.x + ox, sample.y + oy) * surfaceWupm
	);
	const apMargins: number[][] = allAps.map(() => []);
	const bestMargins: number[] = [];
	const floorHeightM = currentFloor()?.ceilingHeight ?? 3;
	const scatterByAp = allAps.map((ap) =>
		scatterSamplesForAp(
			{ x: ap.x, y: ap.y },
			reflectingWalls,
			ap.band as Band,
			1 / surfaceWupm,
			floorHeightM
		)
	);

	/*
	 * 干扰在这里按这个方案实际的信道量出来。
	 */
	const channels = allAps.map((ap) => ap.assignedChannel ?? 0);
	/** 每个 AP 都有信道，所以这是个实测值，不是上界。 */
	const bands = allAps.map((ap) => ap.band);
	const widths = allAps.map((ap) => ap.channelWidth);
	const overlap = makeInterferenceLookup(bands, widths, undefined, apState.regulatoryDomain);
	const ccaLimit = ccaThresholdDbm(Math.min(...widths)) - RECEIVER_SENSITIVITY_DBM;
	const horizon = Math.min(0, ccaLimit - coverageThresholdMarginDb());
	let contendedWeight = 0;
	const channelsKnown = channels.every((channel) => channel > 0);
	const margins = new Float64Array(allAps.length);
	let degradedWeight = 0;

	for (let i = 0; i < cachedSamples.length; i++) {
		const sample = cachedSamples[i]!;
		const sx = sample.x + ox;
		const sy = sample.y + oy;
		let bestMargin = -Infinity;
		margins.fill(-Infinity);
		let sourceIndex = 0;
		for (const ap of allAps) {
			const index = sourceIndex++;
			const dx = sample.x - (ap.x - ox);
			const dy = sample.y - (ap.y - oy);
			// AP 和客户端的高度差，再减掉客户端脚下踩的东西。
			const vertical = ap.verticalGapWu - (sampleHeightWu[i] ?? 0);
			const verticalAbs = Math.abs(vertical);
			const horiz = Math.sqrt(dx * dx + dy * dy);

			if (horiz > coverageHorizontalReach(ap.interferenceRadius / wupmForGap, 0, 0, horizon) * wupmForGap) {
				continue;
			}
			// 跨层路径按三维算，和热力图一致。
			const dist = vertical !== 0 ? Math.hypot(horiz, vertical) : horiz;
			const slabDb = slabDbOf(ap.signalScale);
			const crossings = ap.slabs;
			const slabLoss =
				crossings && crossings.length > 0
					? slabDb * slabLossFactor(crossings, ap.x - ox, ap.y - oy, sample.x, sample.y)
					: slabDb;
			if (
				horiz >=
				coverageHorizontalReach(
					ap.interferenceRadius / wupmForGap,
					slabLoss,
					verticalAbs / wupmForGap,
					horizon
				) *
					wupmForGap
			) {
				continue;
			}
			const targetRun: WallRun = {
				mask: data,
				width,
				height,
				materialMask: cachedMaterialData,
				materialDb: tablesFor(ap.band),
				fallbackDb: wallDb,
				originX: ox,
				originY: oy,
				defaultMaterialId: wallState.wallMaterial
			};
			const sourceRun: WallRun | null = ap.source
				? {
						mask: ap.source.data,
						width: ap.source.width,
						height: ap.source.height,
						materialMask: ap.source.materialMask,
						materialDb: tablesFor(ap.band),
						fallbackDb: ap.source.materialMask
							? (tablesFor(ap.band)[ap.source.defaultMaterial] ?? wallDb)
							: wallDb,
						originX: ap.source.originX,
						originY: ap.source.originY,
						defaultMaterialId: ap.source.defaultMaterial
					}
				: null;
			// 路径离开本层时要在两张图上各推进一段：先走 AP 自己那层到楼板交点，再从交点走本层到采样点。
			const splitLoss = sourceRun
				? splitWallRunLoss(
						sourceRun,
						targetRun,
						ap.sourceT,
						ap.targetT,
						{ x: ap.x, y: ap.y },
						{ x: sample.x + ox, y: sample.y + oy },
						1
					)
				: null;
			let dbLoss =
				splitLoss ??
				// `WallRun` takes world coordinates; `sample` is in mask pixels.
				wallRunLoss(
					targetRun,
					{ x: ap.x, y: ap.y },
					{ x: sample.x + ox, y: sample.y + oy },
					1
				);
			dbLoss += columnLossDelta(
				columnObstacles,
				{ x: ap.x, y: ap.y },
				{ x: sample.x + ox, y: sample.y + oy },
				ap.band,
				tablesFor(ap.band),
				wupmForGap,
				dbLoss
			);

			const wallLossDb = dbLoss;
			dbLoss += slabLoss;

			const deck =
				(sampleHeightWu[i] ?? 0) > 0
					? deckCrossing(
							surfaces,
							sample.x + ox,
							sample.y + oy,
							vertical / surfaceWupm + projectMeta.clientHeight
						)
					: null;
			const deckLoss = deck ? deck.lossDb : 0;
			if (deckLoss > 0) dbLoss += deckLoss;
			const apProfile = antennaProfileFor(ap);
			dbLoss += antennaRayLossDb(apProfile, vertical, dx, dy);
			const radiusM = ap.interferenceRadius / wupmForGap;
			const margin = coverageMarginDb(dist / wupmForGap, radiusM) - dbLoss;
			if (margin > bestMargin) bestMargin = margin;
			if (margin > margins[index]!) margins[index] = margin;
			apMargins[index]!.push(margin);
			/*
			 * 绕过墙头的绕射，墙挡得越多它的分量越大
			 */
			const diffractionGate = Math.min(1, Math.max(0, (wallLossDb - 3) / 6));
			if (diffractionGate > 0 && diffractionEdges.length > 0) {
				const paths = diffractionPaths(
					{ x: ap.x, y: ap.y, z: vertical },
					{ x: sx, y: sy, z: 0 },
					diffractionEdges,
					bandWavelengthM(ap.band as '2.4ghz' | '5ghz' | '6ghz'),
					undefined,
					undefined,
					1 / wupmForGap,
					(edge) =>
						rayWallLossDb(
							{ x: ap.x, y: ap.y },
							{ x: edge.x, y: edge.y },
							reflectingWalls,
							ap.band as Band,
							edge.wallIndices ?? []
						) <= 1e-9 &&
						rayWallLossDb(
							{ x: edge.x, y: edge.y },
							{ x: sx, y: sy },
							reflectingWalls,
							ap.band as Band,
							edge.wallIndices ?? []
						) <= 1e-9,
					4
				);
				let diffractedMw = 0;
				for (const path of paths) {
					if (!(path.lossDb > 0)) continue;
					const edgeAntLoss = antennaRayLossDb(
						apProfile,
						vertical - path.z,
						path.x - ap.x,
						path.y - ap.y
					);
					const diffractedMargin =
						coverageMarginDb((path.d1 + path.d2) / wupmForGap, radiusM) -
						path.lossDb -
						slabLoss -
						deckLoss -
						edgeAntLoss;
					diffractedMw += 10 ** (diffractedMargin / 10);
				}
				if (diffractedMw > 0) {
					const diffractedMargin = 10 * Math.log10(diffractedMw);
					const blended = margin + diffractionGate * (diffractedMargin - margin);
					if (blended > bestMargin) bestMargin = blended;
					if (blended > margins[index]!) margins[index] = blended;
				}
			}

			if (reflectingWalls.length > 0) {
				const bounce = bestReflection(
					{ x: ap.x, y: ap.y },
					{ x: sx, y: sy },
					reflectingWalls,
					ap.band as Band,
					reflectionReach
				);
				if (bounce) {
					const legLoss =
						rayWallLossDb(
							{ x: ap.x, y: ap.y },
							{ x: bounce.x, y: bounce.y },
							reflectingWalls,
							ap.band as Band,
							[bounce.wallIndex]
						) +
						rayWallLossDb(
							{ x: bounce.x, y: bounce.y },
							{ x: sx, y: sy },
							reflectingWalls,
							ap.band as Band,
							[bounce.wallIndex]
						);
					const bounceAntLoss = antennaRayLossDb(
						apProfile,
						vertical,
						bounce.x - ap.x,
						bounce.y - ap.y
					);
					const bounceDistM = Math.hypot(bounce.length, vertical) / wupmForGap;
					const reflectedMargin =
						coverageMarginDb(bounceDistM, radiusM) +
						10 * Math.log10(bounce.powerRatio) -
						legLoss -
						slabLoss -
						deckLoss -
						bounceAntLoss;
					if (reflectedMargin > bestMargin) bestMargin = reflectedMargin;
					if (reflectedMargin > margins[index]!) margins[index] = reflectedMargin;
				}

				for (const pair of secondOrderPairs[index]!) {
					const second = secondOrderReflection(
						{ x: ap.x, y: ap.y },
						{ x: sx, y: sy },
						reflectingWalls,
						pair,
						ap.band as Band
					);
					if (!second) continue;
					const legLoss =
						rayWallLossDb(
							{ x: ap.x, y: ap.y },
							{ x: second.x, y: second.y },
							reflectingWalls,
							ap.band as Band,
							[second.wallIndex]
						) +
						rayWallLossDb(
							{ x: second.x, y: second.y },
							{ x: second.x2, y: second.y2 },
							reflectingWalls,
							ap.band as Band,
							[second.wallIndex, second.wallIndex2]
						) +
						rayWallLossDb(
							{ x: second.x2, y: second.y2 },
							{ x: sx, y: sy },
							reflectingWalls,
							ap.band as Band,
							[second.wallIndex2]
						);
					const secondAntLoss = antennaRayLossDb(
						apProfile,
						vertical,
						second.x - ap.x,
						second.y - ap.y
					);
					const secondDistM = Math.hypot(second.length, vertical) / wupmForGap;
					const reflectedMargin =
						coverageMarginDb(secondDistM, radiusM) +
						10 * Math.log10(second.powerRatio * second.powerRatio2) -
						legLoss -
						slabLoss -
						deckLoss -
						secondAntLoss;
					if (reflectedMargin > bestMargin) bestMargin = reflectedMargin;
					if (reflectedMargin > margins[index]!) margins[index] = reflectedMargin;
				}

				for (const scatter of scatterByAp[index]!) {
					if (
						rayWallLossDb(
							{ x: scatter.x, y: scatter.y },
							{ x: sx, y: sy },
							reflectingWalls,
							ap.band as Band,
							[scatter.wallIndex]
						) > 1e-9
					) {
						continue;
					}
					const d1M =
						Math.hypot(scatter.x - ap.x, scatter.y - ap.y, vertical - scatter.z) /
						surfaceWupm;
					const d2M =
						Math.hypot(sx - scatter.x, sy - scatter.y, scatter.z) / surfaceWupm;
					const d1Clamped = Math.max(0.5, d1M);
					const d2Clamped = Math.max(0.5, d2M);
					const sumM = d1Clamped + d2Clamped;
					const spreading =
						(sumM * sumM) / (d1Clamped * d1Clamped * d2Clamped * d2Clamped);
					const effArea = Math.min(1, scatter.areaM2 * spreading);
					const factor =
						scatteringFactor({
							wall: scatter.wall,
							ap: { x: ap.x, y: ap.y },
							hit: { x: scatter.x, y: scatter.y },
							target: { x: sx, y: sy },
							material: scatter.wall.material,
							band: ap.band as Band,
							normalization: scatter.directiveNorm
						}) * effArea;
					if (factor <= 0) continue;
					const scatterAntLoss = antennaRayLossDb(
						apProfile,
						vertical - scatter.z,
						scatter.x - ap.x,
						scatter.y - ap.y
					);
					const scatteredMargin =
						coverageMarginDb(d1M + d2M, radiusM) +
						10 * Math.log10(factor) -
						slabLoss -
						deckLoss -
						scatterAntLoss;
					if (scatteredMargin > bestMargin) bestMargin = scatteredMargin;
					if (scatteredMargin > margins[index]!) margins[index] = scatteredMargin;
				}
			}
		}
		const w = sampleDensity[i] ?? 1;
		bestMargins.push(bestMargin);
		if (bestMargin >= coverageThresholdMarginDb()) coveredWeight += w;
		if (channelsKnown && contendsAt(margins, channels, allAps.length, 0, ccaLimit, overlap)) {
			contendedWeight += w;
		}
		for (let k = 0; k < margins.length; k++) {
			if (!(margins[k]! > 0)) margins[k] = -Infinity;
		}
		if (channelsKnown && violatesAt(margins, channels, allAps.length, 0, bands, overlap)) degradedWeight += w;
		totalWeight += w;
	}

	optimizerState.coverage = totalWeight > 0 ? Math.round((coveredWeight / totalWeight) * 100) : 0;
	optimizerState.interferenceMeasured = channelsKnown && totalWeight > 0;
	optimizerState.interferenceKnown = channelsKnown;
	optimizerState.interference = totalWeight > 0 ? Math.round(100 * degradedWeight / totalWeight) : 0;
	optimizerState.contention = totalWeight > 0 ? Math.round(100 * contendedWeight / totalWeight) : 0;

	// debug(
	// 	`[coverage] ${cachedSamples.length} samples × ${apState.aps.length} APs in ${Math.round(performance.now() - coverageStarted)} ms`
	// );

	// 缓存每层的覆盖率（用采样点数当面积权重）
	const pixelsPerSample =
		cachedSamples.length > 0 ? cachedInteriorPixelCount / cachedSamples.length : 0;
	const areaPerPixel = 1 / (wupmForGap * wupmForGap);
	let devices = densityResult
		? sampleDensity.reduce((sum, value) => sum + value, 0) * pixelsPerSample * areaPerPixel
		: 0;
	let demandMbps = 0;
	const capacityAssumptions = {
		profile: projectMeta.capacityProfile,
		activityFactor: projectMeta.activityFactor,
		oneStreamShare: projectMeta.oneStreamShare,
		twoStreamShare: projectMeta.twoStreamShare,
		fourStreamShare: projectMeta.fourStreamShare,
		densityScale: projectMeta.densityScale
	};
	if (densityResult && cachedInteriorMask && densityResult.roomTypeData) {
		// Full interior walk for the coarse traffic plan: 140 samples are enough for
		// coverage, but they can miss a small high-demand room.
		const baseline = densityResult.medianDensity > 0 ? densityResult.medianDensity : 0.3;
		devices = 0;
		for (let i = 0; i < cachedInteriorMask.length; i++) {
			if (!cachedInteriorMask[i]) continue;
			const roomTypeId = densityResult.roomTypeData[i] ?? 0;
			if (isVoidRoomType(roomTypeId)) continue;
			const raw = densityResult.map[i]!;
			const density = (raw >= 0 ? raw : baseline) * projectMeta.densityScale;
			devices += density * areaPerPixel;
			demandMbps +=
				density *
				areaPerPixel *
				roomDemandMbps(roomTypeId) *
				projectMeta.activityFactor;
		}
	}

	const medianOf = (values: number[]): number => {
		if (values.length === 0) return -Infinity;
		const sorted = [...values].sort((a, b) => a - b);
		return sorted[Math.floor(sorted.length / 2)]!;
	};
	const quantileOf = (values: number[], q: number): number => {
		if (values.length === 0) return -Infinity;
		const sorted = [...values].sort((a, b) => a - b);
		return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * q)))]!;
	};
	let supplyMbps = 0;
	for (let i = 0; i < localAps.length; i++) {
		const ap = localAps[i]!;
		const width = ap.channelWidth ?? 20;
		const margin = medianOf(apMargins[i] ?? []);
		// `margin` 已相对 20 MHz 灵敏度（= 20 MHz 热噪声底）；宽信道需扣去更高的热噪声底。
		const noiseDeltaDb = thermalNoiseFloorDbm(width) - RECEIVER_SENSITIVITY_DBM;
		const snr = margin - noiseDeltaDb;
		supplyMbps += apCapacityMbps(snr, width, capacityAssumptions);
	}
	const floorNoiseDeltaDb =
		thermalNoiseFloorDbm(apState.channelWidth ?? 20) - RECEIVER_SENSITIVITY_DBM;
	const edgeSnrDb = quantileOf(bestMargins, 0.05) - floorNoiseDeltaDb;
	const perApCapacityMbps = localAps.length > 0 ? supplyMbps / localAps.length : 0;
	const traffic =
		demandMbps > 0 && localAps.length > 0
			? {
					demandMbps: Math.round(demandMbps),
					supplyMbps: Math.round(supplyMbps),
					perApCapacityMbps: Math.round(perApCapacityMbps),
					requiredAps: requiredAps(demandMbps, perApCapacityMbps),
					apCount: localAps.length,
					utilization: CAPACITY_UTILIZATION,
					activityFactor: projectMeta.activityFactor,
					medianEdgeSnrDb: Math.round(edgeSnrDb)
				}
			: undefined;
	floorCoverage.set(curFloorId, {
		coverage: optimizerState.coverage,
		interference: optimizerState.interference,
		contention: optimizerState.contention,
		interferenceMeasured: optimizerState.interferenceMeasured,
		interferenceKnown: optimizerState.interferenceKnown,
		samples: cachedSamples.length,
		devices: Math.round(devices),
		traffic,
		basis
	});
}