// 根据优化器运行结果生成用户可操作的 AP 建议

import { DEFAULT_CLIENTS_PER_AP } from '$lib/domain/client-capacity.js';

/** What a finding is about. The renderer owns the wording, this owns the rule. */
export type AdviceKind =
	| 'calibrate'
	| 'capacity'
	| 'add-aps'
	| 'remove-aps'
	| 'assign-channels'
	| 'interference'
	| 'rebalance-floor'
	| 'meets-target';

export type AdviceSeverity = 'action' | 'info' | 'good';

export interface AdviceFinding {
	kind: AdviceKind;
	severity: AdviceSeverity;
	params: Record<string, string | number>;
}

/** Points above the target before an AP looks redundant rather than load-bearing.*/
const SURPLUS_FOR_REMOVAL = 12;

/** Co-channel interference share, in percent, at which the plan is worth reworking. */
const INTERFERENCE_HIGH = 20;

/** Contended-airtime share (CCA), in percent, at which the same is true. */
const CONTENTION_HIGH = 35;

/** Points between the building mean and its weakest floor before that floor is the story. */
const FLOOR_SPREAD = 15;

/** Never suggest more than this many new APs at once: the estimate is first-order. */
const MAX_ADD = 4;

/** Never suggest removing more than this many at once, for the same reason. */
const MAX_REMOVE = 3;

/** Everything the rules read. Assembled by the panel from live state. */
export interface AdviceContext {
	/** Access points the run arranged on the floor on screen. */
	apsOnFloor: number;
	/** That floor's covered share, 0..100, from the last completed run. */
	coverage: number;
	/** Co-channel interference share, 0..100. */
	interference: number;
	/** Contended airtime share, 0..100. */
	contention: number;
	/** Estimated concurrent devices on the floor, from room density. 0 when unknown. */
	devices: number;
	/** Sum of the client capacities of the APs on this floor. */
	clientCapacity: number;
	/** The requirement: the ε-constraint when set, 0 when the project has none. */
	target: number;
	/** Access points with no channel from the solver. */
	unassigned: number;
	/** False until the plan has a scale. */
	calibrated: boolean;
	/** Usable area of this floor in m², or null when it cannot be measured. */
	floorAreaSqm: number | null;
	/** True when the project has more than one storey. */
	multiFloor: boolean;
	/** Density-weighted mean of the measured floors, or null when none has been measured. */
	buildingCoverage: number | null;
	/** Weakest measured floor, or null. */
	worstFloor: { name: string; coverage: number } | null;
}

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

/** How many access points the coverage shortfall looks like.*/
function estimateAdditionalAps(apsOnFloor: number, coverage: number, target: number): number {
	const share = Math.max(coverage, 5);
	return clamp(Math.ceil((apsOnFloor * (target - coverage)) / share), 1, MAX_ADD);
}

/** How many access points a coverage surplus looks like.*/
function estimateRedundantAps(apsOnFloor: number, coverage: number, target: number, requiredAps: number): number {
	return clamp(
		Math.round((apsOnFloor * (coverage - target)) / Math.max(coverage, 1)),
		1,
		Math.min(MAX_REMOVE, Math.max(1, apsOnFloor - Math.max(1, requiredAps)))
	);
}

/** Evaluate every rule against one context, in display order.*/
export function evaluateApAdvice(ctx: AdviceContext): AdviceFinding[] {
	const findings: AdviceFinding[] = [];
	/*
	 * 0 表示工程没有覆盖率要求，不是「用默认值」。
	 *
	 * 以前这里补一个默认目标，于是用户没设要求，面板也会说「离 80% 还差多少」，
	 * 而那个 80 在界面上根本看不见。现在没要求就不产生以目标为准的建议：
	 * 容量、信道、干扰这些不依赖目标的问题照报，增删 AP 的数量估计不报。
	 */
	const target = Math.round(ctx.target);
	const hasTarget = target > 0;
	const coverage = Math.round(ctx.coverage);
	const interference = Math.round(ctx.interference);
	const contention = Math.round(ctx.contention);
	const buildingCoverage = ctx.buildingCoverage === null ? null : Math.round(ctx.buildingCoverage);
	const devices = Math.round(ctx.devices);
	const clientCapacity = Math.round(ctx.clientCapacity);
	const base = { coverage, target };
	const perAp =
		ctx.apsOnFloor > 0 && clientCapacity > 0
			? Math.max(1, Math.round(clientCapacity / ctx.apsOnFloor))
			: DEFAULT_CLIENTS_PER_AP;
	const requiredAps =
		devices > 0 && perAp > 0 ? Math.ceil(devices / perAp) : 0;
	const capacityShortfall =
		devices > 0 && clientCapacity > 0 && devices > clientCapacity;

	if (!ctx.calibrated) {
		findings.push({ kind: 'calibrate', severity: 'info', params: {} });
	}

	if (capacityShortfall) {
		findings.push({
			kind: 'capacity',
			severity: 'action',
			params: {
				devices,
				perAp,
				capacity: clientCapacity,
				required: requiredAps,
				current: ctx.apsOnFloor,
				count: Math.max(1, requiredAps - ctx.apsOnFloor)
			}
		});
	}

	if (hasTarget && ctx.apsOnFloor > 0 && coverage < target) {
		const count = estimateAdditionalAps(ctx.apsOnFloor, coverage, target);
		const params: Record<string, string | number> = { ...base, count };

		if (ctx.floorAreaSqm && ctx.floorAreaSqm > 0) {
			params.areaPerAp = Math.round(ctx.floorAreaSqm / ctx.apsOnFloor);
		}
		findings.push({ kind: 'add-aps', severity: 'action', params });
	} else if (
		hasTarget &&
		!capacityShortfall &&
		(requiredAps === 0 || ctx.apsOnFloor > requiredAps) &&
		ctx.apsOnFloor >= 2 &&
		coverage - target >= SURPLUS_FOR_REMOVAL &&
		coverage > 0
	) {
		findings.push({
			kind: 'remove-aps',
			severity: 'action',
			params: {
				...base,
				count: estimateRedundantAps(ctx.apsOnFloor, coverage, target, requiredAps)
			}
		});
	}

	if (ctx.unassigned > 0) {
		findings.push({
			kind: 'assign-channels',
			severity: 'action',
			params: { count: ctx.unassigned }
		});
	}

	if (interference >= INTERFERENCE_HIGH || contention >= CONTENTION_HIGH) {
		findings.push({
			kind: 'interference',
			// Below target the honest reading is "this will get worse if you add
			// APs"; at or above it, the interference is what is left to fix.
			// Without a target there is nothing to compare against, so it stays context.
			severity: hasTarget && coverage >= target ? 'action' : 'info',
			params: {
				interference,
				contention
			}
		});
	}

	if (
		hasTarget &&
		ctx.multiFloor &&
		buildingCoverage !== null &&
		ctx.worstFloor &&
		buildingCoverage - Math.round(ctx.worstFloor.coverage) >= FLOOR_SPREAD &&
		Math.round(ctx.worstFloor.coverage) < target
	) {
		findings.push({
			kind: 'rebalance-floor',
			severity: 'action',
			params: {
				building: buildingCoverage,
				coverage: Math.round(ctx.worstFloor.coverage),
				floor: ctx.worstFloor.name
			}
		});
	}

	if (hasTarget && findings.length === 0 && coverage >= target) {
		findings.push({
			kind: 'meets-target',
			severity: 'good',
			params: { ...base, count: ctx.apsOnFloor }
		});
	}

	return findings;
}
