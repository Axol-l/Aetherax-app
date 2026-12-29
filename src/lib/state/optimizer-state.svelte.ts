/**
 * 优化器对外暴露的状态
 */
import { SvelteMap } from 'svelte/reactivity';
import { apState, wupmForFloor } from './ap-state.svelte.js';
import { floorState, onFloorRemoved, type Floor } from './floor-state.svelte.js';
import { isInsideInterior } from './ap-interior.js';
import { projectMeta } from './project-meta.svelte.js';
import { isUsablePlanningArea, pointInPlanningArea } from './planning-area.js';
import { maskSignature } from '$canvas/mask-registry.js';



export const optimizerState = $state({
	isRunning: false,
	progress: 0,
	score: 0,
	coverage: 0, // 实时覆盖百分比，AP 或掩膜变化时更新
	error: null as string | null,
	/** 多楼层运行当前在干什么 */
	status: '',
	/** 上次全楼运行里最差的楼层：百分比和名称。 */
	worstFloor: null as { id: string; name: string; coverage: number } | null,
	/**
	 * 当前布局的同频干扰占比（百分比），取自最近一次评估它的运行。
	 * 它是目标函数里和覆盖做权衡的另一半：分数 = `coverageUtility − interferenceWeight · interference`。
	 */
	interference: 0,
	/**
	 * 本层上有两个信道重叠的 AP 都高于 CCA 门限（20 MHz 时约 −82 dBm）的面积占比，百分比。
	 */
	contention: 0,
	/**
	 * 是否已经对屏幕上这份布局真正测过干扰。
	 */
	interferenceMeasured: false,
	interferenceKnown: true,
	/** 上次全楼运行交替跑了几轮。 */
	passes: 0,
	/**
	 * 一层上把优化器跑几遍、取最好的一次。
	 *
	 * 默认 1 。大于 1 时每次用不同种子
	 */
	restarts: 1,
	/**
	 * 上次运行结束的时间戳（epoch 毫秒），没跑过为 null。
	 */
	lastRunAt: null as number | null,
	/**
	 * 上次运行开始时的评分设置，见 `scoringSettingsSignature`。
	 *
	 * 和 `lastRunAt` 一起记：只留时间戳的话，用户改完权重再回来看，面板上的数字没有任何
	 * 东西说明它来自旧设置——而那个布局确实是按旧设置选出来的。
	 */
	settingsAtRun: null as string | null
});

/**
 * 按楼层缓存的覆盖结果：floorId → { 覆盖百分比, 样本数（当作面积的近似） }。
 */
export const floorCoverage = new SvelteMap<string, FloorCoverageEntry>();

onFloorRemoved((id) => {
	floorCoverage.delete(id);
	if (optimizerState.worstFloor?.id === id) optimizerState.worstFloor = null;
});

export interface FloorCoverageEntry {
	interference?: number;
	contention?: number;
	interferenceMeasured?: boolean;
	interferenceKnown?: boolean;
	coverage: number;
	samples: number;
	/** 估算的并发终端数；没有房间密度数据时为 0。 */
	devices?: number;
	/** 粗粒度业务容量规划；没有房间类型/密度数据时缺省。 */
	traffic?: {
		demandMbps: number;
		supplyMbps: number;
		perApCapacityMbps: number;
		requiredAps: number;
		apCount: number;
		utilization: number;
		activityFactor: number;
		medianEdgeSnrDb: number;
	};
	/** 这个数字对应的方案。从文件恢复的数据没有这一项。 */
	basis?: string;
}

/** Shared graph and coverage inputs. Keep large immutable masks out of JSON. */
export function floorRfInputs(floor: Floor) {
	return [
		floor.id, floor.level, floor.ceilingHeight, floor.floorThickness, floor.floorMaterial,
		floor.floorplanScale, floor.floorplanOffsetX, floor.floorplanOffsetY, wupmForFloor(floor.id),
		floor.wallMaterial, floor.wallAttenuation, floor.walls, floor.columns, floor.surfaces,
		floor.planningArea, floor.roomDensityOverrides,
		...[floor.wallMask, floor.materialMask, floor.roomTypeMask].map((mask) =>
			mask && [maskSignature(mask), mask.width, mask.height, mask.originX, mask.originY]
		)
	];
}

export function projectRfInputs() {
	return [
		projectMeta.coverageThresholdDbm, projectMeta.clientHeight, projectMeta.pathLossScenario,
		projectMeta.receiverPolarizationAngleDeg, projectMeta.customMaterials, apState.regulatoryDomain,
		apState.channelWidth
	];
}

