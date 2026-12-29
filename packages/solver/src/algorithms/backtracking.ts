import { neighbors } from '../graph.js';
import { greedy } from './greedy.js';
import { validate } from '../validator.js';
import type { Graph, SolverOptions, SolverResult } from '../types.js';

export function backtracking(graph: Graph, options: SolverOptions): SolverResult {
	const start = performance.now();
	const timeout = options.timeout ?? 5000;
	const deadline = start + timeout;

	if (graph.nodes.length === 0) {
		return {
			assignment: new Map(),
			colorCount: 0,
			conflicts: [],
			timeMs: performance.now() - start
		};
	}

	const greedyResult = greedy(graph, { ...options, algorithm: 'greedy' });
	let bestAssignment = greedyResult.assignment;
	let bestK = greedyResult.colorCount;

	// 只保留属于当前图的固定分配，避免外部节点污染颜色计数或导致合法解被拒绝。
	const nodeSet = new Set(graph.nodes);
	const validFixed = new Map<string, number>();
	if (options.fixedAssignments) {
		for (const [node, color] of options.fixedAssignments) {
			if (nodeSet.has(node)) validFixed.set(node, color);
		}
	}
	const fixedColors: number[] = [];
	const fixedColorSet = new Set<number>();
	for (const color of validFixed.values()) {
		if (!fixedColorSet.has(color)) {
			fixedColorSet.add(color);
			fixedColors.push(color);
		}
	}

	// 若贪心结果存在冲突，则必须尝试 k = bestK（以及可用颜色数上限）寻找无冲突解；
	// 否则从 bestK - 1 向下搜索，避免先在不可解的小 k 上耗尽超时。
	const minK = Math.max(1, fixedColors.length);
	const maxPalette = fixedColors.length + options.availableColors.filter((c) => !fixedColorSet.has(c)).length;
	const startK =
		greedyResult.conflicts.length > 0
			? Math.min(maxPalette, Math.max(bestK, options.availableColors.length))
			: bestK - 1;

	for (let k = startK; k >= minK; k--) {
		if (performance.now() > deadline) break;

		// 调色板优先纳入全部已固定颜色，再从 availableColors 补足至 k 色。
		const colors: number[] = [...fixedColors];
		for (const c of options.availableColors) {
			if (colors.length >= k) break;
			if (!fixedColorSet.has(c)) colors.push(c);
		}
		if (colors.length < k) continue;

		const assignment = new Map<string, number>();
		const domains = new Map<string, Set<number>>();

		for (const node of graph.nodes) {
			if (validFixed.has(node)) {
				const fixedColor = validFixed.get(node)!;
				assignment.set(node, fixedColor);
				domains.set(node, new Set([fixedColor]));
			} else {
				domains.set(node, new Set(colors));
			}
		}

		let fixedValid = true;
		for (const [node, color] of validFixed) {
			for (const nb of neighbors(graph, node)) {
				if (validFixed.get(nb) === color) {
					fixedValid = false;
					break;
				}
				const nbDomain = domains.get(nb);
				if (nbDomain) {
					nbDomain.delete(color);
					if (nbDomain.size === 0 && !assignment.has(nb)) {
						fixedValid = false;
						break;
					}
				}
			}
			if (!fixedValid) break;
		}
		if (!fixedValid) break;

		const result = solve(graph, options, assignment, domains, 0, deadline);
		if (result) {
			bestAssignment = result;
			bestK = new Set(result.values()).size;
			// 若已用少于 k 种颜色得到合法解，跳过更大的中间 k 直接从 bestK - 1 继续向下。
			if (bestK < k) k = bestK;
		} else {
			// 在未超时情况下证明 k 色无解，则更小的 k 同样无解，直接结束。
			break;
		}
	}

	const { conflicts } = validate(graph, bestAssignment);
	const usedColors = new Set(bestAssignment.values());

	return {
		assignment: bestAssignment,
		colorCount: usedColors.size,
		conflicts,
		timeMs: performance.now() - start
	};
}

function solve(
	graph: Graph,
	options: SolverOptions,
	assignment: Map<string, number>,
	domains: Map<string, Set<number>>,
	index: number,
	deadline: number
): Map<string, number> | null {
	if (performance.now() > deadline) return null;

	const uncolored = graph.nodes.filter((n) => !assignment.has(n));
	if (uncolored.length === 0) {
		return new Map(assignment);
	}

	let best: string | undefined;
	let bestSize = Infinity;
	for (const node of uncolored) {
		const d = domains.get(node);
		const size = d ? d.size : 0;
		if (size < bestSize) {
			bestSize = size;
			best = node;
		}
	}

	if (best === undefined || bestSize === 0) return null;

	const domain = domains.get(best);
	if (!domain) return null;

	for (const color of domain) {
		if (performance.now() > deadline) return null;

		assignment.set(best, color);

		const pruned: [string, number][] = [];
		let valid = true;

		for (const nb of neighbors(graph, best)) {
			if (assignment.has(nb)) continue;
			const nbDomain = domains.get(nb);
			if (nbDomain && nbDomain.has(color)) {
				nbDomain.delete(color);
				pruned.push([nb, color]);
				if (nbDomain.size === 0) {
					valid = false;
					break;
				}
			}
		}

		if (valid) {
			const result = solve(graph, options, assignment, domains, index + 1, deadline);
			if (result) return result;
		}

		for (const [nb, c] of pruned) {
			domains.get(nb)?.add(c);
		}
		assignment.delete(best);
	}

	return null;
}