export function coverageBasis(floorId: string): string {
	const floor = floorState.floors.find((f) => f.id === floorId);
	if (!floor) return 'missing';
	const sources = new Set(apState.aps.map((ap) => ap.floorId));
	const levels = floorState.floors.filter((f) => sources.has(f.id)).map((f) => f.level);
	const lo = Math.min(floor.level, ...levels);
	const hi = Math.max(floor.level, ...levels);
	const floors = floorState.floors.filter((f) => f.id === floorId || sources.has(f.id));
	const intermediateSlabs = floorState.floors
		.filter((f) => f.level > lo && f.level < hi && f.id !== floorId && !sources.has(f.id))
		.map((f) => [f.id, f.level, f.ceilingHeight, f.floorThickness, f.floorMaterial, maskSignature(f.roomTypeMask)]);
	return JSON.stringify([
		floorId, floors.map(floorRfInputs), intermediateSlabs, apState.aps, projectRfInputs(),
		projectMeta.coverageSoftnessDb, projectMeta.capacityProfile, projectMeta.activityFactor,
		projectMeta.oneStreamShare, projectMeta.twoStreamShare, projectMeta.fourStreamShare,
		projectMeta.densityScale
	]);
}

/**
 * 影响优化结果的那组设置，拼成一个可比较的签名。
 *
 * 只放真的会改变评分或可行域的量：显示相关的（热力图下限）不在其中，
 * 重启次数也不在——它决定下次能找到多好的解，不改变已经选出来的布局是否成立。
 */
export function scoringSettingsSignature(): string {
	return [
		projectMeta.allowOutsideRooms ? '1' : '0',
		projectMeta.coverageThresholdDbm,
		Math.round(projectMeta.clientHeight * 100),
		projectMeta.interferenceWeight,
		projectMeta.coverageSoftnessDb,
		projectMeta.coverageFloorPct,
		projectMeta.pathLossScenario,
		projectMeta.receiverPolarizationAngleDeg,
		JSON.stringify(projectMeta.customMaterials)
	].join('|');
}

/**
 * 屏幕上这个布局是不是按当前设置选出来的。
 *
 * 设置改过、又没重新跑，就是 true。它读的是响应式状态，所以可以直接放进 `$derived`。
 */
export function resultIsStale(): boolean {
	return (
		optimizerState.lastRunAt !== null &&
		optimizerState.settingsAtRun !== null &&
		optimizerState.settingsAtRun !== scoringSettingsSignature()
	);
}

/**
 * 把所有已经不能描述当前方案的覆盖数字删掉。
 */
export function dropStaleCoverage(): void {
	for (const [floorId, entry] of floorCoverage) {
		if (entry.basis !== coverageBasis(floorId)) floorCoverage.delete(floorId);
	}
}

/**
 * 落在本层识别出的室内区域之外的 AP 名称。
 */
export async function apsOutsideInterior(): Promise<string[]> {
	if (projectMeta.allowOutsideRooms) return [];
	const outside: string[] = [];
	for (const ap of apState.aps) {
		if (ap.mount === 'wall') continue;
		// The planning area belongs to the AP's own floor, not whichever floor is on screen.
		const planned = floorState.floors.find((floor) => floor.id === ap.floorId)?.planningArea;
		const hasPlan = isUsablePlanningArea(planned);
		const inside = hasPlan
			? pointInPlanningArea({ x: ap.x, y: ap.y }, planned!)
			: await isInsideInterior(ap.floorId, ap.x, ap.y);
		if (!inside) outside.push(ap.name);
	}
	return outside;
}

/**
 * 换工程时清掉上一次运行留下的东西。
 *
 * 时间戳和设置签名都是「这份工程的这次运行」的标记，跟着文件走就会指错工程：
 * 布点建议会按别的工程的布局开药方，「设置已改」也会立刻误报。
 */
export function resetRunHistory(): void {
	optimizerState.lastRunAt = null;
	optimizerState.settingsAtRun = null;
	optimizerState.worstFloor = null;
	optimizerState.passes = 0;
}

/** 有数据的各楼层覆盖率的加权平均。 */
export function getBuildingCoverage(): number {
	if (floorCoverage.size === 0) return 0;
	let totalWeighted = 0;
	let totalSamples = 0;
	for (const { coverage, samples } of floorCoverage.values()) {
		totalWeighted += coverage * samples;
		totalSamples += samples;
	}
	return totalSamples > 0 ? Math.round(totalWeighted / totalSamples) : 0;
}

/**
 * 整栋覆盖率，但一层都还没测过时是 `null`。
 *
 * 面板上显示 0% 就够了，可布点建议要区分「0%」和「没测过」：`rebalance-floor` 那条
 * 拿它和最弱层的差值开药方，把「没测过」当成 0 会凭空造出一段差距。
 *
 * 读的必须是 `floorCoverage` 这份缓存，而不是某次运行结束时抄下来的快照——补跑改完
 * 某一层之后，快照就再也对不上了（见 `runAlternatingPasses` 里最弱层补跑那段）。
 */
export function measuredBuildingCoverage(): number | null {
	return floorCoverage.size > 0 ? getBuildingCoverage() : null;
}